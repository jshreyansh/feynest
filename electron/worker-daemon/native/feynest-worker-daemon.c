/*
 * feynest-worker-daemon: native macOS universal detached local Worker Daemon
 * (Protocol v3 — PTY + Pipe Sessions, Audit 2 Hardened).
 *
 * Keeps agent worker PTYs AND pipe-hosted manager chats alive across Feynest
 * Desktop quits, crashes, and auto-updates over an owner-only Unix domain
 * socket (umask 0077, mode 0600, kernel getpeereid() peer-UID check)
 * authenticated with a 256-bit random per-daemon token stored in an owner-only
 * meta file (mode 0600, O_NOFOLLOW, never passed in argv or env).
 *
 * Security invariants:
 * - Passive on approvals: zero approval logic, never synthesizes child stdin.
 * - Bounded 4 MB stdin queue (returns stdin_backpressure, never aborts).
 * - Bounded sequence-numbered stdout/stderr pipe rings (whole-line stdout
 *   eviction, zero \033c injection on pipe streams).
 * - Single-writer controllerEpoch lock per pipe session.
 * - NUL-safe strict RFC 8259 JSON parser & length-aware timing_safe_eq_n.
 * - Secret scrubbing via memset_s() + loader env var scrubbing on spawn.
 * - MAX_CLIENTS = 64 & unauthenticated client AUTH_TIMEOUT_MS = 5000.
 *
 * Build:
 *   cc -O2 -Wall -Wextra -Werror -arch arm64 -arch x86_64 \
 *      -mmacosx-version-min=11.0 -o feynest-worker-daemon feynest-worker-daemon.c
 */

#define __STDC_WANT_LIB_EXT1__ 1

#include <ctype.h>
#include <errno.h>
#include <fcntl.h>
#include <limits.h>
#include <malloc/malloc.h>
#include <math.h>
#include <poll.h>
#include <signal.h>
#include <stdbool.h>
#include <stdint.h>
#include <stdio.h>
#include <stdlib.h>
#include <string.h>
#include <sys/ioctl.h>
#include <sys/mman.h>
#include <sys/socket.h>
#include <sys/stat.h>
#include <sys/time.h>
#include <sys/un.h>
#include <sys/wait.h>
#include <termios.h>
#include <time.h>
#include <unistd.h>
#include <util.h>

extern char **environ;

#define PROTOCOL_VERSION 3
#define ALREADY_RUNNING_EXIT_CODE 3

#define DEFAULT_IDLE_SHUTDOWN_MS (10LL * 60LL * 1000LL)
#define DEFAULT_KILL_GRACE_MS 1500LL
#define KILL_REPORT_MS 1000LL
#define START_LOCK_STALE_MS 10000LL
#define DEFAULT_AUTH_TIMEOUT_MS 5000LL
#define MAX_CLIENTS 64U
#define MAX_EXITED_RECORDS 200U
#define MAX_LINE_BYTES (4U * 1024U * 1024U)
#define DEFAULT_MAX_STDIN_QUEUE_BYTES (4U * 1024U * 1024U)
#define DEFAULT_MAX_CLIENT_BACKLOG (4U * 1024U * 1024U)
#define MAX_CLIENT_BACKLOG_HARD (6U * 1024U * 1024U)
#define DEFAULT_REPLAY_BYTES 190000U
#define REPLAY_CARRY_BYTES 64U
#define MAX_READ_PER_TICK 65536U

#define MIN_PIPE_RING_BYTES (64U * 1024U)
#define DEFAULT_PIPE_STDOUT_RING_BYTES (2U * 1024U * 1024U)
#define DEFAULT_PIPE_STDERR_RING_BYTES (256U * 1024U)
#define MAX_PIPE_RING_BYTES (16U * 1024U * 1024U)
#define DEFAULT_GLOBAL_PIPE_RING_BYTES (10U * 1024U * 1024U)
#define MAX_PIPE_DRAIN_ON_EXIT (1024U * 1024U)

#define CAPABILITIES_JSON "[\"pty\",\"pipe\",\"seq-replay\",\"exit_records\"]"

/* ---- Utilities & Dynamic Buffer ---- */

static int64_t now_ms(void) {
  struct timeval tv;
  gettimeofday(&tv, NULL);
  return (int64_t)tv.tv_sec * 1000LL + (int64_t)(tv.tv_usec / 1000);
}

static int64_t mono_ms(void) {
  struct timespec ts;
  clock_gettime(CLOCK_MONOTONIC, &ts);
  return (int64_t)ts.tv_sec * 1000LL + (int64_t)(ts.tv_nsec / 1000000LL);
}

static void secure_zero(void *ptr, size_t len) {
  if (!ptr || len == 0) return;
#if defined(__STDC_LIB_EXT1__) || defined(__APPLE__)
  (void)memset_s(ptr, len, 0, len);
#else
  volatile unsigned char *p = (volatile unsigned char *)ptr;
  while (len--) *p++ = 0;
#endif
}

static void *xmalloc(size_t n) {
  void *p = malloc(n ? n : 1);
  if (!p) abort();
  return p;
}

static void *xcalloc(size_t count, size_t size) {
  void *p = calloc(count ? count : 1, size ? size : 1);
  if (!p) abort();
  return p;
}

static void *xrealloc(void *ptr, size_t n) {
  void *p = realloc(ptr, n ? n : 1);
  if (!p) abort();
  return p;
}

static char *xstrdup(const char *s) {
  char *p = strdup(s ? s : "");
  if (!p) abort();
  return p;
}

static char *xstrndup(const char *s, size_t n) {
  char *p = xmalloc(n + 1);
  if (n > 0) memcpy(p, s, n);
  p[n] = '\0';
  return p;
}

#define BUF_MMAP_THRESHOLD (128U * 1024U)
#define BUF_PAGE_SIZE 16384U

typedef struct {
  char *data;
  size_t len;
  size_t cap;
  bool is_mmap;
} buf_t;

static void buf_free(buf_t *b) {
  if (b->data) {
    if (b->is_mmap) {
      munmap(b->data, b->cap);
    } else {
      free(b->data);
    }
  }
  b->data = NULL;
  b->len = 0;
  b->cap = 0;
  b->is_mmap = false;
}

static void buf_free_secure(buf_t *b) {
  if (b->data && b->cap > 0) secure_zero(b->data, b->cap);
  buf_free(b);
}

static void buf_reserve(buf_t *b, size_t extra) {
  if (b->len + extra + 1 <= b->cap) return;
  size_t need = b->len + extra + 1;
  size_t cap = b->cap ? b->cap : 256;
  while (cap < need) cap *= 2;
  if (cap >= BUF_MMAP_THRESHOLD) {
    cap = (cap + BUF_PAGE_SIZE - 1U) & ~(size_t)(BUF_PAGE_SIZE - 1U);
    void *mem = mmap(NULL, cap, PROT_READ | PROT_WRITE, MAP_PRIVATE | MAP_ANON, -1, 0);
    if (mem == MAP_FAILED) abort();
    if (b->data && b->len > 0) {
      memcpy(mem, b->data, b->len);
    }
    ((char *)mem)[b->len] = '\0';
    if (b->data) {
      if (b->is_mmap) munmap(b->data, b->cap);
      else free(b->data);
    }
    b->data = (char *)mem;
    b->cap = cap;
    b->is_mmap = true;
    return;
  }
  b->data = xrealloc(b->data, cap);
  b->cap = cap;
}

static void buf_add(buf_t *b, const void *s, size_t n) {
  if (n == 0) return;
  buf_reserve(b, n);
  memcpy(b->data + b->len, s, n);
  b->len += n;
  b->data[b->len] = '\0';
}

static void buf_add_cstr(buf_t *b, const char *s) {
  buf_add(b, s, strlen(s));
}

static void buf_add_char(buf_t *b, char c) {
  buf_reserve(b, 1);
  b->data[b->len++] = c;
  b->data[b->len] = '\0';
}

static void buf_add_i64(buf_t *b, int64_t v) {
  char tmp[32];
  int n = snprintf(tmp, sizeof tmp, "%lld", (long long)v);
  if (n > 0) buf_add(b, tmp, (size_t)n);
}

static void buf_add_u64(buf_t *b, uint64_t v) {
  char tmp[32];
  int n = snprintf(tmp, sizeof tmp, "%llu", (unsigned long long)v);
  if (n > 0) buf_add(b, tmp, (size_t)n);
}

/* JSON-escapes arbitrary UTF-8 bytes, substituting U+FFFD for invalid sequences. */
static void buf_add_json_str_n(buf_t *b, const char *s, size_t n) {
  static const char hex[] = "0123456789abcdef";
  buf_add_char(b, '"');
  size_t i = 0;
  while (i < n) {
    unsigned char c = (unsigned char)s[i];
    if (c == '"') {
      buf_add(b, "\\\"", 2);
      i++;
    } else if (c == '\\') {
      buf_add(b, "\\\\", 2);
      i++;
    } else if (c == '\b') {
      buf_add(b, "\\b", 2);
      i++;
    } else if (c == '\f') {
      buf_add(b, "\\f", 2);
      i++;
    } else if (c == '\n') {
      buf_add(b, "\\n", 2);
      i++;
    } else if (c == '\r') {
      buf_add(b, "\\r", 2);
      i++;
    } else if (c == '\t') {
      buf_add(b, "\\t", 2);
      i++;
    } else if (c < 0x20) {
      char esc[6] = {'\\', 'u', '0', '0', hex[c >> 4], hex[c & 0x0f]};
      buf_add(b, esc, 6);
      i++;
    } else if (c < 0x80) {
      buf_add_char(b, (char)c);
      i++;
    } else if ((c & 0xE0) == 0xC0 && i + 1 < n) {
      unsigned char c1 = (unsigned char)s[i + 1];
      if (c >= 0xC2 && (c1 & 0xC0) == 0x80) {
        buf_add(b, s + i, 2);
        i += 2;
      } else {
        buf_add(b, "\xEF\xBF\xBD", 3);
        i++;
      }
    } else if ((c & 0xF0) == 0xE0 && i + 2 < n) {
      unsigned char c1 = (unsigned char)s[i + 1];
      unsigned char c2 = (unsigned char)s[i + 2];
      uint32_t cp = ((uint32_t)(c & 0x0F) << 12) | ((uint32_t)(c1 & 0x3F) << 6) | (uint32_t)(c2 & 0x3F);
      if ((c1 & 0xC0) == 0x80 && (c2 & 0xC0) == 0x80 && cp >= 0x800 && !(cp >= 0xD800 && cp <= 0xDFFF)) {
        buf_add(b, s + i, 3);
        i += 3;
      } else {
        buf_add(b, "\xEF\xBF\xBD", 3);
        i++;
      }
    } else if ((c & 0xF8) == 0xF0 && i + 3 < n) {
      unsigned char c1 = (unsigned char)s[i + 1];
      unsigned char c2 = (unsigned char)s[i + 2];
      unsigned char c3 = (unsigned char)s[i + 3];
      uint32_t cp = ((uint32_t)(c & 0x07) << 18) | ((uint32_t)(c1 & 0x3F) << 12) |
                    ((uint32_t)(c2 & 0x3F) << 6) | (uint32_t)(c3 & 0x3F);
      if ((c1 & 0xC0) == 0x80 && (c2 & 0xC0) == 0x80 && (c3 & 0xC0) == 0x80 && cp >= 0x10000 && cp <= 0x10FFFF) {
        buf_add(b, s + i, 4);
        i += 4;
      } else {
        buf_add(b, "\xEF\xBF\xBD", 3);
        i++;
      }
    } else {
      buf_add(b, "\xEF\xBF\xBD", 3);
      i++;
    }
  }
  buf_add_char(b, '"');
}

static void buf_add_json_str(buf_t *b, const char *s) {
  buf_add_json_str_n(b, s ? s : "", s ? strlen(s) : 0);
}

static bool timing_safe_eq_n(const char *a, size_t la, const char *b, size_t lb) {
  if (!a || !b || la != lb) return false;
  unsigned char diff = 0;
  for (size_t i = 0; i < la; i++) {
    diff |= (unsigned char)a[i] ^ (unsigned char)b[i];
  }
  return diff == 0;
}

static void make_uuid_v4(char out[37]) {
  uint8_t b[16];
  arc4random_buf(b, sizeof b);
  b[6] = (uint8_t)((b[6] & 0x0F) | 0x40);
  b[8] = (uint8_t)((b[8] & 0x3F) | 0x80);
  snprintf(out, 37,
           "%02x%02x%02x%02x-%02x%02x-%02x%02x-%02x%02x-%02x%02x%02x%02x%02x%02x",
           b[0], b[1], b[2], b[3], b[4], b[5], b[6], b[7],
           b[8], b[9], b[10], b[11], b[12], b[13], b[14], b[15]);
}

static void make_token_hex(char out[65]) {
  uint8_t b[32];
  arc4random_buf(b, sizeof b);
  static const char hex[] = "0123456789abcdef";
  for (int i = 0; i < 32; i++) {
    out[i * 2] = hex[b[i] >> 4];
    out[i * 2 + 1] = hex[b[i] & 0x0F];
  }
  out[64] = '\0';
  secure_zero(b, sizeof b);
}

static int set_fd_flags(int fd, bool nonblock) {
  int flags = fcntl(fd, F_GETFD);
  if (flags < 0 || fcntl(fd, F_SETFD, flags | FD_CLOEXEC) < 0) return -1;
  if (nonblock) {
    int fl = fcntl(fd, F_GETFL);
    if (fl < 0 || fcntl(fd, F_SETFL, fl | O_NONBLOCK) < 0) return -1;
  }
  return 0;
}

static void mkdir_p_700(const char *dir) {
  char tmp[PATH_MAX];
  snprintf(tmp, sizeof tmp, "%s", dir);
  size_t len = strlen(tmp);
  if (len == 0) return;
  if (tmp[len - 1] == '/' && len > 1) tmp[len - 1] = '\0';
  for (char *p = tmp + 1; *p; p++) {
    if (*p == '/') {
      *p = '\0';
      mkdir(tmp, 0700);
      *p = '/';
    }
  }
  mkdir(tmp, 0700);
}

static void mkdir_parent_700(const char *file_path) {
  char copy[PATH_MAX];
  snprintf(copy, sizeof copy, "%s", file_path);
  char *slash = strrchr(copy, '/');
  if (slash && slash > copy) {
    *slash = '\0';
    mkdir_p_700(copy);
  }
}

/* Verifies the parent directory exists, is owner-owned, and is not group/world-writable. */
static bool verify_parent_dir_safe(const char *file_path) {
  char copy[PATH_MAX];
  snprintf(copy, sizeof copy, "%s", file_path);
  char *slash = strrchr(copy, '/');
  const char *dir = ".";
  if (slash) {
    if (slash == copy) dir = "/";
    else {
      *slash = '\0';
      dir = copy;
    }
  }
  struct stat st;
  if (stat(dir, &st) != 0) return false;
  if (!S_ISDIR(st.st_mode)) return false;
  if (st.st_uid != geteuid()) return false;
  if ((st.st_mode & 0022) != 0) return false;
  return true;
}

static const char *signal_to_name(int sig) {
  switch (sig) {
    case SIGHUP: return "SIGHUP";
    case SIGINT: return "SIGINT";
    case SIGQUIT: return "SIGQUIT";
    case SIGKILL: return "SIGKILL";
    case SIGTERM: return "SIGTERM";
    case SIGPIPE: return "SIGPIPE";
    case SIGALRM: return "SIGALRM";
    case SIGABRT: return "SIGABRT";
    case SIGSEGV: return "SIGSEGV";
    default: return "SIGNAL";
  }
}

static int parse_signal_name(const char *name) {
  if (!name) return -1;
  if (strcmp(name, "SIGINT") == 0) return SIGINT;
  if (strcmp(name, "SIGTERM") == 0) return SIGTERM;
  if (strcmp(name, "SIGKILL") == 0) return SIGKILL;
  if (strcmp(name, "SIGHUP") == 0) return SIGHUP;
  return -1;
}

static bool is_blocked_env_key(const char *k) {
  if (!k || !*k) return true;
  if (strncmp(k, "DYLD_", 5) == 0) return true;
  if (strcmp(k, "LD_PRELOAD") == 0) return true;
  if (strcmp(k, "LD_LIBRARY_PATH") == 0) return true;
  if (strcmp(k, "ELECTRON_RUN_AS_NODE") == 0) return true;
  if (strcmp(k, "NODE_OPTIONS") == 0) return true;
  if (strcmp(k, "FEYNEST_WORKER_DAEMON_TOKEN") == 0) return true;
  return false;
}

static int b64_val(unsigned char c) {
  if (c >= 'A' && c <= 'Z') return c - 'A';
  if (c >= 'a' && c <= 'z') return c - 'a' + 26;
  if (c >= '0' && c <= '9') return c - '0' + 52;
  if (c == '+') return 62;
  if (c == '/') return 63;
  return -1;
}

static bool decode_base64(const char *src, size_t len, uint8_t **out_buf, size_t *out_len) {
  if (len % 4 != 0) return false;
  size_t max_out = (len / 4) * 3;
  uint8_t *dst = xmalloc(max_out + 1);
  size_t j = 0;
  for (size_t i = 0; i < len; i += 4) {
    unsigned char c0 = (unsigned char)src[i];
    unsigned char c1 = (unsigned char)src[i + 1];
    unsigned char c2 = (unsigned char)src[i + 2];
    unsigned char c3 = (unsigned char)src[i + 3];
    int v0 = b64_val(c0);
    int v1 = b64_val(c1);
    if (v0 < 0 || v1 < 0) { secure_zero(dst, max_out); free(dst); return false; }
    if (c2 == '=' && c3 == '=') {
      if (i + 4 != len) { secure_zero(dst, max_out); free(dst); return false; }
      dst[j++] = (uint8_t)((v0 << 2) | (v1 >> 4));
    } else if (c3 == '=') {
      if (i + 4 != len) { secure_zero(dst, max_out); free(dst); return false; }
      int v2 = b64_val(c2);
      if (v2 < 0) { secure_zero(dst, max_out); free(dst); return false; }
      dst[j++] = (uint8_t)((v0 << 2) | (v1 >> 4));
      dst[j++] = (uint8_t)(((v1 & 0x0F) << 4) | (v2 >> 2));
    } else {
      int v2 = b64_val(c2);
      int v3 = b64_val(c3);
      if (v2 < 0 || v3 < 0) { secure_zero(dst, max_out); free(dst); return false; }
      dst[j++] = (uint8_t)((v0 << 2) | (v1 >> 4));
      dst[j++] = (uint8_t)(((v1 & 0x0F) << 4) | (v2 >> 2));
      dst[j++] = (uint8_t)(((v2 & 0x03) << 6) | v3);
    }
  }
  dst[j] = 0;
  *out_buf = dst;
  *out_len = j;
  return true;
}

/* ---- Strict RFC 8259 JSON Parser (NUL-safe, finite numbers, full UTF-8) ---- */

typedef enum {
  J_NULL = 0,
  J_BOOL,
  J_NUM,
  J_STR,
  J_ARR,
  J_OBJ
} jtype_t;

typedef struct jval jval_t;

typedef struct {
  char *key;
  size_t klen;
  jval_t *val;
} jpair_t;

struct jval {
  jtype_t type;
  bool bval;
  bool has_nul;
  double nval;
  char *sval;
  size_t slen;
  jval_t **items;
  size_t item_count;
  jpair_t *pairs;
  size_t pair_count;
};

static void jval_free(jval_t *v) {
  if (!v) return;
  if (v->type == J_STR) {
    if (v->sval) {
      secure_zero(v->sval, v->slen);
      free(v->sval);
    }
  } else if (v->type == J_ARR) {
    for (size_t i = 0; i < v->item_count; i++) jval_free(v->items[i]);
    free(v->items);
  } else if (v->type == J_OBJ) {
    for (size_t i = 0; i < v->pair_count; i++) {
      if (v->pairs[i].key) {
        secure_zero(v->pairs[i].key, v->pairs[i].klen);
        free(v->pairs[i].key);
      }
      jval_free(v->pairs[i].val);
    }
    free(v->pairs);
  }
  free(v);
}

static const char *j_skip_ws(const char *p) {
  while (*p == ' ' || *p == '\t' || *p == '\r' || *p == '\n') p++;
  return p;
}

static int hex_val(char c) {
  if (c >= '0' && c <= '9') return c - '0';
  if (c >= 'a' && c <= 'f') return c - 'a' + 10;
  if (c >= 'A' && c <= 'F') return c - 'A' + 10;
  return -1;
}

static bool parse_hex4(const char *p, uint32_t *out) {
  uint32_t v = 0;
  for (int i = 0; i < 4; i++) {
    int d = hex_val(p[i]);
    if (d < 0) return false;
    v = (v << 4) | (uint32_t)d;
  }
  *out = v;
  return true;
}

static void encode_utf8(buf_t *b, uint32_t cp) {
  char out[4];
  if (cp <= 0x7F) {
    out[0] = (char)cp;
    buf_add(b, out, 1);
  } else if (cp <= 0x7FF) {
    out[0] = (char)(0xC0 | (cp >> 6));
    out[1] = (char)(0x80 | (cp & 0x3F));
    buf_add(b, out, 2);
  } else if (cp <= 0xFFFF) {
    out[0] = (char)(0xE0 | (cp >> 12));
    out[1] = (char)(0x80 | ((cp >> 6) & 0x3F));
    out[2] = (char)(0x80 | (cp & 0x3F));
    buf_add(b, out, 3);
  } else if (cp <= 0x10FFFF) {
    out[0] = (char)(0xF0 | (cp >> 18));
    out[1] = (char)(0x80 | ((cp >> 12) & 0x3F));
    out[2] = (char)(0x80 | ((cp >> 6) & 0x3F));
    out[3] = (char)(0x80 | (cp & 0x3F));
    buf_add(b, out, 4);
  }
}

static const char *j_parse_raw_str(const char *p, char **out_str, size_t *out_len, bool *out_has_nul) {
  if (*p != '"') return NULL;
  p++;
  buf_t b = {0};
  bool saw_nul = false;
  while (*p && *p != '"') {
    unsigned char uc = (unsigned char)*p;
    if (uc < 0x20) {
      /* Unescaped control chars (including raw NUL) are invalid JSON. */
      buf_free_secure(&b);
      return NULL;
    }
    if (*p == '\\') {
      p++;
      switch (*p) {
        case '"': buf_add_char(&b, '"'); p++; break;
        case '\\': buf_add_char(&b, '\\'); p++; break;
        case '/': buf_add_char(&b, '/'); p++; break;
        case 'b': buf_add_char(&b, '\b'); p++; break;
        case 'f': buf_add_char(&b, '\f'); p++; break;
        case 'n': buf_add_char(&b, '\n'); p++; break;
        case 'r': buf_add_char(&b, '\r'); p++; break;
        case 't': buf_add_char(&b, '\t'); p++; break;
        case 'u': {
          uint32_t cp = 0;
          if (!parse_hex4(p + 1, &cp)) { buf_free_secure(&b); return NULL; }
          p += 5;
          if (cp == 0) {
            if (!out_has_nul) {
              /* Reject \u0000 unconditionally in object keys. */
              buf_free_secure(&b);
              return NULL;
            }
            saw_nul = true;
          }
          if (cp >= 0xD800 && cp <= 0xDBFF && p[0] == '\\' && p[1] == 'u') {
            uint32_t low = 0;
            if (parse_hex4(p + 2, &low) && low >= 0xDC00 && low <= 0xDFFF) {
              cp = 0x10000 + (((cp - 0xD800) << 10) | (low - 0xDC00));
              p += 6;
            }
          }
          encode_utf8(&b, cp);
          break;
        }
        default:
          buf_free_secure(&b);
          return NULL;
      }
    } else {
      buf_add_char(&b, *p++);
    }
  }
  if (*p != '"') {
    buf_free_secure(&b);
    return NULL;
  }
  size_t str_len = b.len;
  if (b.is_mmap) {
    *out_str = xstrndup(b.data, str_len);
    buf_free_secure(&b);
  } else {
    *out_str = b.data ? b.data : xstrdup("");
  }
  if (out_len) *out_len = str_len;
  if (out_has_nul) *out_has_nul = saw_nul;
  return p + 1;
}

static const char *j_parse_val(const char *p, jval_t **out, int depth);

static const char *j_parse_arr(const char *p, jval_t **out, int depth) {
  p++; /* '[' */
  p = j_skip_ws(p);
  jval_t *arr = xcalloc(1, sizeof *arr);
  arr->type = J_ARR;
  size_t cap = 0;
  if (*p == ']') {
    *out = arr;
    return p + 1;
  }
  for (;;) {
    jval_t *item = NULL;
    p = j_parse_val(p, &item, depth + 1);
    if (!p) { jval_free(arr); return NULL; }
    if (arr->item_count == cap) {
      cap = cap ? cap * 2 : 8;
      arr->items = xrealloc(arr->items, cap * sizeof *arr->items);
    }
    arr->items[arr->item_count++] = item;
    p = j_skip_ws(p);
    if (*p == ',') {
      p = j_skip_ws(p + 1);
      continue;
    }
    if (*p == ']') {
      *out = arr;
      return p + 1;
    }
    jval_free(arr);
    return NULL;
  }
}

static const char *j_parse_obj(const char *p, jval_t **out, int depth) {
  p++; /* '{' */
  p = j_skip_ws(p);
  jval_t *obj = xcalloc(1, sizeof *obj);
  obj->type = J_OBJ;
  size_t cap = 0;
  if (*p == '}') {
    *out = obj;
    return p + 1;
  }
  for (;;) {
    char *key = NULL;
    size_t klen = 0;
    p = j_parse_raw_str(p, &key, &klen, NULL);
    if (!p) { jval_free(obj); return NULL; }
    p = j_skip_ws(p);
    if (*p != ':') { secure_zero(key, klen); free(key); jval_free(obj); return NULL; }
    p = j_skip_ws(p + 1);
    jval_t *val = NULL;
    p = j_parse_val(p, &val, depth + 1);
    if (!p) { secure_zero(key, klen); free(key); jval_free(obj); return NULL; }
    if (obj->pair_count == cap) {
      cap = cap ? cap * 2 : 8;
      obj->pairs = xrealloc(obj->pairs, cap * sizeof *obj->pairs);
    }
    obj->pairs[obj->pair_count].key = key;
    obj->pairs[obj->pair_count].klen = klen;
    obj->pairs[obj->pair_count].val = val;
    obj->pair_count++;
    p = j_skip_ws(p);
    if (*p == ',') {
      p = j_skip_ws(p + 1);
      continue;
    }
    if (*p == '}') {
      *out = obj;
      return p + 1;
    }
    jval_free(obj);
    return NULL;
  }
}

static const char *j_parse_val(const char *p, jval_t **out, int depth) {
  if (depth > 32) return NULL;
  p = j_skip_ws(p);
  if (*p == '"') {
    jval_t *v = xcalloc(1, sizeof *v);
    v->type = J_STR;
    p = j_parse_raw_str(p, &v->sval, &v->slen, &v->has_nul);
    if (!p) { free(v); return NULL; }
    *out = v;
    return p;
  }
  if (*p == '{') return j_parse_obj(p, out, depth);
  if (*p == '[') return j_parse_arr(p, out, depth);
  if (strncmp(p, "true", 4) == 0) {
    jval_t *v = xcalloc(1, sizeof *v);
    v->type = J_BOOL;
    v->bval = true;
    *out = v;
    return p + 4;
  }
  if (strncmp(p, "false", 5) == 0) {
    jval_t *v = xcalloc(1, sizeof *v);
    v->type = J_BOOL;
    v->bval = false;
    *out = v;
    return p + 5;
  }
  if (strncmp(p, "null", 4) == 0) {
    jval_t *v = xcalloc(1, sizeof *v);
    v->type = J_NULL;
    *out = v;
    return p + 4;
  }
  if (*p == '-' || (*p >= '0' && *p <= '9')) {
    /* Strict RFC 8259 number grammar (rejects hex floats, NaN, Infinity, leading zeros). */
    const char *q = p;
    if (*q == '-') q++;
    if (*q == '0') {
      q++;
      if ((*q >= '0' && *q <= '9') || *q == 'x' || *q == 'X') return NULL;
    } else if (*q >= '1' && *q <= '9') {
      while (*q >= '0' && *q <= '9') q++;
    } else {
      return NULL;
    }
    if (*q == '.') {
      q++;
      if (!(*q >= '0' && *q <= '9')) return NULL;
      while (*q >= '0' && *q <= '9') q++;
    }
    if (*q == 'e' || *q == 'E') {
      q++;
      if (*q == '+' || *q == '-') q++;
      if (!(*q >= '0' && *q <= '9')) return NULL;
      while (*q >= '0' && *q <= '9') q++;
    }
    char *end = NULL;
    errno = 0;
    double n = strtod(p, &end);
    if (!end || end != q || errno == ERANGE || !isfinite(n)) return NULL;
    jval_t *v = xcalloc(1, sizeof *v);
    v->type = J_NUM;
    v->nval = n;
    *out = v;
    return end;
  }
  return NULL;
}

static jval_t *j_parse(const char *s) {
  jval_t *v = NULL;
  const char *p = j_parse_val(s, &v, 0);
  if (!p) return NULL;
  p = j_skip_ws(p);
  if (*p != '\0') {
    jval_free(v);
    return NULL;
  }
  return v;
}

static jval_t *j_get(const jval_t *obj, const char *key) {
  if (!obj || obj->type != J_OBJ) return NULL;
  for (size_t i = 0; i < obj->pair_count; i++) {
    if (strcmp(obj->pairs[i].key, key) == 0) return obj->pairs[i].val;
  }
  return NULL;
}

/* Rejects strings containing embedded NUL bytes (\u0000). */
static const char *j_str_safe(const jval_t *obj, const char *key, size_t *out_len, bool *had_nul) {
  if (had_nul) *had_nul = false;
  jval_t *v = j_get(obj, key);
  if (!v || v->type != J_STR) return NULL;
  if (v->has_nul) {
    if (had_nul) *had_nul = true;
    return NULL;
  }
  if (out_len) *out_len = v->slen;
  return v->sval;
}

static const char *j_str_raw(const jval_t *obj, const char *key, size_t *out_len, bool *has_nul) {
  jval_t *v = j_get(obj, key);
  if (!v || v->type != J_STR) return NULL;
  if (out_len) *out_len = v->slen;
  if (has_nul) *has_nul = v->has_nul;
  return v->sval;
}

static bool j_i64(const jval_t *obj, const char *key, int64_t *out) {
  jval_t *v = j_get(obj, key);
  if (!v || v->type != J_NUM) return false;
  if (!isfinite(v->nval)) return false;
  if (v->nval < -9007199254740991.0 || v->nval > 9007199254740991.0) return false;
  *out = (int64_t)v->nval;
  return true;
}

static bool j_u64(const jval_t *obj, const char *key, uint64_t *out) {
  int64_t signed_v = 0;
  if (!j_i64(obj, key, &signed_v) || signed_v < 0) return false;
  *out = (uint64_t)signed_v;
  return true;
}

static bool j_bool(const jval_t *obj, const char *key, bool fallback) {
  jval_t *v = j_get(obj, key);
  if (!v || v->type != J_BOOL) return fallback;
  return v->bval;
}

static bool j_has_bool(const jval_t *obj, const char *key, bool *out) {
  jval_t *v = j_get(obj, key);
  if (!v || v->type != J_BOOL) return false;
  *out = v->bval;
  return true;
}

/* ---- PtyReplay (1:1 match with electron/pty-replay.ts) ---- */

static const int TRACKED_MODES[13] = {
  1049, 1047, 47, 1, 25, 1000, 1002, 1003, 1005, 1006, 1015, 1004, 2004
};

typedef struct {
  buf_t body;
  bool truncated;
  uint32_t modes_mask;
  char carry[REPLAY_CARRY_BYTES];
  size_t carry_len;
} pty_replay_t;

static void replay_free(pty_replay_t *r) {
  buf_free(&r->body);
}

static int tracked_mode_index(int mode) {
  for (int i = 0; i < 13; i++) {
    if (TRACKED_MODES[i] == mode) return i;
  }
  return -1;
}

static void replay_track_modes(pty_replay_t *r, const char *data, size_t len) {
  size_t total = r->carry_len + len;
  char *text = xmalloc(total);
  if (r->carry_len > 0) memcpy(text, r->carry, r->carry_len);
  if (len > 0) memcpy(text + r->carry_len, data, len);

  size_t consumed = 0;
  for (size_t i = 0; i + 3 < total; i++) {
    if (text[i] == '\x1b' && text[i + 1] == '[' && text[i + 2] == '?') {
      size_t j = i + 3;
      size_t start = j;
      while (j < total && ((text[j] >= '0' && text[j] <= '9') || text[j] == ';')) j++;
      if (j > start && j < total && (text[j] == 'h' || text[j] == 'l')) {
        bool set = (text[j] == 'h');
        size_t p = start;
        while (p < j) {
          int mode = 0;
          bool digits = false;
          while (p < j && text[p] >= '0' && text[p] <= '9') {
            mode = mode * 10 + (text[p] - '0');
            digits = true;
            p++;
          }
          if (digits) {
            int idx = tracked_mode_index(mode);
            if (idx >= 0) {
              if (set) r->modes_mask |= (1U << idx);
              else r->modes_mask &= ~(1U << idx);
            }
          }
          if (p < j && text[p] == ';') p++;
        }
        consumed = j + 1;
        i = j;
      }
    }
  }

  size_t rest_len = total - consumed;
  const char *rest = text + consumed;
  r->carry_len = 0;
  for (size_t k = rest_len; k > 0; k--) {
    if (rest[k - 1] == '\x1b') {
      size_t tail_len = rest_len - (k - 1);
      if (tail_len <= REPLAY_CARRY_BYTES) {
        memcpy(r->carry, rest + (k - 1), tail_len);
        r->carry_len = tail_len;
      }
      break;
    }
  }
  free(text);
}

static void replay_push(pty_replay_t *r, const char *data, size_t len) {
  if (len == 0) return;
  replay_track_modes(r, data, len);
  buf_add(&r->body, data, len);
  if (r->body.len <= DEFAULT_REPLAY_BYTES) return;
  size_t cut = r->body.len - DEFAULT_REPLAY_BYTES;
  const char *nl = memchr(r->body.data + cut, '\n', r->body.len - cut);
  if (nl) cut = (size_t)(nl - r->body.data) + 1;
  else cut = r->body.len;
  size_t remain = r->body.len - cut;
  if (remain > 0) memmove(r->body.data, r->body.data + cut, remain);
  r->body.len = remain;
  r->body.data[remain] = '\0';
  r->truncated = true;
}

static void replay_build(const pty_replay_t *r, buf_t *out) {
  if (r->truncated && r->modes_mask != 0) {
    for (int i = 0; i < 13; i++) {
      if (r->modes_mask & (1U << i)) {
        char seq[24];
        int n = snprintf(seq, sizeof seq, "\x1b[?%dh", TRACKED_MODES[i]);
        if (n > 0) buf_add(out, seq, (size_t)n);
      }
    }
  }
  if (r->body.len > 0) buf_add(out, r->body.data, r->body.len);
}

/* ---- Bounded Sequence-Numbered Pipe Ring Buffer ---- */

typedef enum {
  PIPE_STREAM_STDOUT = 0,
  PIPE_STREAM_STDERR = 1
} pipe_stream_t;

typedef struct {
  uint64_t seq;
  int64_t at;
  uint32_t len;
  bool ends_newline;
} pipe_entry_t;

typedef struct {
  char *bytes;
  size_t bytes_alloc;
  size_t bytes_head;
  size_t bytes_len;
  size_t cap_bytes;

  pipe_entry_t *entries;
  size_t entries_alloc;
  size_t entries_head;
  size_t entries_count;

  bool line_bounded;
} pipe_ring_t;

static size_t g_total_pipe_ring_bytes = 0;

static void pipe_ring_init(pipe_ring_t *r, size_t cap_bytes, bool line_bounded) {
  memset(r, 0, sizeof *r);
  r->cap_bytes = cap_bytes;
  r->line_bounded = line_bounded;
}

static void pipe_ring_free(pipe_ring_t *r) {
  if (r->bytes_len <= g_total_pipe_ring_bytes) g_total_pipe_ring_bytes -= r->bytes_len;
  else g_total_pipe_ring_bytes = 0;
  if (r->bytes && r->bytes_alloc > 0) {
    munmap(r->bytes, r->bytes_alloc);
  }
  if (r->entries && r->entries_alloc > 0) {
    size_t ebytes = r->entries_alloc * sizeof *r->entries;
    if (ebytes >= BUF_MMAP_THRESHOLD) {
      size_t msz = (ebytes + BUF_PAGE_SIZE - 1U) & ~(size_t)(BUF_PAGE_SIZE - 1U);
      munmap(r->entries, msz);
    } else {
      free(r->entries);
    }
  }
  memset(r, 0, sizeof *r);
}

static uint64_t pipe_ring_pop_raw(pipe_ring_t *r) {
  if (r->entries_count == 0) return 0;
  pipe_entry_t e = r->entries[r->entries_head];
  r->entries_head = (r->entries_head + 1) % r->entries_alloc;
  r->entries_count--;
  if (r->bytes_alloc > 0) {
    r->bytes_head = (r->bytes_head + e.len) % r->bytes_alloc;
  }
  if (e.len <= r->bytes_len) r->bytes_len -= e.len;
  else r->bytes_len = 0;
  if (e.len <= g_total_pipe_ring_bytes) g_total_pipe_ring_bytes -= e.len;
  else g_total_pipe_ring_bytes = 0;
  return e.seq;
}

/* Evicts at least one entry; for stdout (line_bounded), evicts whole lines. */
static uint64_t pipe_ring_evict_frame(pipe_ring_t *r) {
  if (r->entries_count == 0) return 0;
  uint64_t max_evicted = 0;
  for (;;) {
    bool ends_nl = r->entries[r->entries_head].ends_newline;
    uint64_t seq = pipe_ring_pop_raw(r);
    if (seq > max_evicted) max_evicted = seq;
    if (!r->line_bounded || ends_nl || r->entries_count == 0) break;
  }
  return max_evicted;
}

static void pipe_ring_grow_bytes(pipe_ring_t *r, size_t needed) {
  if (needed <= r->bytes_alloc) return;
  /* Demand-paged anonymous mmap: only touched pages consume RSS, zero malloc slab churn, instant munmap release. */
  size_t sz = r->cap_bytes >= needed ? r->cap_bytes : needed;
  void *mem = mmap(NULL, sz, PROT_READ | PROT_WRITE, MAP_PRIVATE | MAP_ANON, -1, 0);
  if (mem == MAP_FAILED) abort();
  r->bytes = (char *)mem;
  r->bytes_alloc = sz;
  r->bytes_head = 0;
}

static void pipe_ring_grow_entries(pipe_ring_t *r) {
  if (r->entries_count < r->entries_alloc) return;
  size_t next = r->entries_alloc ? r->entries_alloc * 2 : 32;
  size_t next_bytes = next * sizeof(pipe_entry_t);
  pipe_entry_t *ne = NULL;
  if (next_bytes >= BUF_MMAP_THRESHOLD) {
    size_t msz = (next_bytes + BUF_PAGE_SIZE - 1U) & ~(size_t)(BUF_PAGE_SIZE - 1U);
    void *mem = mmap(NULL, msz, PROT_READ | PROT_WRITE, MAP_PRIVATE | MAP_ANON, -1, 0);
    if (mem == MAP_FAILED) abort();
    ne = (pipe_entry_t *)mem;
  } else {
    ne = xmalloc(next_bytes);
  }
  for (size_t i = 0; i < r->entries_count; i++) {
    ne[i] = r->entries[(r->entries_head + i) % r->entries_alloc];
  }
  if (r->entries && r->entries_alloc > 0) {
    size_t old_bytes = r->entries_alloc * sizeof(pipe_entry_t);
    if (old_bytes >= BUF_MMAP_THRESHOLD) {
      size_t msz = (old_bytes + BUF_PAGE_SIZE - 1U) & ~(size_t)(BUF_PAGE_SIZE - 1U);
      munmap(r->entries, msz);
    } else {
      free(r->entries);
    }
  }
  r->entries = ne;
  r->entries_alloc = next;
  r->entries_head = 0;
}

/* Returns highest evicted seq (0 if nothing evicted). */
static uint64_t pipe_ring_push(
  pipe_ring_t *r,
  uint64_t seq,
  int64_t at,
  const char *data,
  size_t len,
  bool ends_newline
) {
  uint64_t evicted = 0;
  if (len == 0) return 0;
  if (len > r->cap_bytes) {
    /* Single chunk exceeds entire ring capacity: drop ring + this chunk, mark truncated. */
    while (r->entries_count > 0) {
      uint64_t s = pipe_ring_pop_raw(r);
      if (s > evicted) evicted = s;
    }
    if (seq > evicted) evicted = seq;
    return evicted;
  }
  while (r->entries_count > 0 && r->bytes_len + len > r->cap_bytes) {
    uint64_t s = pipe_ring_evict_frame(r);
    if (s > evicted) evicted = s;
  }
  pipe_ring_grow_bytes(r, r->bytes_len + len);
  pipe_ring_grow_entries(r);

  size_t tail = (r->bytes_head + r->bytes_len) % r->bytes_alloc;
  size_t first = r->bytes_alloc - tail;
  if (first > len) first = len;
  memcpy(r->bytes + tail, data, first);
  if (len > first) {
    memcpy(r->bytes, data + first, len - first);
  }
  r->bytes_len += len;
  g_total_pipe_ring_bytes += len;

  size_t eidx = (r->entries_head + r->entries_count) % r->entries_alloc;
  r->entries[eidx].seq = seq;
  r->entries[eidx].at = at;
  r->entries[eidx].len = (uint32_t)len;
  r->entries[eidx].ends_newline = ends_newline;
  r->entries_count++;
  return evicted;
}

static void pipe_ring_append_entry_json(
  buf_t *out,
  const pipe_ring_t *r,
  size_t entry_offset,
  size_t byte_offset,
  pipe_stream_t stream
) {
  const pipe_entry_t *e = &r->entries[(r->entries_head + entry_offset) % r->entries_alloc];
  buf_add_cstr(out, "{\"seq\":");
  buf_add_u64(out, e->seq);
  buf_add_cstr(out, ",\"stream\":");
  buf_add_cstr(out, stream == PIPE_STREAM_STDOUT ? "\"stdout\"" : "\"stderr\"");
  buf_add_cstr(out, ",\"encoding\":\"utf8\",\"data\":");

  if (e->len == 0) {
    buf_add_cstr(out, "\"\"");
  } else {
    size_t pos = (r->bytes_head + byte_offset) % r->bytes_alloc;
    size_t first = r->bytes_alloc - pos;
    if (first >= e->len) {
      buf_add_json_str_n(out, r->bytes + pos, e->len);
    } else {
      char *tmp = xmalloc(e->len);
      memcpy(tmp, r->bytes + pos, first);
      memcpy(tmp + first, r->bytes, e->len - first);
      buf_add_json_str_n(out, tmp, e->len);
      free(tmp);
    }
  }
  buf_add_cstr(out, ",\"at\":");
  buf_add_i64(out, e->at);
  buf_add_char(out, '}');
}

static uint64_t pipe_ring_oldest_seq(const pipe_ring_t *r) {
  if (r->entries_count == 0) return 0;
  return r->entries[r->entries_head].seq;
}

/* ---- Daemon Data Structures ---- */

typedef enum {
  MODE_PTY = 0,
  MODE_PIPE = 1
} session_mode_t;

typedef struct {
  char *provider;
  char *tool_pack;
  char *workdesk_id;
  char *chat_id;
  char *agent_session_id;
  char *label;
} session_meta_t;

typedef struct client client_t;

typedef struct live_session {
  char *terminal_id;
  char instance_id[37];
  session_mode_t mode;
  session_meta_t meta;
  pid_t pid;

  /* PTY fields */
  int master_fd;
  int cols;
  int rows;
  pty_replay_t replay;
  buf_t pty_out;
  size_t pty_out_off;
  uint8_t utf8_carry[4];
  size_t utf8_carry_len;

  /* Pipe fields */
  int stdin_fd;
  int stdout_fd;
  int stderr_fd;
  bool stdin_closed;
  bool close_stdin_after_flush;
  buf_t stdin_buf;
  size_t stdin_off;
  uint8_t stdout_utf8_carry[4];
  size_t stdout_utf8_carry_len;
  uint8_t stderr_utf8_carry[4];
  size_t stderr_utf8_carry_len;
  bool stdout_mid_line;
  pipe_ring_t stdout_ring;
  pipe_ring_t stderr_ring;
  uint64_t last_seq;
  uint64_t evicted_max_seq;
  bool custom_ring_cap;
  client_t *controller;
  uint64_t controller_epoch;

  char *cwd;
  int64_t started_at;
  bool exited;
  bool has_exit_code;
  int exit_code;
  const char *exit_signal;
  int64_t exited_at;
  bool stopping;
  int64_t kill_grace_ms;
  int64_t stop_started_mono;
  bool sigkill_sent;
  int64_t sigkill_sent_mono;
  struct live_session *next;
} live_session_t;

typedef struct exited_session {
  char *terminal_id;
  char instance_id[37];
  session_mode_t mode;
  session_meta_t meta;
  pid_t pid;
  int cols;
  int rows;
  char *cwd;
  int64_t started_at;
  bool has_exit_code;
  int exit_code;
  const char *exit_signal;
  int64_t exited_at;
  char *replay;
  size_t replay_len;
  pipe_ring_t stdout_ring;
  pipe_ring_t stderr_ring;
  uint64_t last_seq;
  uint64_t evicted_max_seq;
  struct exited_session *next;
} exited_session_t;

typedef struct id_set_node {
  char id[37];
  struct id_set_node *next;
} id_set_node_t;

struct client {
  int fd;
  bool authed;
  bool dead;
  bool close_after_write;
  int64_t connected_mono;
  int64_t last_write_mono;
  buf_t in_buf;
  buf_t out_buf;
  size_t out_off;
  id_set_node_t *watching;
  id_set_node_t *behind;
  struct client *next;
};

static char g_socket_path[PATH_MAX];
static char g_meta_path[PATH_MAX];
static char g_token[65];
static ino_t g_socket_inode = 0;
static int g_listen_fd = -1;
static int g_sig_pipe[2] = {-1, -1};
static int64_t g_daemon_started_at = 0;

static int64_t g_idle_shutdown_ms = DEFAULT_IDLE_SHUTDOWN_MS;
static int64_t g_kill_grace_ms = DEFAULT_KILL_GRACE_MS;
static int64_t g_auth_timeout_ms = DEFAULT_AUTH_TIMEOUT_MS;
static size_t g_max_stdin_bytes = DEFAULT_MAX_STDIN_QUEUE_BYTES;
static size_t g_max_backlog = DEFAULT_MAX_CLIENT_BACKLOG;
static size_t g_max_backlog_hard = MAX_CLIENT_BACKLOG_HARD;

static live_session_t *g_sessions = NULL;
static exited_session_t *g_exited = NULL;
static size_t g_exited_count = 0;
static client_t *g_clients = NULL;
static size_t g_client_count = 0;

static bool g_shutting_down = false;
static int64_t g_shutdown_started_mono = 0;
static int64_t g_idle_deadline_mono = 0;
/* Reusable scratch buffer for hot-path event serialization (eliminates per-chunk malloc churn). */
static buf_t g_event_scratch = {0};

/* ---- Signal Handling (self-pipe) ---- */

static void on_sigchld(int sig) {
  (void)sig;
  int saved = errno;
  char c = 'C';
  ssize_t r = write(g_sig_pipe[1], &c, 1);
  (void)r;
  errno = saved;
}

static void on_sigterm(int sig) {
  (void)sig;
  int saved = errno;
  char c = 'T';
  ssize_t r = write(g_sig_pipe[1], &c, 1);
  (void)r;
  errno = saved;
}

/* ---- ID Set Helpers ---- */

static bool id_set_has(id_set_node_t *head, const char *id) {
  for (id_set_node_t *n = head; n; n = n->next) {
    if (strcmp(n->id, id) == 0) return true;
  }
  return false;
}

static void id_set_add(id_set_node_t **head, const char *id) {
  if (id_set_has(*head, id)) return;
  id_set_node_t *n = xcalloc(1, sizeof *n);
  snprintf(n->id, sizeof n->id, "%s", id);
  n->next = *head;
  *head = n;
}

static bool id_set_del(id_set_node_t **head, const char *id) {
  id_set_node_t **pp = head;
  while (*pp) {
    if (strcmp((*pp)->id, id) == 0) {
      id_set_node_t *rm = *pp;
      *pp = rm->next;
      free(rm);
      return true;
    }
    pp = &(*pp)->next;
  }
  return false;
}

static void id_set_clear(id_set_node_t **head) {
  id_set_node_t *cur = *head;
  while (cur) {
    id_set_node_t *next = cur->next;
    free(cur);
    cur = next;
  }
  *head = NULL;
}

/* ---- Session & Client Lookup ---- */

static void meta_free(session_meta_t *m) {
  free(m->provider);
  free(m->tool_pack);
  free(m->workdesk_id);
  free(m->chat_id);
  free(m->agent_session_id);
  free(m->label);
  memset(m, 0, sizeof *m);
}

static session_meta_t meta_clone(const session_meta_t *src) {
  session_meta_t m = {0};
  if (src->provider) m.provider = xstrdup(src->provider);
  if (src->tool_pack) m.tool_pack = xstrdup(src->tool_pack);
  if (src->workdesk_id) m.workdesk_id = xstrdup(src->workdesk_id);
  if (src->chat_id) m.chat_id = xstrdup(src->chat_id);
  if (src->agent_session_id) m.agent_session_id = xstrdup(src->agent_session_id);
  if (src->label) m.label = xstrdup(src->label);
  return m;
}

static char *clean_short_str(const jval_t *obj, const char *key, size_t max_len) {
  size_t len = 0;
  const char *s = j_str_safe(obj, key, &len, NULL);
  if (s && len > 0 && len <= max_len) return xstrdup(s);
  return NULL;
}

static session_meta_t clean_meta(const jval_t *raw) {
  session_meta_t m = {0};
  if (!raw || raw->type != J_OBJ) return m;
  m.provider = clean_short_str(raw, "provider", 100);
  m.tool_pack = clean_short_str(raw, "toolPack", 100);
  m.workdesk_id = clean_short_str(raw, "workdeskId", 128);
  m.chat_id = clean_short_str(raw, "chatId", 128);
  m.agent_session_id = clean_short_str(raw, "agentSessionId", 128);
  m.label = clean_short_str(raw, "label", 160);
  return m;
}

static void live_session_free(live_session_t *s) {
  if (!s) return;
  if (s->master_fd >= 0) close(s->master_fd);
  if (s->stdin_fd >= 0) close(s->stdin_fd);
  if (s->stdout_fd >= 0) close(s->stdout_fd);
  if (s->stderr_fd >= 0) close(s->stderr_fd);
  free(s->terminal_id);
  meta_free(&s->meta);
  free(s->cwd);
  replay_free(&s->replay);
  buf_free_secure(&s->pty_out);
  buf_free_secure(&s->stdin_buf);
  pipe_ring_free(&s->stdout_ring);
  pipe_ring_free(&s->stderr_ring);
  free(s);
}

static void exited_session_free(exited_session_t *ex) {
  if (!ex) return;
  free(ex->terminal_id);
  meta_free(&ex->meta);
  free(ex->cwd);
  free(ex->replay);
  pipe_ring_free(&ex->stdout_ring);
  pipe_ring_free(&ex->stderr_ring);
  free(ex);
}

static live_session_t *find_live_by_terminal(const char *terminal_id) {
  for (live_session_t *s = g_sessions; s; s = s->next) {
    if (!s->stopping && strcmp(s->terminal_id, terminal_id) == 0) return s;
  }
  return NULL;
}

static live_session_t *find_live_for(const char *terminal_id, const char *instance_id) {
  live_session_t *s = find_live_by_terminal(terminal_id);
  if (!s) return NULL;
  if (instance_id && strcmp(s->instance_id, instance_id) != 0) return NULL;
  return s;
}

static live_session_t *find_any_by_instance(const char *instance_id) {
  for (live_session_t *s = g_sessions; s; s = s->next) {
    if (strcmp(s->instance_id, instance_id) == 0) return s;
  }
  return NULL;
}

static exited_session_t *find_exited(const char *terminal_id) {
  for (exited_session_t *ex = g_exited; ex; ex = ex->next) {
    if (strcmp(ex->terminal_id, terminal_id) == 0) return ex;
  }
  return NULL;
}

static void delete_exited(const char *terminal_id, const char *instance_id) {
  exited_session_t **pp = &g_exited;
  while (*pp) {
    exited_session_t *cur = *pp;
    if (strcmp(cur->terminal_id, terminal_id) == 0 &&
        (!instance_id || strcmp(cur->instance_id, instance_id) == 0)) {
      *pp = cur->next;
      exited_session_free(cur);
      g_exited_count--;
      return;
    }
    pp = &cur->next;
  }
}

static void record_exited(live_session_t *s) {
  delete_exited(s->terminal_id, NULL);
  exited_session_t *ex = xcalloc(1, sizeof *ex);
  ex->terminal_id = xstrdup(s->terminal_id);
  memcpy(ex->instance_id, s->instance_id, sizeof ex->instance_id);
  ex->mode = s->mode;
  ex->meta = meta_clone(&s->meta);
  ex->pid = s->pid;
  ex->cols = s->cols;
  ex->rows = s->rows;
  ex->cwd = xstrdup(s->cwd);
  ex->started_at = s->started_at;
  ex->has_exit_code = s->has_exit_code;
  ex->exit_code = s->exit_code;
  ex->exit_signal = s->exit_signal;
  ex->exited_at = s->exited_at;
  if (s->mode == MODE_PTY) {
    buf_t rep = {0};
    replay_build(&s->replay, &rep);
    ex->replay = rep.data ? rep.data : xstrdup("");
    ex->replay_len = rep.len;
  } else {
    /* Transfer pipe rings without copying. */
    ex->stdout_ring = s->stdout_ring;
    ex->stderr_ring = s->stderr_ring;
    memset(&s->stdout_ring, 0, sizeof s->stdout_ring);
    memset(&s->stderr_ring, 0, sizeof s->stderr_ring);
    ex->last_seq = s->last_seq;
    ex->evicted_max_seq = s->evicted_max_seq;
  }

  exited_session_t **tail = &g_exited;
  while (*tail) tail = &(*tail)->next;
  *tail = ex;
  g_exited_count++;

  while (g_exited_count > MAX_EXITED_RECORDS && g_exited) {
    exited_session_t *old = g_exited;
    g_exited = old->next;
    exited_session_free(old);
    g_exited_count--;
  }
}

static bool has_authed_client(void) {
  for (client_t *c = g_clients; c; c = c->next) {
    if (!c->dead && c->authed) return true;
  }
  return false;
}

static bool is_daemon_idle(void) {
  return g_sessions == NULL && g_exited_count == 0 && !has_authed_client();
}

static void reset_idle_timer(void) {
  g_idle_deadline_mono = 0;
  if (g_shutting_down || g_idle_shutdown_ms <= 0) return;
  if (is_daemon_idle()) {
    g_idle_deadline_mono = mono_ms() + g_idle_shutdown_ms;
  }
}

/* Enforce global pipe ring budget so 6 active sessions always stay <= 15 MB RSS. */
static void enforce_global_pipe_ring_budget(void) {
  while (g_total_pipe_ring_bytes > DEFAULT_GLOBAL_PIPE_RING_BYTES) {
    live_session_t *largest_live = NULL;
    size_t max_bytes = 0;
    for (live_session_t *s = g_sessions; s; s = s->next) {
      if (s->mode != MODE_PIPE || s->custom_ring_cap) continue;
      size_t used = s->stdout_ring.bytes_len + s->stderr_ring.bytes_len;
      if (used > max_bytes && (s->stdout_ring.entries_count > 1 || s->stderr_ring.entries_count > 1)) {
        max_bytes = used;
        largest_live = s;
      }
    }
    if (largest_live) {
      pipe_ring_t *target = (largest_live->stdout_ring.bytes_len >= largest_live->stderr_ring.bytes_len &&
                             largest_live->stdout_ring.entries_count > 1)
                              ? &largest_live->stdout_ring
                              : &largest_live->stderr_ring;
      uint64_t ev = pipe_ring_evict_frame(target);
      if (ev > largest_live->evicted_max_seq) largest_live->evicted_max_seq = ev;
      continue;
    }
    /* Fall back to evicting oldest exited pipe rings if any. */
    exited_session_t *largest_ex = NULL;
    max_bytes = 0;
    for (exited_session_t *ex = g_exited; ex; ex = ex->next) {
      if (ex->mode != MODE_PIPE) continue;
      size_t used = ex->stdout_ring.bytes_len + ex->stderr_ring.bytes_len;
      if (used > max_bytes && (ex->stdout_ring.entries_count > 0 || ex->stderr_ring.entries_count > 0)) {
        max_bytes = used;
        largest_ex = ex;
      }
    }
    if (!largest_ex) break;
    pipe_ring_t *target = (largest_ex->stdout_ring.bytes_len >= largest_ex->stderr_ring.bytes_len &&
                           largest_ex->stdout_ring.entries_count > 0)
                            ? &largest_ex->stdout_ring
                            : &largest_ex->stderr_ring;
    uint64_t ev = pipe_ring_evict_frame(target);
    if (ev > largest_ex->evicted_max_seq) largest_ex->evicted_max_seq = ev;
  }
}

/* ---- Client Writing & Backpressure ---- */

static size_t client_pending_bytes(const client_t *c) {
  return c->out_buf.len - c->out_off;
}

static void client_flush(client_t *c) {
  bool wrote = false;
  while (!c->dead && c->out_off < c->out_buf.len) {
    ssize_t w = write(c->fd, c->out_buf.data + c->out_off, c->out_buf.len - c->out_off);
    if (w > 0) {
      c->out_off += (size_t)w;
      wrote = true;
    } else if (w < 0 && errno == EINTR) {
      continue;
    } else if (w < 0 && (errno == EAGAIN || errno == EWOULDBLOCK)) {
      break;
    } else {
      c->dead = true;
      return;
    }
  }
  if (wrote || c->out_off == c->out_buf.len) {
    c->last_write_mono = mono_ms();
  }
  if (c->out_off == c->out_buf.len) {
    c->out_buf.len = 0;
    c->out_off = 0;
    if (c->out_buf.cap > 1024U * 1024U) buf_free(&c->out_buf);
    if (c->close_after_write) c->dead = true;
  } else if (c->out_off > 65536 && c->out_off > c->out_buf.len / 2) {
    size_t rem = c->out_buf.len - c->out_off;
    if (c->out_buf.cap > 1024U * 1024U && rem < 256U * 1024U) {
      buf_t shrunk = {0};
      buf_add(&shrunk, c->out_buf.data + c->out_off, rem);
      buf_free(&c->out_buf);
      c->out_buf = shrunk;
    } else {
      memmove(c->out_buf.data, c->out_buf.data + c->out_off, rem);
      c->out_buf.len = rem;
    }
    c->out_off = 0;
  }
}

static void client_send_raw(client_t *c, const char *json, size_t len) {
  if (c->dead) return;
  if (client_pending_bytes(c) + len + 1 > g_max_backlog_hard) {
    c->dead = true;
    buf_free(&c->out_buf);
    c->out_off = 0;
    return;
  }
  if (c->out_off > 0 && c->out_buf.len + len + 2 > c->out_buf.cap) {
    size_t rem = c->out_buf.len - c->out_off;
    if (rem > 0) memmove(c->out_buf.data, c->out_buf.data + c->out_off, rem);
    c->out_buf.len = rem;
    c->out_off = 0;
  }
  buf_add(&c->out_buf, json, len);
  buf_add_char(&c->out_buf, '\n');
  client_flush(c);
}

static void send_ok_raw(client_t *c, int64_t req_id, const char *result_json) {
  buf_t b = {0};
  buf_add_cstr(&b, "{\"id\":");
  buf_add_i64(&b, req_id);
  buf_add_cstr(&b, ",\"ok\":true");
  if (result_json) {
    buf_add_cstr(&b, ",\"result\":");
    buf_add_cstr(&b, result_json);
  }
  buf_add_char(&b, '}');
  client_send_raw(c, b.data, b.len);
  buf_free(&b);
}

static void send_fail(client_t *c, int64_t req_id, const char *error_msg) {
  buf_t b = {0};
  buf_add_cstr(&b, "{\"id\":");
  buf_add_i64(&b, req_id);
  buf_add_cstr(&b, ",\"ok\":false,\"error\":");
  buf_add_json_str(&b, error_msg);
  buf_add_char(&b, '}');
  client_send_raw(c, b.data, b.len);
  buf_free(&b);
}

static void send_fail_code(client_t *c, int64_t req_id, const char *error_msg, const char *code) {
  buf_t b = {0};
  buf_add_cstr(&b, "{\"id\":");
  buf_add_i64(&b, req_id);
  buf_add_cstr(&b, ",\"ok\":false,\"error\":");
  buf_add_json_str(&b, error_msg);
  if (code) {
    buf_add_cstr(&b, ",\"code\":");
    buf_add_json_str(&b, code);
  }
  buf_add_char(&b, '}');
  client_send_raw(c, b.data, b.len);
  buf_free(&b);
}

static void append_meta_fields(buf_t *b, const session_meta_t *m) {
  if (m->provider) {
    buf_add_cstr(b, ",\"provider\":");
    buf_add_json_str(b, m->provider);
  }
  if (m->tool_pack) {
    buf_add_cstr(b, ",\"toolPack\":");
    buf_add_json_str(b, m->tool_pack);
  }
  if (m->workdesk_id) {
    buf_add_cstr(b, ",\"workdeskId\":");
    buf_add_json_str(b, m->workdesk_id);
  }
  if (m->chat_id) {
    buf_add_cstr(b, ",\"chatId\":");
    buf_add_json_str(b, m->chat_id);
  }
  if (m->agent_session_id) {
    buf_add_cstr(b, ",\"agentSessionId\":");
    buf_add_json_str(b, m->agent_session_id);
  }
  if (m->label) {
    buf_add_cstr(b, ",\"label\":");
    buf_add_json_str(b, m->label);
  }
}

static void append_meta_object_field(buf_t *b, const session_meta_t *m) {
  if (!m->provider && !m->tool_pack && !m->workdesk_id && !m->chat_id && !m->agent_session_id && !m->label) {
    return;
  }
  buf_add_cstr(b, ",\"meta\":{");
  bool first = true;
  if (m->provider) {
    buf_add_cstr(b, "\"provider\":");
    buf_add_json_str(b, m->provider);
    first = false;
  }
  if (m->tool_pack) {
    if (!first) buf_add_char(b, ',');
    buf_add_cstr(b, "\"toolPack\":");
    buf_add_json_str(b, m->tool_pack);
    first = false;
  }
  if (m->workdesk_id) {
    if (!first) buf_add_char(b, ',');
    buf_add_cstr(b, "\"workdeskId\":");
    buf_add_json_str(b, m->workdesk_id);
    first = false;
  }
  if (m->chat_id) {
    if (!first) buf_add_char(b, ',');
    buf_add_cstr(b, "\"chatId\":");
    buf_add_json_str(b, m->chat_id);
    first = false;
  }
  if (m->agent_session_id) {
    if (!first) buf_add_char(b, ',');
    buf_add_cstr(b, "\"agentSessionId\":");
    buf_add_json_str(b, m->agent_session_id);
    first = false;
  }
  if (m->label) {
    if (!first) buf_add_char(b, ',');
    buf_add_cstr(b, "\"label\":");
    buf_add_json_str(b, m->label);
  }
  buf_add_char(b, '}');
}

/* Computes cursor summary + writes replayChunks JSON array merging stdout_ring & stderr_ring in seq order. */
typedef struct {
  uint64_t after_seq;
  uint64_t oldest_buffered_seq;
  uint64_t first_available_seq;
  uint64_t latest_seq;
  uint64_t next_seq;
  bool truncated;
} pipe_cursor_t;

static pipe_cursor_t compute_pipe_cursor(
  const pipe_ring_t *out_r,
  const pipe_ring_t *err_r,
  uint64_t last_seq,
  uint64_t evicted_max_seq,
  uint64_t after_seq
) {
  pipe_cursor_t cur = {0};
  cur.after_seq = after_seq;
  cur.latest_seq = last_seq;
  cur.next_seq = last_seq + 1;

  uint64_t o1 = pipe_ring_oldest_seq(out_r);
  uint64_t o2 = pipe_ring_oldest_seq(err_r);
  uint64_t oldest = 0;
  if (o1 > 0 && o2 > 0) oldest = o1 < o2 ? o1 : o2;
  else oldest = o1 > 0 ? o1 : o2;

  cur.oldest_buffered_seq = oldest;
  if (evicted_max_seq > 0) {
    cur.first_available_seq = (evicted_max_seq + 1 <= last_seq) ? (evicted_max_seq + 1) : 0;
  } else {
    cur.first_available_seq = oldest;
  }

  bool evicted_gap = (evicted_max_seq > 0 && after_seq < evicted_max_seq);
  bool head_gap = (oldest > 0) && (after_seq > 0 ? after_seq < oldest - 1 : oldest > 1);
  cur.truncated = evicted_gap || head_gap;
  return cur;
}

static void append_pipe_replay_chunks(
  buf_t *b,
  const pipe_ring_t *out_r,
  const pipe_ring_t *err_r,
  uint64_t after_seq
) {
  buf_add_char(b, '[');
  size_t i1 = 0, b1 = 0;
  size_t i2 = 0, b2 = 0;
  bool first = true;
  while (i1 < out_r->entries_count || i2 < err_r->entries_count) {
    bool take_out = false;
    if (i1 < out_r->entries_count && i2 < err_r->entries_count) {
      uint64_t s1 = out_r->entries[(out_r->entries_head + i1) % out_r->entries_alloc].seq;
      uint64_t s2 = err_r->entries[(err_r->entries_head + i2) % err_r->entries_alloc].seq;
      take_out = s1 <= s2;
    } else {
      take_out = (i1 < out_r->entries_count);
    }

    if (take_out) {
      const pipe_entry_t *e = &out_r->entries[(out_r->entries_head + i1) % out_r->entries_alloc];
      if (e->seq > after_seq) {
        if (!first) buf_add_char(b, ',');
        first = false;
        pipe_ring_append_entry_json(b, out_r, i1, b1, PIPE_STREAM_STDOUT);
      }
      b1 += e->len;
      i1++;
    } else {
      const pipe_entry_t *e = &err_r->entries[(err_r->entries_head + i2) % err_r->entries_alloc];
      if (e->seq > after_seq) {
        if (!first) buf_add_char(b, ',');
        first = false;
        pipe_ring_append_entry_json(b, err_r, i2, b2, PIPE_STREAM_STDERR);
      }
      b2 += e->len;
      i2++;
    }
  }
  buf_add_char(b, ']');
}

static void append_pipe_cursor_obj(buf_t *b, const pipe_cursor_t *cur) {
  buf_add_cstr(b, "{\"afterSeq\":");
  buf_add_u64(b, cur->after_seq);
  buf_add_cstr(b, ",\"oldestBufferedSeq\":");
  buf_add_u64(b, cur->oldest_buffered_seq);
  buf_add_cstr(b, ",\"latestSeq\":");
  buf_add_u64(b, cur->latest_seq);
  buf_add_cstr(b, ",\"truncated\":");
  buf_add_cstr(b, cur->truncated ? "true" : "false");
  buf_add_char(b, '}');
}

static void append_pipe_session_info(buf_t *b, const live_session_t *s) {
  pipe_cursor_t cur = compute_pipe_cursor(&s->stdout_ring, &s->stderr_ring, s->last_seq, s->evicted_max_seq, 0);
  buf_add_cstr(b, "{\"sessionId\":");
  buf_add_json_str(b, s->terminal_id);
  buf_add_cstr(b, ",\"terminalId\":");
  buf_add_json_str(b, s->terminal_id);
  buf_add_cstr(b, ",\"instanceId\":");
  buf_add_json_str(b, s->instance_id);
  buf_add_cstr(b, ",\"mode\":\"pipe\",\"pid\":");
  buf_add_i64(b, (int64_t)s->pid);
  buf_add_cstr(b, ",\"cwd\":");
  buf_add_json_str(b, s->cwd);
  buf_add_cstr(b, ",\"argv\":[],\"startedAt\":");
  buf_add_i64(b, s->started_at);
  buf_add_cstr(b, ",\"status\":");
  buf_add_cstr(b, s->stopping ? "\"closing\"" : "\"running\"");
  buf_add_cstr(b, ",\"alive\":true");
  if (s->stopping) buf_add_cstr(b, ",\"closing\":true");
  buf_add_cstr(b, ",\"exitCode\":null,\"signal\":null,\"exitedAt\":null,\"lastSeq\":");
  buf_add_u64(b, s->last_seq);
  buf_add_cstr(b, ",\"oldestBufferedSeq\":");
  buf_add_u64(b, cur.oldest_buffered_seq);
  buf_add_cstr(b, ",\"bufferedBytes\":");
  buf_add_u64(b, (uint64_t)(s->stdout_ring.bytes_len + s->stderr_ring.bytes_len));
  buf_add_cstr(b, ",\"controllerEpoch\":");
  buf_add_u64(b, s->controller_epoch);
  buf_add_cstr(b, ",\"stdinClosed\":");
  buf_add_cstr(b, s->stdin_closed ? "true" : "false");
  buf_add_cstr(b, ",\"pendingApprovals\":[]");
  append_meta_fields(b, &s->meta);
  append_meta_object_field(b, &s->meta);
  buf_add_char(b, '}');
}

static void append_pipe_exited_record(buf_t *b, const exited_session_t *ex) {
  buf_add_cstr(b, "{\"sessionId\":");
  buf_add_json_str(b, ex->terminal_id);
  buf_add_cstr(b, ",\"instanceId\":");
  buf_add_json_str(b, ex->instance_id);
  buf_add_cstr(b, ",\"pid\":");
  buf_add_i64(b, (int64_t)ex->pid);
  buf_add_cstr(b, ",\"exitCode\":");
  if (ex->has_exit_code) buf_add_i64(b, ex->exit_code);
  else buf_add_cstr(b, "null");
  buf_add_cstr(b, ",\"signal\":");
  if (ex->exit_signal) buf_add_json_str(b, ex->exit_signal);
  else buf_add_cstr(b, "null");
  buf_add_cstr(b, ",\"startedAt\":");
  buf_add_i64(b, ex->started_at);
  buf_add_cstr(b, ",\"exitedAt\":");
  buf_add_i64(b, ex->exited_at);
  buf_add_cstr(b, ",\"lastSeq\":");
  buf_add_u64(b, ex->last_seq);
  append_meta_object_field(b, &ex->meta);
  buf_add_char(b, '}');
}

static void append_live_info(buf_t *b, const live_session_t *s, bool with_replay, uint64_t after_seq) {
  buf_add_cstr(b, "{\"terminalId\":");
  buf_add_json_str(b, s->terminal_id);
  buf_add_cstr(b, ",\"instanceId\":");
  buf_add_json_str(b, s->instance_id);
  buf_add_cstr(b, ",\"mode\":");
  buf_add_cstr(b, s->mode == MODE_PIPE ? "\"pipe\"" : "\"pty\"");
  append_meta_fields(b, &s->meta);
  buf_add_cstr(b, ",\"pid\":");
  buf_add_i64(b, (int64_t)s->pid);
  buf_add_cstr(b, ",\"cols\":");
  buf_add_i64(b, s->cols);
  buf_add_cstr(b, ",\"rows\":");
  buf_add_i64(b, s->rows);
  buf_add_cstr(b, ",\"cwd\":");
  buf_add_json_str(b, s->cwd);
  buf_add_cstr(b, ",\"startedAt\":");
  buf_add_i64(b, s->started_at);
  buf_add_cstr(b, ",\"alive\":true,\"exitCode\":null,\"signal\":null,\"exitedAt\":null");
  if (s->stopping) buf_add_cstr(b, ",\"closing\":true");
  if (s->mode == MODE_PIPE) {
    pipe_cursor_t cur = compute_pipe_cursor(&s->stdout_ring, &s->stderr_ring, s->last_seq, s->evicted_max_seq, after_seq);
    buf_add_cstr(b, ",\"lastSeq\":");
    buf_add_u64(b, s->last_seq);
    buf_add_cstr(b, ",\"oldestBufferedSeq\":");
    buf_add_u64(b, cur.oldest_buffered_seq);
    buf_add_cstr(b, ",\"bufferedBytes\":");
    buf_add_u64(b, (uint64_t)(s->stdout_ring.bytes_len + s->stderr_ring.bytes_len));
    buf_add_cstr(b, ",\"controllerEpoch\":");
    buf_add_u64(b, s->controller_epoch);
    buf_add_cstr(b, ",\"stdinClosed\":");
    buf_add_cstr(b, s->stdin_closed ? "true" : "false");
    if (with_replay) {
      buf_add_cstr(b, ",\"nextSeq\":");
      buf_add_u64(b, cur.next_seq);
      buf_add_cstr(b, ",\"firstAvailableSeq\":");
      buf_add_u64(b, cur.first_available_seq);
      buf_add_cstr(b, ",\"truncated\":");
      buf_add_cstr(b, cur.truncated ? "true" : "false");
      buf_add_cstr(b, ",\"cursor\":");
      append_pipe_cursor_obj(b, &cur);
      buf_add_cstr(b, ",\"replayChunks\":");
      append_pipe_replay_chunks(b, &s->stdout_ring, &s->stderr_ring, after_seq);
    }
  } else if (with_replay) {
    buf_t rep = {0};
    replay_build(&s->replay, &rep);
    buf_add_cstr(b, ",\"replay\":");
    buf_add_json_str_n(b, rep.data ? rep.data : "", rep.len);
    buf_free(&rep);
  }
  buf_add_char(b, '}');
}

static void append_exited_info(buf_t *b, const exited_session_t *ex, bool with_replay, uint64_t after_seq) {
  buf_add_cstr(b, "{\"terminalId\":");
  buf_add_json_str(b, ex->terminal_id);
  buf_add_cstr(b, ",\"instanceId\":");
  buf_add_json_str(b, ex->instance_id);
  buf_add_cstr(b, ",\"mode\":");
  buf_add_cstr(b, ex->mode == MODE_PIPE ? "\"pipe\"" : "\"pty\"");
  append_meta_fields(b, &ex->meta);
  buf_add_cstr(b, ",\"pid\":");
  buf_add_i64(b, (int64_t)ex->pid);
  buf_add_cstr(b, ",\"cols\":");
  buf_add_i64(b, ex->cols);
  buf_add_cstr(b, ",\"rows\":");
  buf_add_i64(b, ex->rows);
  buf_add_cstr(b, ",\"cwd\":");
  buf_add_json_str(b, ex->cwd);
  buf_add_cstr(b, ",\"startedAt\":");
  buf_add_i64(b, ex->started_at);
  buf_add_cstr(b, ",\"alive\":false,\"exitCode\":");
  if (ex->mode == MODE_PIPE && !ex->has_exit_code) buf_add_cstr(b, "null");
  else buf_add_i64(b, ex->exit_code);
  buf_add_cstr(b, ",\"signal\":");
  if (ex->exit_signal) buf_add_json_str(b, ex->exit_signal);
  else buf_add_cstr(b, "null");
  buf_add_cstr(b, ",\"exitedAt\":");
  buf_add_i64(b, ex->exited_at);
  if (ex->mode == MODE_PIPE) {
    pipe_cursor_t cur = compute_pipe_cursor(&ex->stdout_ring, &ex->stderr_ring, ex->last_seq, ex->evicted_max_seq, after_seq);
    buf_add_cstr(b, ",\"lastSeq\":");
    buf_add_u64(b, ex->last_seq);
    buf_add_cstr(b, ",\"oldestBufferedSeq\":");
    buf_add_u64(b, cur.oldest_buffered_seq);
    buf_add_cstr(b, ",\"bufferedBytes\":");
    buf_add_u64(b, (uint64_t)(ex->stdout_ring.bytes_len + ex->stderr_ring.bytes_len));
    if (with_replay) {
      buf_add_cstr(b, ",\"nextSeq\":");
      buf_add_u64(b, cur.next_seq);
      buf_add_cstr(b, ",\"firstAvailableSeq\":");
      buf_add_u64(b, cur.first_available_seq);
      buf_add_cstr(b, ",\"truncated\":");
      buf_add_cstr(b, cur.truncated ? "true" : "false");
      buf_add_cstr(b, ",\"cursor\":");
      append_pipe_cursor_obj(b, &cur);
      buf_add_cstr(b, ",\"replayChunks\":");
      append_pipe_replay_chunks(b, &ex->stdout_ring, &ex->stderr_ring, after_seq);
    }
  } else if (with_replay) {
    buf_add_cstr(b, ",\"replay\":");
    buf_add_json_str_n(b, ex->replay ? ex->replay : "", ex->replay_len);
  }
  buf_add_char(b, '}');
}

static void catch_up_client(client_t *c, live_session_t *s) {
  if (s->mode != MODE_PTY) return; /* NEVER inject \033c into pipe sessions! */
  if (!id_set_del(&c->behind, s->instance_id)) return;
  buf_t rep = {0};
  buf_add(&rep, "\033c", 2);
  replay_build(&s->replay, &rep);

  buf_t frame = {0};
  buf_add_cstr(&frame, "{\"event\":\"data\",\"terminalId\":");
  buf_add_json_str(&frame, s->terminal_id);
  buf_add_cstr(&frame, ",\"instanceId\":");
  buf_add_json_str(&frame, s->instance_id);
  buf_add_cstr(&frame, ",\"data\":");
  buf_add_json_str_n(&frame, rep.data, rep.len);
  buf_add_char(&frame, '}');
  client_send_raw(c, frame.data, frame.len);
  buf_free(&frame);
  buf_free(&rep);
}

static void publish_pty_data(live_session_t *s, const char *data, size_t len) {
  if (len == 0) return;
  g_event_scratch.len = 0;
  bool built = false;
  for (client_t *c = g_clients; c; c = c->next) {
    if (c->dead || !c->authed || !id_set_has(c->watching, s->instance_id)) continue;
    if (id_set_has(c->behind, s->instance_id)) continue;
    if (client_pending_bytes(c) > g_max_backlog) {
      id_set_add(&c->behind, s->instance_id);
      continue;
    }
    if (!built) {
      buf_add_cstr(&g_event_scratch, "{\"event\":\"data\",\"terminalId\":");
      buf_add_json_str(&g_event_scratch, s->terminal_id);
      buf_add_cstr(&g_event_scratch, ",\"instanceId\":");
      buf_add_json_str(&g_event_scratch, s->instance_id);
      buf_add_cstr(&g_event_scratch, ",\"data\":");
      buf_add_json_str_n(&g_event_scratch, data, len);
      buf_add_char(&g_event_scratch, '}');
      built = true;
    }
    client_send_raw(c, g_event_scratch.data, g_event_scratch.len);
  }
  if (g_event_scratch.cap > 262144U) buf_free(&g_event_scratch);
}

static void publish_pipe_chunk(
  live_session_t *s,
  pipe_stream_t stream,
  uint64_t seq,
  int64_t at,
  const char *data,
  size_t len
) {
  if (len == 0) return;
  g_event_scratch.len = 0;
  bool built = false;
  for (client_t *c = g_clients; c; c = c->next) {
    if (c->dead || !c->authed || !id_set_has(c->watching, s->instance_id)) continue;
    size_t pending = client_pending_bytes(c);
    if (pending > g_max_backlog) {
      /* Pipe backpressure: NEVER silently drop frames or send \033c.
       * Disconnect stalled clients (no write progress >= 100ms or over hard cap)
       * so they cleanly reconnect via attach(afterSeq). */
      if (pending + len > g_max_backlog_hard || mono_ms() - c->last_write_mono >= 100) {
        c->dead = true;
        buf_free(&c->out_buf);
        c->out_off = 0;
        continue;
      }
    }
    if (!built) {
      buf_add_cstr(&g_event_scratch, "{\"event\":\"pipe_data\",\"terminalId\":");
      buf_add_json_str(&g_event_scratch, s->terminal_id);
      buf_add_cstr(&g_event_scratch, ",\"sessionId\":");
      buf_add_json_str(&g_event_scratch, s->terminal_id);
      buf_add_cstr(&g_event_scratch, ",\"instanceId\":");
      buf_add_json_str(&g_event_scratch, s->instance_id);
      buf_add_cstr(&g_event_scratch, ",\"seq\":");
      buf_add_u64(&g_event_scratch, seq);
      buf_add_cstr(&g_event_scratch, ",\"stream\":");
      buf_add_cstr(&g_event_scratch, stream == PIPE_STREAM_STDOUT ? "\"stdout\"" : "\"stderr\"");
      buf_add_cstr(&g_event_scratch, ",\"encoding\":\"utf8\",\"data\":");
      buf_add_json_str_n(&g_event_scratch, data, len);
      buf_add_cstr(&g_event_scratch, ",\"at\":");
      buf_add_i64(&g_event_scratch, at);
      buf_add_char(&g_event_scratch, '}');
      built = true;
    }
    client_send_raw(c, g_event_scratch.data, g_event_scratch.len);
  }
  if (g_event_scratch.cap > 262144U) buf_free(&g_event_scratch);
}

/* ---- Process Signaling & Stopping ---- */

static void signal_session(live_session_t *s, int sig) {
  if (s->pid > 1) {
    if (kill(-s->pid, sig) == 0) return;
  }
  if (!s->exited && s->pid > 1) {
    kill(s->pid, sig);
  }
}

static bool is_session_gone(const live_session_t *s) {
  if (!s->exited) return false;
  if (s->pid <= 1) return true;
  if (kill(-s->pid, 0) == 0) return false;
  return errno == ESRCH;
}

static void close_pipe_stdin_now(live_session_t *s) {
  if (s->stdin_fd >= 0) {
    close(s->stdin_fd);
    s->stdin_fd = -1;
  }
  s->stdin_closed = true;
  s->close_stdin_after_flush = false;
  if (s->stdin_buf.data && s->stdin_buf.cap > 0) {
    secure_zero(s->stdin_buf.data, s->stdin_buf.cap);
  }
  s->stdin_buf.len = 0;
  s->stdin_off = 0;
}

static void stop_session_with_grace(live_session_t *s, int64_t grace_ms) {
  if (s->stopping) return;
  s->stopping = true;
  s->kill_grace_ms = grace_ms > 0 ? grace_ms : g_kill_grace_ms;
  s->stop_started_mono = mono_ms();
  s->sigkill_sent = false;
  if (s->mode == MODE_PIPE) {
    close_pipe_stdin_now(s);
    signal_session(s, SIGTERM);
  } else {
    signal_session(s, SIGHUP);
  }
}

static void stop_session(live_session_t *s) {
  stop_session_with_grace(s, g_kill_grace_ms);
}

static void begin_shutdown(void) {
  if (g_shutting_down) return;
  g_shutting_down = true;
  g_shutdown_started_mono = mono_ms();
  g_idle_deadline_mono = 0;
  for (live_session_t *s = g_sessions; s; s = s->next) {
    stop_session(s);
  }
}

/* ---- UTF-8 Splitting, PTY Read, Pipe Read & Reap ---- */

static size_t split_utf8_prefix(const uint8_t *buf, size_t total, uint8_t carry[4], size_t *carry_len, bool flush_all) {
  *carry_len = 0;
  if (flush_all || total == 0) return total;
  size_t back = total < 3 ? total : 3;
  for (size_t k = 1; k <= back; k++) {
    uint8_t lead = buf[total - k];
    size_t expected = 0;
    if ((lead & 0xE0) == 0xC0) expected = 2;
    else if ((lead & 0xF0) == 0xE0) expected = 3;
    else if ((lead & 0xF8) == 0xF0) expected = 4;
    else if ((lead & 0xC0) == 0x80) continue;
    else break;
    if (k < expected) {
      size_t emit_len = total - k;
      memcpy(carry, buf + emit_len, k);
      *carry_len = k;
      return emit_len;
    }
    break;
  }
  return total;
}

static void ingest_pty_bytes(live_session_t *s, const uint8_t *raw, size_t n, bool flush_all) {
  if (n == 0 && (!flush_all || s->utf8_carry_len == 0)) return;
  size_t total = s->utf8_carry_len + n;
  uint8_t stack_buf[8200];
  uint8_t *combined = total <= sizeof stack_buf ? stack_buf : xmalloc(total);
  if (s->utf8_carry_len > 0) memcpy(combined, s->utf8_carry, s->utf8_carry_len);
  if (n > 0) memcpy(combined + s->utf8_carry_len, raw, n);
  size_t emit_len = split_utf8_prefix(combined, total, s->utf8_carry, &s->utf8_carry_len, flush_all);
  if (emit_len > 0) {
    replay_push(&s->replay, (const char *)combined, emit_len);
    publish_pty_data(s, (const char *)combined, emit_len);
  }
  if (combined != stack_buf) free(combined);
}

static void emit_pipe_segment(live_session_t *s, pipe_stream_t stream, const char *data, size_t len, bool ends_newline) {
  if (len == 0) return;
  uint64_t seq = ++s->last_seq;
  int64_t at = now_ms();
  pipe_ring_t *ring = (stream == PIPE_STREAM_STDOUT) ? &s->stdout_ring : &s->stderr_ring;
  uint64_t evicted = pipe_ring_push(ring, seq, at, data, len, ends_newline);
  if (evicted > s->evicted_max_seq) s->evicted_max_seq = evicted;
  enforce_global_pipe_ring_budget();
  publish_pipe_chunk(s, stream, seq, at, data, len);
}

static void ingest_pipe_bytes(live_session_t *s, pipe_stream_t stream, const uint8_t *raw, size_t n, bool flush_all) {
  uint8_t *carry = (stream == PIPE_STREAM_STDOUT) ? s->stdout_utf8_carry : s->stderr_utf8_carry;
  size_t *carry_len = (stream == PIPE_STREAM_STDOUT) ? &s->stdout_utf8_carry_len : &s->stderr_utf8_carry_len;
  if (n == 0 && (!flush_all || *carry_len == 0)) return;

  size_t total = *carry_len + n;
  uint8_t stack_buf[8200];
  uint8_t *combined = total <= sizeof stack_buf ? stack_buf : xmalloc(total);
  if (*carry_len > 0) memcpy(combined, carry, *carry_len);
  if (n > 0) memcpy(combined + *carry_len, raw, n);
  size_t emit_len = split_utf8_prefix(combined, total, carry, carry_len, flush_all);

  if (emit_len > 0) {
    if (stream == PIPE_STREAM_STDERR) {
      bool ends_nl = (combined[emit_len - 1] == '\n');
      emit_pipe_segment(s, PIPE_STREAM_STDERR, (const char *)combined, emit_len, ends_nl);
    } else {
      /* Line-aligned chunk emission so stdout ring eviction never splits mid-line. */
      const char *p = (const char *)combined;
      size_t rem = emit_len;
      if (s->stdout_mid_line && rem > 0) {
        const char *nl = memchr(p, '\n', rem);
        if (nl) {
          size_t seg = (size_t)(nl - p) + 1;
          emit_pipe_segment(s, PIPE_STREAM_STDOUT, p, seg, true);
          s->stdout_mid_line = false;
          p += seg;
          rem -= seg;
        } else {
          emit_pipe_segment(s, PIPE_STREAM_STDOUT, p, rem, false);
          rem = 0;
        }
      }
      if (rem > 0) {
        const char *last_nl = NULL;
        for (size_t k = rem; k > 0; k--) {
          if (p[k - 1] == '\n') { last_nl = p + k - 1; break; }
        }
        if (last_nl) {
          size_t full_len = (size_t)(last_nl - p) + 1;
          emit_pipe_segment(s, PIPE_STREAM_STDOUT, p, full_len, true);
          p += full_len;
          rem -= full_len;
        }
        if (rem > 0) {
          emit_pipe_segment(s, PIPE_STREAM_STDOUT, p, rem, false);
          s->stdout_mid_line = true;
        }
      }
    }
  }
  if (combined != stack_buf) free(combined);
}

static void drain_pty_fd(live_session_t *s, size_t budget) {
  if (s->master_fd < 0) return;
  uint8_t chunk[8192];
  size_t total = 0;
  while (total < budget) {
    size_t want = sizeof chunk;
    if (budget - total < want) want = budget - total;
    ssize_t r = read(s->master_fd, chunk, want);
    if (r > 0) {
      ingest_pty_bytes(s, chunk, (size_t)r, false);
      total += (size_t)r;
    } else if (r == 0) {
      close(s->master_fd);
      s->master_fd = -1;
      break;
    } else if (errno == EINTR) {
      continue;
    } else if (errno == EAGAIN || errno == EWOULDBLOCK) {
      break;
    } else {
      close(s->master_fd);
      s->master_fd = -1;
      break;
    }
  }
}

static void drain_pipe_fd(live_session_t *s, pipe_stream_t stream, size_t budget) {
  int *fdp = (stream == PIPE_STREAM_STDOUT) ? &s->stdout_fd : &s->stderr_fd;
  if (*fdp < 0) return;
  uint8_t chunk[8192];
  size_t total = 0;
  while (total < budget) {
    size_t want = sizeof chunk;
    if (budget - total < want) want = budget - total;
    ssize_t r = read(*fdp, chunk, want);
    if (r > 0) {
      ingest_pipe_bytes(s, stream, chunk, (size_t)r, false);
      total += (size_t)r;
    } else if (r == 0) {
      ingest_pipe_bytes(s, stream, NULL, 0, true);
      close(*fdp);
      *fdp = -1;
      break;
    } else if (errno == EINTR) {
      continue;
    } else if (errno == EAGAIN || errno == EWOULDBLOCK) {
      break;
    } else {
      ingest_pipe_bytes(s, stream, NULL, 0, true);
      close(*fdp);
      *fdp = -1;
      break;
    }
  }
}

static void flush_pty_writes(live_session_t *s) {
  while (s->master_fd >= 0 && s->pty_out_off < s->pty_out.len) {
    ssize_t w = write(s->master_fd, s->pty_out.data + s->pty_out_off, s->pty_out.len - s->pty_out_off);
    if (w > 0) {
      s->pty_out_off += (size_t)w;
    } else if (w < 0 && errno == EINTR) {
      continue;
    } else if (w < 0 && (errno == EAGAIN || errno == EWOULDBLOCK)) {
      break;
    } else {
      s->pty_out.len = 0;
      s->pty_out_off = 0;
      break;
    }
  }
  if (s->pty_out_off == s->pty_out.len) {
    s->pty_out.len = 0;
    s->pty_out_off = 0;
  } else if (s->pty_out_off > 65536 && s->pty_out_off > s->pty_out.len / 2) {
    size_t rem = s->pty_out.len - s->pty_out_off;
    memmove(s->pty_out.data, s->pty_out.data + s->pty_out_off, rem);
    s->pty_out.len = rem;
    s->pty_out_off = 0;
  }
}

static void flush_pipe_stdin(live_session_t *s) {
  while (s->stdin_fd >= 0 && s->stdin_off < s->stdin_buf.len) {
    ssize_t w = write(s->stdin_fd, s->stdin_buf.data + s->stdin_off, s->stdin_buf.len - s->stdin_off);
    if (w > 0) {
      s->stdin_off += (size_t)w;
    } else if (w < 0 && errno == EINTR) {
      continue;
    } else if (w < 0 && (errno == EAGAIN || errno == EWOULDBLOCK)) {
      break;
    } else {
      /* EPIPE or write error: close stdin cleanly without killing stdout draining. */
      close_pipe_stdin_now(s);
      return;
    }
  }
  if (s->stdin_off == s->stdin_buf.len) {
    if (s->stdin_buf.data && s->stdin_buf.len > 0) {
      secure_zero(s->stdin_buf.data, s->stdin_buf.len);
    }
    s->stdin_buf.len = 0;
    s->stdin_off = 0;
    if (s->stdin_buf.cap > 262144U) buf_free_secure(&s->stdin_buf);
    if (s->close_stdin_after_flush) {
      close_pipe_stdin_now(s);
    }
  } else if (s->stdin_off > 65536 && s->stdin_off > s->stdin_buf.len / 2) {
    size_t rem = s->stdin_buf.len - s->stdin_off;
    memmove(s->stdin_buf.data, s->stdin_buf.data + s->stdin_off, rem);
    secure_zero(s->stdin_buf.data + rem, s->stdin_buf.len - rem);
    s->stdin_buf.len = rem;
    s->stdin_off = 0;
  }
}

static void handle_session_exited(live_session_t *s, bool has_exit_code, int exit_code, const char *exit_signal) {
  if (s->exited) return;

  if (s->mode == MODE_PTY) {
    drain_pty_fd(s, MAX_PIPE_DRAIN_ON_EXIT);
    ingest_pty_bytes(s, NULL, 0, true);
    if (s->master_fd >= 0) {
      close(s->master_fd);
      s->master_fd = -1;
    }
  } else {
    /* Drain BOTH stdout and stderr up to 1 MB to EOF before emitting exit! */
    drain_pipe_fd(s, PIPE_STREAM_STDOUT, MAX_PIPE_DRAIN_ON_EXIT);
    drain_pipe_fd(s, PIPE_STREAM_STDERR, MAX_PIPE_DRAIN_ON_EXIT);
    ingest_pipe_bytes(s, PIPE_STREAM_STDOUT, NULL, 0, true);
    ingest_pipe_bytes(s, PIPE_STREAM_STDERR, NULL, 0, true);
    close_pipe_stdin_now(s);
    if (s->stdout_fd >= 0) { close(s->stdout_fd); s->stdout_fd = -1; }
    if (s->stderr_fd >= 0) { close(s->stderr_fd); s->stderr_fd = -1; }
  }

  s->exited = true;
  s->has_exit_code = has_exit_code;
  s->exit_code = exit_code;
  s->exit_signal = exit_signal;
  s->exited_at = now_ms();

  if (!s->stopping) {
    record_exited(s);
  }

  buf_t exit_frame = {0};
  if (s->mode == MODE_PTY) {
    buf_add_cstr(&exit_frame, "{\"event\":\"exit\",\"terminalId\":");
    buf_add_json_str(&exit_frame, s->terminal_id);
    buf_add_cstr(&exit_frame, ",\"instanceId\":");
    buf_add_json_str(&exit_frame, s->instance_id);
    buf_add_cstr(&exit_frame, ",\"exitCode\":");
    buf_add_i64(&exit_frame, exit_code);
    buf_add_cstr(&exit_frame, ",\"exitedAt\":");
    buf_add_i64(&exit_frame, s->exited_at);
    buf_add_char(&exit_frame, '}');
  } else {
    buf_add_cstr(&exit_frame, "{\"event\":\"pipe_exit\",\"terminalId\":");
    buf_add_json_str(&exit_frame, s->terminal_id);
    buf_add_cstr(&exit_frame, ",\"sessionId\":");
    buf_add_json_str(&exit_frame, s->terminal_id);
    buf_add_cstr(&exit_frame, ",\"instanceId\":");
    buf_add_json_str(&exit_frame, s->instance_id);
    buf_add_cstr(&exit_frame, ",\"exitCode\":");
    if (has_exit_code) buf_add_i64(&exit_frame, exit_code);
    else buf_add_cstr(&exit_frame, "null");
    buf_add_cstr(&exit_frame, ",\"signal\":");
    if (exit_signal) buf_add_json_str(&exit_frame, exit_signal);
    else buf_add_cstr(&exit_frame, "null");
    buf_add_cstr(&exit_frame, ",\"exitedAt\":");
    buf_add_i64(&exit_frame, s->exited_at);
    buf_add_cstr(&exit_frame, ",\"lastSeq\":");
    buf_add_u64(&exit_frame, s->last_seq);
    buf_add_char(&exit_frame, '}');
  }

  for (client_t *c = g_clients; c; c = c->next) {
    if (c->dead || !c->authed) continue;
    if (!id_set_del(&c->watching, s->instance_id)) continue;
    if (s->mode == MODE_PTY) catch_up_client(c, s);
    client_send_raw(c, exit_frame.data, exit_frame.len);
  }
  buf_free(&exit_frame);

  if (!s->stopping) {
    live_session_t **pp = &g_sessions;
    while (*pp) {
      if (*pp == s) {
        *pp = s->next;
        live_session_free(s);
        break;
      }
      pp = &(*pp)->next;
    }
    reset_idle_timer();
  }
}

static void reap_children(void) {
  int status = 0;
  pid_t pid;
  while ((pid = waitpid(-1, &status, WNOHANG)) > 0) {
    bool has_code = false;
    int code = 1;
    const char *sig_name = NULL;
    if (WIFEXITED(status)) {
      has_code = true;
      code = WEXITSTATUS(status);
    } else if (WIFSIGNALED(status)) {
      int sig = WTERMSIG(status);
      code = 128 + sig;
      sig_name = signal_to_name(sig);
    }
    for (live_session_t *s = g_sessions; s; s = s->next) {
      if (s->pid == pid && !s->exited) {
        handle_session_exited(s, has_code, code, sig_name);
        break;
      }
    }
  }
}

static void tick_stopping_sessions(void) {
  int64_t now = mono_ms();
  live_session_t **pp = &g_sessions;
  while (*pp) {
    live_session_t *s = *pp;
    if (!s->stopping) {
      pp = &s->next;
      continue;
    }
    if (is_session_gone(s)) {
      *pp = s->next;
      live_session_free(s);
      reset_idle_timer();
      continue;
    }
    if (!s->sigkill_sent && now - s->stop_started_mono >= s->kill_grace_ms) {
      s->sigkill_sent = true;
      s->sigkill_sent_mono = now;
      signal_session(s, SIGKILL);
    } else if (s->sigkill_sent && now - s->sigkill_sent_mono >= KILL_REPORT_MS) {
      if (!s->exited) {
        handle_session_exited(s, false, 137, "SIGKILL");
      }
      *pp = s->next;
      live_session_free(s);
      reset_idle_timer();
      continue;
    }
    pp = &s->next;
  }
}

/* ---- Env & Argv Builders (with NUL check, loader env scrub, & secure wipe) ---- */

static void free_strv_secure(char **vec, size_t count) {
  if (!vec) return;
  for (size_t i = 0; i < count; i++) {
    if (vec[i]) {
      secure_zero(vec[i], strlen(vec[i]));
      free(vec[i]);
    }
  }
  free(vec);
}

static bool build_argv(
  const char *file,
  const jval_t *args_val,
  char ***out_argv,
  size_t *out_argc,
  char *err_buf,
  size_t err_len
) {
  size_t arg_count = (args_val && args_val->type == J_ARR) ? args_val->item_count : 0;
  char **argv = xcalloc(arg_count + 2, sizeof(char *));
  argv[0] = xstrdup(file);
  size_t argc = 1;
  for (size_t i = 0; i < arg_count; i++) {
    jval_t *it = args_val->items[i];
    if (!it || it->type != J_STR) continue;
    if (it->has_nul) {
      free_strv_secure(argv, argc);
      snprintf(err_buf, err_len, "Invalid NUL byte in args");
      return false;
    }
    argv[argc++] = xstrdup(it->sval);
  }
  argv[argc] = NULL;
  *out_argv = argv;
  *out_argc = argc;
  return true;
}

static bool build_envp(
  const jval_t *env_val,
  const char *cwd,
  bool include_default_term,
  char ***out_envp,
  size_t *out_envc,
  char *err_buf,
  size_t err_len
) {
  size_t env_pairs = (env_val && env_val->type == J_OBJ) ? env_val->pair_count : 0;
  char **envp = xcalloc(env_pairs + 3, sizeof(char *));
  size_t envc = 0;
  bool has_term = false;
  bool has_pwd = false;
  for (size_t i = 0; i < env_pairs; i++) {
    const char *k = env_val->pairs[i].key;
    jval_t *v = env_val->pairs[i].val;
    if (!k || !v || v->type != J_STR) continue;
    if (v->has_nul || strchr(k, '=') != NULL) {
      free_strv_secure(envp, envc);
      snprintf(err_buf, err_len, "Invalid character in env");
      return false;
    }
    if (is_blocked_env_key(k)) continue;
    if (strcmp(k, "TERM") == 0) has_term = true;
    if (strcmp(k, "PWD") == 0) has_pwd = true;
    size_t kl = strlen(k);
    size_t vl = v->slen;
    char *kv = xmalloc(kl + 1 + vl + 1);
    memcpy(kv, k, kl);
    kv[kl] = '=';
    memcpy(kv + kl + 1, v->sval, vl);
    kv[kl + 1 + vl] = '\0';
    envp[envc++] = kv;
  }
  if (include_default_term && !has_term) envp[envc++] = xstrdup("TERM=xterm-256color");
  if (!has_pwd && cwd && *cwd) {
    size_t cl = strlen(cwd);
    char *kv = xmalloc(4 + cl + 1);
    memcpy(kv, "PWD=", 4);
    memcpy(kv + 4, cwd, cl + 1);
    envp[envc++] = kv;
  }
  envp[envc] = NULL;
  *out_envp = envp;
  *out_envc = envc;
  return true;
}

static void reset_child_signals(void) {
  signal(SIGPIPE, SIG_DFL);
  signal(SIGCHLD, SIG_DFL);
  signal(SIGTERM, SIG_DFL);
  signal(SIGINT, SIG_DFL);
  signal(SIGHUP, SIG_DFL);
  signal(SIGTSTP, SIG_DFL);
  signal(SIGTTIN, SIG_DFL);
  signal(SIGTTOU, SIG_DFL);
}

/* ---- PTY Spawn ---- */

static live_session_t *spawn_pty_session(
  const char *terminal_id,
  const char *file,
  const jval_t *args_val,
  const char *cwd,
  const jval_t *env_val,
  int cols,
  int rows,
  session_meta_t meta,
  char *err_buf,
  size_t err_len
) {
  if (cols < 20) cols = 20;
  if (cols > 500) cols = 500;
  if (rows < 5) rows = 5;
  if (rows > 200) rows = 200;

  char **argv = NULL;
  size_t argc = 0;
  if (!build_argv(file, args_val, &argv, &argc, err_buf, err_len)) {
    meta_free(&meta);
    return NULL;
  }
  char **envp = NULL;
  size_t envc = 0;
  if (!build_envp(env_val, cwd, true, &envp, &envc, err_buf, err_len)) {
    free_strv_secure(argv, argc);
    meta_free(&meta);
    return NULL;
  }

  int err_pipe[2];
  if (pipe(err_pipe) != 0) {
    snprintf(err_buf, err_len, "pipe failed: %s", strerror(errno));
    free_strv_secure(argv, argc);
    free_strv_secure(envp, envc);
    meta_free(&meta);
    return NULL;
  }
  set_fd_flags(err_pipe[0], false);
  set_fd_flags(err_pipe[1], false);

  struct winsize ws;
  memset(&ws, 0, sizeof ws);
  ws.ws_col = (unsigned short)cols;
  ws.ws_row = (unsigned short)rows;

  int master_fd = -1;
  pid_t pid = forkpty(&master_fd, NULL, NULL, &ws);
  if (pid < 0) {
    int e = errno;
    close(err_pipe[0]);
    close(err_pipe[1]);
    snprintf(err_buf, err_len, "forkpty failed: %s", strerror(e));
    free_strv_secure(argv, argc);
    free_strv_secure(envp, envc);
    meta_free(&meta);
    return NULL;
  }

  if (pid == 0) {
    close(err_pipe[0]);
    reset_child_signals();
    if (cwd && *cwd && chdir(cwd) != 0) {
      int e = errno;
      ssize_t w = write(err_pipe[1], &e, sizeof e);
      (void)w;
      _exit(127);
    }
    environ = envp;
    execvp(file, argv);
    int e = errno;
    ssize_t w = write(err_pipe[1], &e, sizeof e);
    (void)w;
    _exit(127);
  }

  /* Parent: immediately scrub & free argv/envp secrets. */
  close(err_pipe[1]);
  free_strv_secure(argv, argc);
  free_strv_secure(envp, envc);

  int child_errno = 0;
  ssize_t r;
  do {
    r = read(err_pipe[0], &child_errno, sizeof child_errno);
  } while (r < 0 && errno == EINTR);
  close(err_pipe[0]);

  if (r == (ssize_t)sizeof(child_errno)) {
    int status = 0;
    waitpid(pid, &status, 0);
    close(master_fd);
    snprintf(err_buf, err_len, "spawn %s failed: %s", file, strerror(child_errno));
    meta_free(&meta);
    return NULL;
  }

  set_fd_flags(master_fd, true);
  live_session_t *s = xcalloc(1, sizeof *s);
  s->terminal_id = xstrdup(terminal_id);
  make_uuid_v4(s->instance_id);
  s->mode = MODE_PTY;
  s->meta = meta;
  s->pid = pid;
  s->master_fd = master_fd;
  s->stdin_fd = -1;
  s->stdout_fd = -1;
  s->stderr_fd = -1;
  s->cols = cols;
  s->rows = rows;
  s->cwd = xstrdup(cwd ? cwd : "/");
  s->started_at = now_ms();
  s->kill_grace_ms = g_kill_grace_ms;
  return s;
}

/* ---- Pipe Spawn (pipe() + fork() + mandatory setsid() + FD_CLOEXEC safety) ---- */

static size_t clamp_pipe_ring_cap(int64_t requested, size_t fallback) {
  if (requested <= 0) return fallback;
  if ((uint64_t)requested < MIN_PIPE_RING_BYTES) return MIN_PIPE_RING_BYTES;
  if ((uint64_t)requested > MAX_PIPE_RING_BYTES) return MAX_PIPE_RING_BYTES;
  return (size_t)requested;
}

static live_session_t *spawn_pipe_session(
  const char *terminal_id,
  const char *file,
  const jval_t *args_val,
  const char *cwd,
  const jval_t *env_val,
  int64_t req_stdout_ring,
  int64_t req_stderr_ring,
  session_meta_t meta,
  client_t *controller,
  char *err_buf,
  size_t err_len
) {
  char **argv = NULL;
  size_t argc = 0;
  if (!build_argv(file, args_val, &argv, &argc, err_buf, err_len)) {
    meta_free(&meta);
    return NULL;
  }
  char **envp = NULL;
  size_t envc = 0;
  if (!build_envp(env_val, cwd, false, &envp, &envc, err_buf, err_len)) {
    free_strv_secure(argv, argc);
    meta_free(&meta);
    return NULL;
  }

  int stdin_pipe[2] = {-1, -1};
  int stdout_pipe[2] = {-1, -1};
  int stderr_pipe[2] = {-1, -1};
  int err_pipe[2] = {-1, -1};

  if (pipe(stdin_pipe) != 0 || pipe(stdout_pipe) != 0 || pipe(stderr_pipe) != 0 || pipe(err_pipe) != 0) {
    int e = errno;
    if (stdin_pipe[0] >= 0) close(stdin_pipe[0]);
    if (stdin_pipe[1] >= 0) close(stdin_pipe[1]);
    if (stdout_pipe[0] >= 0) close(stdout_pipe[0]);
    if (stdout_pipe[1] >= 0) close(stdout_pipe[1]);
    if (stderr_pipe[0] >= 0) close(stderr_pipe[0]);
    if (stderr_pipe[1] >= 0) close(stderr_pipe[1]);
    if (err_pipe[0] >= 0) close(err_pipe[0]);
    if (err_pipe[1] >= 0) close(err_pipe[1]);
    snprintf(err_buf, err_len, "pipe failed: %s", strerror(e));
    free_strv_secure(argv, argc);
    free_strv_secure(envp, envc);
    meta_free(&meta);
    return NULL;
  }

  /* Set FD_CLOEXEC immediately on all 8 pipe fds (macOS lacks pipe2). */
  set_fd_flags(stdin_pipe[0], false);
  set_fd_flags(stdin_pipe[1], false);
  set_fd_flags(stdout_pipe[0], false);
  set_fd_flags(stdout_pipe[1], false);
  set_fd_flags(stderr_pipe[0], false);
  set_fd_flags(stderr_pipe[1], false);
  set_fd_flags(err_pipe[0], false);
  set_fd_flags(err_pipe[1], false);

  pid_t pid = fork();
  if (pid < 0) {
    int e = errno;
    close(stdin_pipe[0]); close(stdin_pipe[1]);
    close(stdout_pipe[0]); close(stdout_pipe[1]);
    close(stderr_pipe[0]); close(stderr_pipe[1]);
    close(err_pipe[0]); close(err_pipe[1]);
    snprintf(err_buf, err_len, "fork failed: %s", strerror(e));
    free_strv_secure(argv, argc);
    free_strv_secure(envp, envc);
    meta_free(&meta);
    return NULL;
  }

  if (pid == 0) {
    /* Mandatory setsid() so kill(-pid, ...) terminates the entire process group & grandchildren! */
    (void)setsid();

    /* Close parent ends. */
    close(stdin_pipe[1]);
    close(stdout_pipe[0]);
    close(stderr_pipe[0]);
    close(err_pipe[0]);

    /* Move err_pipe[1] and child stdio fds out of 0..2 before dup2 so no collision is possible. */
    if (err_pipe[1] < 3) {
      int nfd = fcntl(err_pipe[1], F_DUPFD_CLOEXEC, 3);
      if (nfd < 0) _exit(127);
      close(err_pipe[1]);
      err_pipe[1] = nfd;
    }
    int child_fds[3] = { stdin_pipe[0], stdout_pipe[1], stderr_pipe[1] };
    for (int i = 0; i < 3; i++) {
      if (child_fds[i] < 3) {
        int nfd = fcntl(child_fds[i], F_DUPFD_CLOEXEC, 3);
        if (nfd < 0) _exit(127);
        close(child_fds[i]);
        child_fds[i] = nfd;
      }
    }

    /* Wire 0, 1, 2; dup2 clears FD_CLOEXEC since child_fds[i] >= 3 != i. */
    if (dup2(child_fds[0], STDIN_FILENO) < 0 ||
        dup2(child_fds[1], STDOUT_FILENO) < 0 ||
        dup2(child_fds[2], STDERR_FILENO) < 0) {
      int e = errno;
      ssize_t w = write(err_pipe[1], &e, sizeof e);
      (void)w;
      _exit(127);
    }
    close(child_fds[0]);
    close(child_fds[1]);
    close(child_fds[2]);

    /* Explicitly verify FD_CLOEXEC is clear on 0, 1, 2. */
    for (int fd = 0; fd < 3; fd++) {
      int fl = fcntl(fd, F_GETFD);
      if (fl >= 0 && (fl & FD_CLOEXEC)) fcntl(fd, F_SETFD, fl & ~FD_CLOEXEC);
    }

    reset_child_signals();
    if (cwd && *cwd && chdir(cwd) != 0) {
      int e = errno;
      ssize_t w = write(err_pipe[1], &e, sizeof e);
      (void)w;
      _exit(127);
    }
    environ = envp;
    execvp(file, argv);
    int e = errno;
    ssize_t w = write(err_pipe[1], &e, sizeof e);
    (void)w;
    _exit(127);
  }

  /* Parent: close child ends & scrub secrets immediately. */
  close(stdin_pipe[0]);
  close(stdout_pipe[1]);
  close(stderr_pipe[1]);
  close(err_pipe[1]);
  free_strv_secure(argv, argc);
  free_strv_secure(envp, envc);

  int child_errno = 0;
  ssize_t r;
  do {
    r = read(err_pipe[0], &child_errno, sizeof child_errno);
  } while (r < 0 && errno == EINTR);
  close(err_pipe[0]);

  if (r == (ssize_t)sizeof(child_errno)) {
    int status = 0;
    waitpid(pid, &status, 0);
    close(stdin_pipe[1]);
    close(stdout_pipe[0]);
    close(stderr_pipe[0]);
    snprintf(err_buf, err_len, "spawn %s failed: %s", file, strerror(child_errno));
    meta_free(&meta);
    return NULL;
  }

  set_fd_flags(stdin_pipe[1], true);
  set_fd_flags(stdout_pipe[0], true);
  set_fd_flags(stderr_pipe[0], true);

  size_t stdout_cap = clamp_pipe_ring_cap(req_stdout_ring, DEFAULT_PIPE_STDOUT_RING_BYTES);
  size_t stderr_cap = clamp_pipe_ring_cap(req_stderr_ring, DEFAULT_PIPE_STDERR_RING_BYTES);

  live_session_t *s = xcalloc(1, sizeof *s);
  s->terminal_id = xstrdup(terminal_id);
  make_uuid_v4(s->instance_id);
  s->mode = MODE_PIPE;
  s->meta = meta;
  s->pid = pid;
  s->master_fd = -1;
  s->stdin_fd = stdin_pipe[1];
  s->stdout_fd = stdout_pipe[0];
  s->stderr_fd = stderr_pipe[0];
  s->cwd = xstrdup(cwd ? cwd : "/");
  s->started_at = now_ms();
  s->kill_grace_ms = g_kill_grace_ms;
  s->controller = controller;
  s->controller_epoch = 1;
  s->custom_ring_cap = (req_stdout_ring > 0);
  pipe_ring_init(&s->stdout_ring, stdout_cap, true);
  pipe_ring_init(&s->stderr_ring, stderr_cap, false);
  return s;
}

/* ---- RPC Request Handler ---- */

static const char *req_session_id(const jval_t *req, size_t *out_len, bool *had_nul) {
  bool nul1 = false;
  const char *tid = j_str_safe(req, "terminalId", out_len, &nul1);
  if (nul1) {
    if (had_nul) *had_nul = true;
    return NULL;
  }
  if (tid) return tid;
  return j_str_safe(req, "sessionId", out_len, had_nul);
}

static bool check_pipe_controller(client_t *c, const live_session_t *s, const jval_t *req) {
  if (s->mode != MODE_PIPE) return true;
  if (s->controller != c) return false;
  uint64_t req_epoch = 0;
  jval_t *ep_val = j_get(req, "controllerEpoch");
  if (ep_val != NULL) {
    if (!j_u64(req, "controllerEpoch", &req_epoch)) return false;
    if (req_epoch != s->controller_epoch) return false;
  }
  return true;
}

static void handle_request(client_t *c, const jval_t *req) {
  int64_t req_id = 0;
  bool op_nul = false;
  const char *op = j_str_safe(req, "op", NULL, &op_nul);
  if (!j_i64(req, "id", &req_id) || !op || op_nul) return;

  if (strcmp(op, "auth") == 0) {
    size_t tok_len = 0;
    bool tok_nul = false;
    const char *tok = j_str_raw(req, "token", &tok_len, &tok_nul);
    if (tok && !tok_nul && timing_safe_eq_n(tok, tok_len, g_token, strlen(g_token))) {
      c->authed = true;
      reset_idle_timer();
      char res[256];
      snprintf(res, sizeof res,
               "{\"protocolVersion\":%d,\"minSupportedProtocolVersion\":2,\"pid\":%lld,\"startedAt\":%lld,\"capabilities\":%s}",
               PROTOCOL_VERSION, (long long)getpid(), (long long)g_daemon_started_at, CAPABILITIES_JSON);
      send_ok_raw(c, req_id, res);
    } else {
      c->close_after_write = true;
      send_fail_code(c, req_id, "Invalid daemon auth token", "unauthorized");
    }
    return;
  }

  if (!c->authed) {
    c->close_after_write = true;
    send_fail_code(c, req_id, "Authentication required", "unauthorized");
    return;
  }

  if (strcmp(op, "ping") == 0) {
    int64_t live_count = 0;
    for (live_session_t *s = g_sessions; s; s = s->next) {
      if (!s->stopping) live_count++;
    }
    char res[256];
    snprintf(res, sizeof res,
             "{\"pid\":%lld,\"liveSessions\":%lld,\"protocolVersion\":%d,\"capabilities\":%s}",
             (long long)getpid(), (long long)live_count, PROTOCOL_VERSION, CAPABILITIES_JSON);
    send_ok_raw(c, req_id, res);
    return;
  }

  if (strcmp(op, "pipe_hello") == 0) {
    char res[256];
    snprintf(res, sizeof res,
             "{\"protocolVersion\":%d,\"minSupportedProtocolVersion\":%d,\"capabilities\":%s,\"pid\":%lld,\"startedAt\":%lld}",
             PROTOCOL_VERSION, PROTOCOL_VERSION, CAPABILITIES_JSON, (long long)getpid(), (long long)g_daemon_started_at);
    send_ok_raw(c, req_id, res);
    return;
  }

  if (strcmp(op, "list") == 0) {
    buf_t res = {0};
    buf_add_cstr(&res, "{\"sessions\":[");
    bool first = true;
    for (live_session_t *s = g_sessions; s; s = s->next) {
      if (!s->stopping) {
        if (!first) buf_add_char(&res, ',');
        first = false;
        append_live_info(&res, s, false, 0);
      }
    }
    for (live_session_t *s = g_sessions; s; s = s->next) {
      if (s->stopping) {
        if (!first) buf_add_char(&res, ',');
        first = false;
        append_live_info(&res, s, false, 0);
      }
    }
    for (exited_session_t *ex = g_exited; ex; ex = ex->next) {
      if (find_live_by_terminal(ex->terminal_id)) continue;
      if (!first) buf_add_char(&res, ',');
      first = false;
      append_exited_info(&res, ex, false, 0);
    }
    buf_add_cstr(&res, "]}");
    send_ok_raw(c, req_id, res.data);
    buf_free(&res);
    return;
  }

  if (strcmp(op, "pipe_list") == 0) {
    bool include_exited = j_bool(req, "includeExited", true);
    buf_t res = {0};
    buf_add_cstr(&res, "{\"sessions\":[");
    bool first = true;
    for (live_session_t *s = g_sessions; s; s = s->next) {
      if (s->mode != MODE_PIPE) continue;
      if (!first) buf_add_char(&res, ',');
      first = false;
      append_pipe_session_info(&res, s);
    }
    buf_add_cstr(&res, "],\"exited\":[");
    first = true;
    if (include_exited) {
      for (exited_session_t *ex = g_exited; ex; ex = ex->next) {
        if (ex->mode != MODE_PIPE) continue;
        if (find_live_by_terminal(ex->terminal_id)) continue;
        if (!first) buf_add_char(&res, ',');
        first = false;
        append_pipe_exited_record(&res, ex);
      }
    }
    buf_add_cstr(&res, "]}");
    send_ok_raw(c, req_id, res.data);
    buf_free(&res);
    return;
  }

  if (strcmp(op, "spawn") == 0 || strcmp(op, "pipe_spawn") == 0) {
    bool is_pipe_op = (strcmp(op, "pipe_spawn") == 0);
    size_t tid_len = 0;
    bool tid_nul = false;
    const char *tid = req_session_id(req, &tid_len, &tid_nul);
    if (tid_nul) {
      send_fail_code(c, req_id, "Invalid NUL byte in terminalId", "invalid_request");
      return;
    }
    if (!tid || tid_len == 0) {
      send_fail_code(c, req_id, "terminalId is required", "invalid_request");
      return;
    }
    if (g_shutting_down) {
      send_fail(c, req_id, "The worker daemon is shutting down");
      return;
    }

    bool mode_nul = false;
    const char *mode_str = j_str_safe(req, "mode", NULL, &mode_nul);
    if (mode_nul) {
      send_fail_code(c, req_id, "Invalid NUL byte in mode", "invalid_request");
      return;
    }
    session_mode_t mode = MODE_PTY;
    if (is_pipe_op || (mode_str && strcmp(mode_str, "pipe") == 0)) {
      mode = MODE_PIPE;
    } else if (mode_str && strcmp(mode_str, "pty") != 0) {
      send_fail_code(c, req_id, "Unsupported session mode", "invalid_request");
      return;
    }

    bool replace = j_bool(req, "replace", false);
    live_session_t *live = find_live_by_terminal(tid);
    if (live && !replace) {
      id_set_add(&c->watching, live->instance_id);
      if (live->mode == MODE_PIPE) {
        bool take_ctrl = false;
        bool has_tc = j_has_bool(req, "takeControl", &take_ctrl);
        if ((has_tc && take_ctrl) || (!has_tc && live->controller == NULL)) {
          if (live->controller != c || has_tc) {
            live->controller = c;
            live->controller_epoch++;
          }
        }
        pipe_cursor_t cur = compute_pipe_cursor(&live->stdout_ring, &live->stderr_ring, live->last_seq, live->evicted_max_seq, 0);
        buf_t res = {0};
        if (is_pipe_op) {
          buf_add_cstr(&res, "{\"session\":");
          append_pipe_session_info(&res, live);
          buf_add_cstr(&res, ",\"existing\":true,\"controllerEpoch\":");
          buf_add_u64(&res, live->controller_epoch);
          buf_add_cstr(&res, ",\"replay\":");
          append_pipe_replay_chunks(&res, &live->stdout_ring, &live->stderr_ring, 0);
          buf_add_cstr(&res, ",\"cursor\":");
          append_pipe_cursor_obj(&res, &cur);
          buf_add_char(&res, '}');
        } else {
          buf_add_cstr(&res, "{\"terminalId\":");
          buf_add_json_str(&res, live->terminal_id);
          buf_add_cstr(&res, ",\"instanceId\":");
          buf_add_json_str(&res, live->instance_id);
          buf_add_cstr(&res, ",\"mode\":\"pipe\"");
          append_meta_fields(&res, &live->meta);
          buf_add_cstr(&res, ",\"pid\":");
          buf_add_i64(&res, (int64_t)live->pid);
          buf_add_cstr(&res, ",\"cols\":0,\"rows\":0,\"existing\":true,\"controllerEpoch\":");
          buf_add_u64(&res, live->controller_epoch);
          buf_add_cstr(&res, ",\"nextSeq\":");
          buf_add_u64(&res, cur.next_seq);
          buf_add_cstr(&res, ",\"lastSeq\":");
          buf_add_u64(&res, cur.latest_seq);
          buf_add_cstr(&res, ",\"firstAvailableSeq\":");
          buf_add_u64(&res, cur.first_available_seq);
          buf_add_cstr(&res, ",\"oldestBufferedSeq\":");
          buf_add_u64(&res, cur.oldest_buffered_seq);
          buf_add_cstr(&res, ",\"truncated\":");
          buf_add_cstr(&res, cur.truncated ? "true" : "false");
          buf_add_cstr(&res, ",\"cursor\":");
          append_pipe_cursor_obj(&res, &cur);
          buf_add_cstr(&res, ",\"replayChunks\":");
          append_pipe_replay_chunks(&res, &live->stdout_ring, &live->stderr_ring, 0);
          buf_add_char(&res, '}');
        }
        send_ok_raw(c, req_id, res.data);
        buf_free(&res);
        return;
      }

      buf_t res = {0};
      buf_add_cstr(&res, "{\"terminalId\":");
      buf_add_json_str(&res, live->terminal_id);
      buf_add_cstr(&res, ",\"instanceId\":");
      buf_add_json_str(&res, live->instance_id);
      buf_add_cstr(&res, ",\"mode\":\"pty\"");
      append_meta_fields(&res, &live->meta);
      buf_add_cstr(&res, ",\"pid\":");
      buf_add_i64(&res, (int64_t)live->pid);
      buf_add_cstr(&res, ",\"cols\":");
      buf_add_i64(&res, live->cols);
      buf_add_cstr(&res, ",\"rows\":");
      buf_add_i64(&res, live->rows);
      buf_add_cstr(&res, ",\"existing\":true,\"replay\":");
      buf_t rep = {0};
      replay_build(&live->replay, &rep);
      buf_add_json_str_n(&res, rep.data ? rep.data : "", rep.len);
      buf_free(&rep);
      buf_add_char(&res, '}');
      send_ok_raw(c, req_id, res.data);
      buf_free(&res);
      return;
    }

    bool file_nul = false, cwd_nul = false;
    const char *file = j_str_safe(req, "file", NULL, &file_nul);
    const char *cwd = j_str_safe(req, "cwd", NULL, &cwd_nul);
    if (file_nul || cwd_nul) {
      send_fail_code(c, req_id, "Invalid NUL byte in path", "invalid_request");
      return;
    }
    if (!file || !*file) {
      send_fail_code(c, req_id, "file is required", "invalid_request");
      return;
    }

    session_meta_t meta = clean_meta(j_get(req, "meta"));
    char err[256] = "";
    live_session_t *s = NULL;
    if (mode == MODE_PIPE) {
      int64_t out_ring = 0, err_ring = 0;
      j_i64(req, "ringBufferBytes", &out_ring);
      j_i64(req, "stderrRingBufferBytes", &err_ring);
      s = spawn_pipe_session(
        tid, file, j_get(req, "args"), cwd ? cwd : "/", j_get(req, "env"),
        out_ring, err_ring, meta, c, err, sizeof err
      );
    } else {
      int64_t cols = 80, rows = 24;
      j_i64(req, "cols", &cols);
      j_i64(req, "rows", &rows);
      s = spawn_pty_session(
        tid, file, j_get(req, "args"), cwd ? cwd : "/", j_get(req, "env"),
        (int)cols, (int)rows, meta, err, sizeof err
      );
    }
    if (!s) {
      send_fail_code(c, req_id, err[0] ? err : "spawn failed", "spawn_failed");
      return;
    }
    if (live) stop_session(live);
    delete_exited(tid, NULL);
    s->next = g_sessions;
    g_sessions = s;
    id_set_add(&c->watching, s->instance_id);
    reset_idle_timer();

    buf_t res = {0};
    if (is_pipe_op) {
      buf_add_cstr(&res, "{\"session\":");
      append_pipe_session_info(&res, s);
      buf_add_cstr(&res, ",\"existing\":false,\"controllerEpoch\":");
      buf_add_u64(&res, s->controller_epoch);
      buf_add_char(&res, '}');
    } else if (s->mode == MODE_PIPE) {
      buf_add_cstr(&res, "{\"terminalId\":");
      buf_add_json_str(&res, s->terminal_id);
      buf_add_cstr(&res, ",\"instanceId\":");
      buf_add_json_str(&res, s->instance_id);
      buf_add_cstr(&res, ",\"mode\":\"pipe\",\"pid\":");
      buf_add_i64(&res, (int64_t)s->pid);
      buf_add_cstr(&res, ",\"cols\":0,\"rows\":0,\"controllerEpoch\":");
      buf_add_u64(&res, s->controller_epoch);
      buf_add_char(&res, '}');
    } else {
      buf_add_cstr(&res, "{\"terminalId\":");
      buf_add_json_str(&res, s->terminal_id);
      buf_add_cstr(&res, ",\"instanceId\":");
      buf_add_json_str(&res, s->instance_id);
      buf_add_cstr(&res, ",\"mode\":\"pty\",\"pid\":");
      buf_add_i64(&res, (int64_t)s->pid);
      buf_add_cstr(&res, ",\"cols\":");
      buf_add_i64(&res, s->cols);
      buf_add_cstr(&res, ",\"rows\":");
      buf_add_i64(&res, s->rows);
      buf_add_char(&res, '}');
    }
    send_ok_raw(c, req_id, res.data);
    buf_free(&res);
    return;
  }

  if (strcmp(op, "attach") == 0 || strcmp(op, "pipe_attach") == 0) {
    bool is_pipe_op = (strcmp(op, "pipe_attach") == 0);
    bool tid_nul = false, iid_nul = false;
    const char *tid = req_session_id(req, NULL, &tid_nul);
    const char *iid = j_str_safe(req, "instanceId", NULL, &iid_nul);
    if (tid_nul || iid_nul) {
      send_fail_code(c, req_id, "Invalid NUL byte in attach", "invalid_request");
      return;
    }
    if (!tid) {
      send_fail_code(c, req_id, "Session not found", "session_not_found");
      return;
    }
    uint64_t after_seq = 0;
    if (j_get(req, "afterSeq") != NULL) {
      if (!j_u64(req, "afterSeq", &after_seq)) {
        send_fail_code(c, req_id, "Invalid afterSeq", "invalid_request");
        return;
      }
    }

    live_session_t *live = find_live_by_terminal(tid);
    if (live) {
      if (iid && strcmp(live->instance_id, iid) != 0) {
        send_fail_code(c, req_id, "instance_mismatch", "instance_mismatch");
        return;
      }
      id_set_add(&c->watching, live->instance_id);
      id_set_del(&c->behind, live->instance_id);
      if (live->mode == MODE_PIPE) {
        bool take_ctrl = false;
        bool has_tc = j_has_bool(req, "takeControl", &take_ctrl);
        if (has_tc) {
          if (take_ctrl) {
            live->controller = c;
            live->controller_epoch++;
          }
        } else if (live->controller == NULL) {
          live->controller = c;
          live->controller_epoch++;
        }
      }
      buf_t res = {0};
      if (is_pipe_op && live->mode == MODE_PIPE) {
        pipe_cursor_t cur = compute_pipe_cursor(&live->stdout_ring, &live->stderr_ring, live->last_seq, live->evicted_max_seq, after_seq);
        buf_add_cstr(&res, "{\"session\":");
        append_pipe_session_info(&res, live);
        buf_add_cstr(&res, ",\"replay\":");
        append_pipe_replay_chunks(&res, &live->stdout_ring, &live->stderr_ring, after_seq);
        buf_add_cstr(&res, ",\"cursor\":");
        append_pipe_cursor_obj(&res, &cur);
        buf_add_cstr(&res, ",\"controllerEpoch\":");
        buf_add_u64(&res, live->controller_epoch);
        buf_add_cstr(&res, ",\"nextSeq\":");
        buf_add_u64(&res, cur.next_seq);
        buf_add_cstr(&res, ",\"firstAvailableSeq\":");
        buf_add_u64(&res, cur.first_available_seq);
        buf_add_cstr(&res, ",\"truncated\":");
        buf_add_cstr(&res, cur.truncated ? "true" : "false");
        buf_add_char(&res, '}');
      } else {
        append_live_info(&res, live, true, after_seq);
      }
      send_ok_raw(c, req_id, res.data);
      buf_free(&res);
      return;
    }

    exited_session_t *ex = find_exited(tid);
    if (ex) {
      if (iid && strcmp(ex->instance_id, iid) != 0) {
        send_fail_code(c, req_id, "instance_mismatch", "instance_mismatch");
        return;
      }
      buf_t res = {0};
      if (is_pipe_op && ex->mode == MODE_PIPE) {
        pipe_cursor_t cur = compute_pipe_cursor(&ex->stdout_ring, &ex->stderr_ring, ex->last_seq, ex->evicted_max_seq, after_seq);
        buf_add_cstr(&res, "{\"session\":");
        append_exited_info(&res, ex, false, after_seq);
        buf_add_cstr(&res, ",\"replay\":");
        append_pipe_replay_chunks(&res, &ex->stdout_ring, &ex->stderr_ring, after_seq);
        buf_add_cstr(&res, ",\"cursor\":");
        append_pipe_cursor_obj(&res, &cur);
        buf_add_cstr(&res, ",\"nextSeq\":");
        buf_add_u64(&res, cur.next_seq);
        buf_add_cstr(&res, ",\"firstAvailableSeq\":");
        buf_add_u64(&res, cur.first_available_seq);
        buf_add_cstr(&res, ",\"truncated\":");
        buf_add_cstr(&res, cur.truncated ? "true" : "false");
        buf_add_char(&res, '}');
      } else {
        append_exited_info(&res, ex, true, after_seq);
      }
      send_ok_raw(c, req_id, res.data);
      buf_free(&res);
      return;
    }

    send_fail_code(c, req_id, "Session not found", "session_not_found");
    return;
  }

  if (strcmp(op, "detach") == 0 || strcmp(op, "pipe_detach") == 0) {
    bool tid_nul = false, iid_nul = false;
    const char *tid = req_session_id(req, NULL, &tid_nul);
    const char *iid = j_str_safe(req, "instanceId", NULL, &iid_nul);
    if (tid_nul || iid_nul) {
      send_fail_code(c, req_id, "Invalid NUL byte in detach", "invalid_request");
      return;
    }
    live_session_t *live = tid ? find_live_for(tid, iid) : NULL;
    if (live) {
      id_set_del(&c->watching, live->instance_id);
      id_set_del(&c->behind, live->instance_id);
      if (live->mode == MODE_PIPE && live->controller == c) {
        live->controller = NULL;
      }
    }
    send_ok_raw(c, req_id, NULL);
    return;
  }

  if (strcmp(op, "write") == 0 || strcmp(op, "pipe_write") == 0) {
    bool tid_nul = false, iid_nul = false, enc_nul = false;
    const char *tid = req_session_id(req, NULL, &tid_nul);
    const char *iid = j_str_safe(req, "instanceId", NULL, &iid_nul);
    const char *encoding = j_str_safe(req, "encoding", NULL, &enc_nul);
    if (tid_nul || iid_nul || enc_nul) {
      send_fail_code(c, req_id, "Invalid NUL byte in write", "invalid_request");
      return;
    }
    size_t dlen = 0;
    bool data_nul = false;
    const char *data = j_str_raw(req, "data", &dlen, &data_nul);
    bool close_stdin = j_bool(req, "closeStdin", false);

    live_session_t *live = tid ? find_live_for(tid, iid) : NULL;
    if (!live) {
      send_fail_code(c, req_id, "Session not running", "session_not_found");
      return;
    }

    if (live->mode == MODE_PTY) {
      if (live->master_fd < 0) {
        send_fail(c, req_id, "Session not running");
        return;
      }
      if (data && dlen > 0) {
        size_t pending = live->pty_out.len - live->pty_out_off;
        if (dlen > g_max_stdin_bytes || pending > g_max_stdin_bytes - dlen) {
          send_fail(c, req_id, "stdin_backpressure");
          return;
        }
        buf_add(&live->pty_out, data, dlen);
        flush_pty_writes(live);
      }
      send_ok_raw(c, req_id, NULL);
      return;
    }

    /* MODE_PIPE */
    if (!check_pipe_controller(c, live, req)) {
      send_fail(c, req_id, "not_controller");
      return;
    }
    if (live->stdin_closed || live->close_stdin_after_flush || live->stdin_fd < 0) {
      send_fail(c, req_id, "stdin_closed");
      return;
    }

    const uint8_t *payload = (const uint8_t *)data;
    size_t plen = dlen;
    uint8_t *decoded = NULL;
    if (encoding && strcmp(encoding, "base64") == 0) {
      if (!data || data_nul || !decode_base64(data, dlen, &decoded, &plen)) {
        send_fail_code(c, req_id, "Invalid base64 payload", "invalid_request");
        return;
      }
      payload = decoded;
    } else if (encoding && strcmp(encoding, "utf8") != 0) {
      send_fail_code(c, req_id, "Unsupported encoding", "invalid_request");
      return;
    }

    size_t pending = live->stdin_buf.len - live->stdin_off;
    if (plen > g_max_stdin_bytes || pending > g_max_stdin_bytes - plen) {
      if (decoded) { secure_zero(decoded, plen); free(decoded); }
      send_fail(c, req_id, "stdin_backpressure");
      return;
    }
    if (payload && plen > 0) {
      buf_add(&live->stdin_buf, payload, plen);
    }
    if (decoded) { secure_zero(decoded, plen); free(decoded); }
    if (close_stdin) {
      live->close_stdin_after_flush = true;
    }
    flush_pipe_stdin(live);
    send_ok_raw(c, req_id, NULL);
    return;
  }

  if (strcmp(op, "close_stdin") == 0) {
    bool tid_nul = false, iid_nul = false;
    const char *tid = req_session_id(req, NULL, &tid_nul);
    const char *iid = j_str_safe(req, "instanceId", NULL, &iid_nul);
    if (tid_nul || iid_nul) {
      send_fail_code(c, req_id, "Invalid NUL byte in close_stdin", "invalid_request");
      return;
    }
    live_session_t *live = tid ? find_live_for(tid, iid) : NULL;
    if (!live) {
      send_fail_code(c, req_id, "Session not running", "session_not_found");
      return;
    }
    if (live->mode != MODE_PIPE) {
      send_fail_code(c, req_id, "close_stdin is only supported for pipe sessions", "invalid_request");
      return;
    }
    if (!check_pipe_controller(c, live, req)) {
      send_fail(c, req_id, "not_controller");
      return;
    }
    live->close_stdin_after_flush = true;
    flush_pipe_stdin(live);
    send_ok_raw(c, req_id, NULL);
    return;
  }

  if (strcmp(op, "resize") == 0) {
    bool tid_nul = false, iid_nul = false;
    const char *tid = req_session_id(req, NULL, &tid_nul);
    const char *iid = j_str_safe(req, "instanceId", NULL, &iid_nul);
    if (tid_nul || iid_nul) {
      send_fail_code(c, req_id, "Invalid NUL byte in resize", "invalid_request");
      return;
    }
    int64_t cols = 80, rows = 24;
    if (!j_i64(req, "cols", &cols) || !j_i64(req, "rows", &rows)) {
      send_fail_code(c, req_id, "Invalid cols or rows", "invalid_request");
      return;
    }
    live_session_t *live = tid ? find_live_for(tid, iid) : NULL;
    if (!live || live->mode != MODE_PTY || live->master_fd < 0) {
      send_fail(c, req_id, "Session not running");
      return;
    }
    if (cols < 20) cols = 20;
    if (cols > 500) cols = 500;
    if (rows < 5) rows = 5;
    if (rows > 200) rows = 200;
    struct winsize ws;
    memset(&ws, 0, sizeof ws);
    ws.ws_col = (unsigned short)cols;
    ws.ws_row = (unsigned short)rows;
    if (ioctl(live->master_fd, TIOCSWINSZ, &ws) != 0) {
      send_fail(c, req_id, strerror(errno));
      return;
    }
    live->cols = (int)cols;
    live->rows = (int)rows;
    send_ok_raw(c, req_id, NULL);
    return;
  }

  if (strcmp(op, "signal") == 0 || strcmp(op, "pipe_signal") == 0) {
    bool tid_nul = false, iid_nul = false, sig_nul = false;
    const char *tid = req_session_id(req, NULL, &tid_nul);
    const char *iid = j_str_safe(req, "instanceId", NULL, &iid_nul);
    const char *sig_str = j_str_safe(req, "signal", NULL, &sig_nul);
    if (tid_nul || iid_nul || sig_nul) {
      send_fail_code(c, req_id, "Invalid NUL byte in signal", "invalid_request");
      return;
    }
    int sig = parse_signal_name(sig_str);
    if (sig < 0) {
      send_fail_code(c, req_id, "Unsupported signal", "invalid_request");
      return;
    }
    live_session_t *live = tid ? find_live_for(tid, iid) : NULL;
    if (!live) {
      send_fail_code(c, req_id, "Session not running", "session_not_found");
      return;
    }
    signal_session(live, sig);
    send_ok_raw(c, req_id, NULL);
    return;
  }

  if (strcmp(op, "kill") == 0 || strcmp(op, "pipe_kill") == 0) {
    bool tid_nul = false, iid_nul = false;
    const char *tid = req_session_id(req, NULL, &tid_nul);
    const char *iid = j_str_safe(req, "instanceId", NULL, &iid_nul);
    if (tid_nul || iid_nul) {
      send_fail_code(c, req_id, "Invalid NUL byte in kill", "invalid_request");
      return;
    }
    int64_t grace_ms = g_kill_grace_ms;
    j_i64(req, "graceMs", &grace_ms);
    if (grace_ms < 50) grace_ms = 50;
    if (grace_ms > 30000) grace_ms = 30000;
    live_session_t *live = tid ? find_live_for(tid, iid) : NULL;
    if (tid) delete_exited(tid, iid);
    send_ok_raw(c, req_id, live ? "{\"killed\":true}" : "{\"killed\":false}");
    if (live) stop_session_with_grace(live, grace_ms);
    else reset_idle_timer();
    return;
  }

  if (strcmp(op, "clear_exited") == 0 || strcmp(op, "pipe_clear_exited") == 0) {
    bool tid_nul = false, iid_nul = false;
    const char *tid = req_session_id(req, NULL, &tid_nul);
    const char *iid = j_str_safe(req, "instanceId", NULL, &iid_nul);
    if (tid_nul || iid_nul) {
      send_fail_code(c, req_id, "Invalid NUL byte in clear_exited", "invalid_request");
      return;
    }
    if (tid) delete_exited(tid, iid);
    reset_idle_timer();
    send_ok_raw(c, req_id, NULL);
    return;
  }

  if (strcmp(op, "shutdown") == 0) {
    send_ok_raw(c, req_id, NULL);
    begin_shutdown();
    return;
  }

  send_fail_code(c, req_id, "Unknown operation", "invalid_request");
}

/* ---- Client Read & Lifecycle ---- */

static void client_free(client_t *c) {
  for (live_session_t *s = g_sessions; s; s = s->next) {
    if (s->controller == c) s->controller = NULL;
  }
  if (c->fd >= 0) close(c->fd);
  buf_free_secure(&c->in_buf);
  buf_free(&c->out_buf);
  id_set_clear(&c->watching);
  id_set_clear(&c->behind);
  free(c);
}

static void client_read(client_t *c) {
  if (c->dead || c->close_after_write) return;
  char chunk[8192];
  for (;;) {
    ssize_t r = read(c->fd, chunk, sizeof chunk);
    if (r > 0) {
      buf_add(&c->in_buf, chunk, (size_t)r);
      secure_zero(chunk, (size_t)r);
      if (c->in_buf.len > MAX_LINE_BYTES) {
        c->dead = true;
        return;
      }
      size_t start = 0;
      for (;;) {
        char *nl = memchr(c->in_buf.data + start, '\n', c->in_buf.len - start);
        if (!nl) break;
        size_t line_len = (size_t)(nl - (c->in_buf.data + start));
        const char *line_ptr = c->in_buf.data + start;
        start = (size_t)(nl - c->in_buf.data) + 1;
        /* Reject any NDJSON frame containing a raw NUL byte. */
        if (memchr(line_ptr, '\0', line_len) != NULL) {
          continue;
        }
        char *line = xstrndup(line_ptr, line_len);
        jval_t *req = j_parse(line);
        secure_zero(line, line_len);
        free(line);
        if (req) {
          if (req->type == J_OBJ) handle_request(c, req);
          jval_free(req);
        }
        if (c->dead || c->close_after_write) return;
      }
      if (start > 0) {
        size_t old_len = c->in_buf.len;
        size_t rem = old_len - start;
        if (rem > 0) memmove(c->in_buf.data, c->in_buf.data + start, rem);
        if (c->in_buf.data && old_len > rem) {
          secure_zero(c->in_buf.data + rem, old_len - rem);
        }
        c->in_buf.len = rem;
        if (c->in_buf.data) c->in_buf.data[rem] = '\0';
      }
    } else if (r == 0) {
      c->dead = true;
      return;
    } else if (errno == EINTR) {
      continue;
    } else if (errno == EAGAIN || errno == EWOULDBLOCK) {
      return;
    } else {
      c->dead = true;
      return;
    }
  }
}

static void client_on_drained(client_t *c) {
  if (c->dead || client_pending_bytes(c) > 0 || !c->behind) return;
  id_set_node_t *cur = c->behind;
  size_t count = 0;
  for (id_set_node_t *n = cur; n; n = n->next) count++;
  char (*ids)[37] = xcalloc(count, sizeof *ids);
  size_t idx = 0;
  for (id_set_node_t *n = cur; n; n = n->next) {
    memcpy(ids[idx++], n->id, 37);
  }
  for (size_t i = 0; i < count; i++) {
    live_session_t *s = find_any_by_instance(ids[i]);
    if (s && s->mode == MODE_PTY) catch_up_client(c, s);
    else id_set_del(&c->behind, ids[i]);
    if (c->dead) break;
  }
  free(ids);
}

static void expire_unauthed_clients(void) {
  if (g_auth_timeout_ms <= 0) return;
  int64_t now = mono_ms();
  for (client_t *c = g_clients; c; c = c->next) {
    if (!c->dead && !c->authed && now - c->connected_mono >= g_auth_timeout_ms) {
      c->dead = true;
    }
  }
}

static void reap_dead_clients(void) {
  bool removed = false;
  client_t **pp = &g_clients;
  while (*pp) {
    client_t *c = *pp;
    if (c->dead) {
      *pp = c->next;
      client_free(c);
      if (g_client_count > 0) g_client_count--;
      removed = true;
      continue;
    }
    pp = &c->next;
  }
  if (removed) reset_idle_timer();
}

/* ---- Startup Lock, Socket Probe, Listen & Cleanup ---- */

static bool socket_answers(const char *sock_path) {
  struct sockaddr_un addr;
  memset(&addr, 0, sizeof addr);
  if (strlen(sock_path) >= sizeof addr.sun_path) return false;
  int fd = socket(AF_UNIX, SOCK_STREAM, 0);
  if (fd < 0) return false;
  set_fd_flags(fd, true);
  addr.sun_family = AF_UNIX;
  snprintf(addr.sun_path, sizeof addr.sun_path, "%s", sock_path);
  int rc = connect(fd, (struct sockaddr *)&addr, sizeof addr);
  if (rc == 0) {
    close(fd);
    return true;
  }
  if (errno == EINPROGRESS) {
    struct pollfd pfd = { .fd = fd, .events = POLLOUT, .revents = 0 };
    int pr = poll(&pfd, 1, 1000);
    bool ok = false;
    if (pr > 0) {
      int err = 0;
      socklen_t len = sizeof err;
      if (getsockopt(fd, SOL_SOCKET, SO_ERROR, &err, &len) == 0 && err == 0) ok = true;
    } else if (pr == 0) {
      ok = true;
    }
    close(fd);
    return ok;
  }
  close(fd);
  return false;
}

/* 1: taken. 0: another daemon is starting. -1: lock cannot be made (or symlink). */
static int take_start_lock(const char *lock_path) {
  for (int attempt = 0; attempt < 2; attempt++) {
    int fd = open(lock_path, O_WRONLY | O_CREAT | O_EXCL | O_NOFOLLOW, 0600);
    if (fd >= 0) {
      close(fd);
      return 1;
    }
    if (errno != EEXIST) return -1;
    struct stat st;
    if (lstat(lock_path, &st) != 0) continue;
    if (S_ISLNK(st.st_mode)) return -1; /* Refuse pre-planted symlink! */
    int64_t mtime_ms = (int64_t)st.st_mtimespec.tv_sec * 1000LL + (int64_t)(st.st_mtimespec.tv_nsec / 1000000LL);
    if (now_ms() - mtime_ms < START_LOCK_STALE_MS) return 0;
    unlink(lock_path);
  }
  return 0;
}

static bool write_meta_atomic(void) {
  struct stat mst;
  if (lstat(g_meta_path, &mst) == 0 && S_ISLNK(mst.st_mode)) {
    return false; /* Refuse pre-planted symlink at metaPath! */
  }
  char tmp_path[PATH_MAX];
  snprintf(tmp_path, sizeof tmp_path, "%s.%lld.tmp", g_meta_path, (long long)getpid());
  int fd = open(tmp_path, O_WRONLY | O_CREAT | O_EXCL | O_NOFOLLOW, 0600);
  if (fd < 0) return false;

  buf_t b = {0};
  buf_add_cstr(&b, "{\"pid\":");
  buf_add_i64(&b, (int64_t)getpid());
  buf_add_cstr(&b, ",\"socketPath\":");
  buf_add_json_str(&b, g_socket_path);
  buf_add_cstr(&b, ",\"token\":");
  buf_add_json_str(&b, g_token);
  buf_add_cstr(&b, ",\"startedAt\":");
  buf_add_i64(&b, g_daemon_started_at);
  buf_add_cstr(&b, ",\"protocolVersion\":");
  buf_add_i64(&b, PROTOCOL_VERSION);
  buf_add_char(&b, '}');

  size_t off = 0;
  bool ok = true;
  while (off < b.len) {
    ssize_t w = write(fd, b.data + off, b.len - off);
    if (w < 0 && errno == EINTR) continue;
    if (w <= 0) { ok = false; break; }
    off += (size_t)w;
  }
  buf_free_secure(&b);
  if (ok) fsync(fd);
  close(fd);
  if (!ok || rename(tmp_path, g_meta_path) != 0) {
    unlink(tmp_path);
    return false;
  }
  return true;
}

static void cleanup_own_files(void) {
  if (g_listen_fd >= 0) {
    close(g_listen_fd);
    g_listen_fd = -1;
  }
  if (g_socket_inode != 0) {
    struct stat st;
    if (lstat(g_socket_path, &st) == 0 && st.st_ino == g_socket_inode) {
      unlink(g_socket_path);
    }
  }
  int fd = open(g_meta_path, O_RDONLY | O_NOFOLLOW);
  if (fd >= 0) {
    char buf[8192];
    ssize_t r = read(fd, buf, sizeof(buf) - 1);
    close(fd);
    if (r > 0) {
      buf[r] = '\0';
      jval_t *parsed = j_parse(buf);
      secure_zero(buf, (size_t)r);
      if (parsed) {
        size_t tlen = 0;
        const char *tok = j_str_safe(parsed, "token", &tlen, NULL);
        if (tok && timing_safe_eq_n(tok, tlen, g_token, strlen(g_token))) unlink(g_meta_path);
        jval_free(parsed);
      }
    }
  }
}

/* ---- Main ---- */

int main(int argc, char **argv) {
  /* Ensure no stray inherited fds >= 3 leak into spawned children. */
  for (int fd = 3; fd < 256; fd++) {
    int fl = fcntl(fd, F_GETFD);
    if (fl >= 0 && !(fl & FD_CLOEXEC)) {
      (void)fcntl(fd, F_SETFD, fl | FD_CLOEXEC);
    }
  }

  const char *socket_arg = NULL;
  const char *meta_arg = NULL;
  for (int i = 1; i < argc; i++) {
    if (strcmp(argv[i], "--version") == 0) {
      printf("feynest-worker-daemon %d\n", PROTOCOL_VERSION);
      return 0;
    } else if (strcmp(argv[i], "--socket") == 0 && i + 1 < argc) {
      socket_arg = argv[++i];
    } else if (strcmp(argv[i], "--meta") == 0 && i + 1 < argc) {
      meta_arg = argv[++i];
    } else if (strcmp(argv[i], "--idle-ms") == 0 && i + 1 < argc) {
      g_idle_shutdown_ms = strtoll(argv[++i], NULL, 10);
    } else if (strcmp(argv[i], "--kill-grace-ms") == 0 && i + 1 < argc) {
      g_kill_grace_ms = strtoll(argv[++i], NULL, 10);
    } else if (strcmp(argv[i], "--auth-timeout-ms") == 0 && i + 1 < argc) {
      g_auth_timeout_ms = strtoll(argv[++i], NULL, 10);
    } else if (strcmp(argv[i], "--max-stdin-bytes") == 0 && i + 1 < argc) {
      long long v = strtoll(argv[++i], NULL, 10);
      if (v > 0) g_max_stdin_bytes = (size_t)v;
    } else if (strcmp(argv[i], "--max-backlog") == 0 && i + 1 < argc) {
      long long v = strtoll(argv[++i], NULL, 10);
      if (v > 0) {
        g_max_backlog = (size_t)v;
        g_max_backlog_hard = g_max_backlog > MAX_CLIENT_BACKLOG_HARD ? g_max_backlog : MAX_CLIENT_BACKLOG_HARD;
      }
    }
  }

  if (!socket_arg || !*socket_arg || !meta_arg || !*meta_arg) {
    return 2;
  }

  snprintf(g_socket_path, sizeof g_socket_path, "%s", socket_arg);
  snprintf(g_meta_path, sizeof g_meta_path, "%s", meta_arg);
  mkdir_parent_700(g_socket_path);
  mkdir_parent_700(g_meta_path);

  if (!verify_parent_dir_safe(g_socket_path) || !verify_parent_dir_safe(g_meta_path)) {
    return 1;
  }

  struct sockaddr_un addr;
  memset(&addr, 0, sizeof addr);
  if (strlen(g_socket_path) >= sizeof addr.sun_path) {
    return 1;
  }

  char lock_path[PATH_MAX];
  snprintf(lock_path, sizeof lock_path, "%s.lock", g_socket_path);
  int locked = take_start_lock(lock_path);
  if (locked < 0) return 1;
  if (locked == 0) return ALREADY_RUNNING_EXIT_CODE;

  struct stat existing;
  if (lstat(g_socket_path, &existing) == 0) {
    if (S_ISLNK(existing.st_mode)) {
      unlink(lock_path);
      return 1;
    }
    if (socket_answers(g_socket_path)) {
      unlink(lock_path);
      return ALREADY_RUNNING_EXIT_CODE;
    }
    unlink(g_socket_path);
  }

  g_listen_fd = socket(AF_UNIX, SOCK_STREAM, 0);
  if (g_listen_fd < 0) {
    unlink(lock_path);
    return 1;
  }
  set_fd_flags(g_listen_fd, true);
  addr.sun_family = AF_UNIX;
  snprintf(addr.sun_path, sizeof addr.sun_path, "%s", g_socket_path);

  mode_t prev_umask = umask(0077);
  int bind_rc = bind(g_listen_fd, (struct sockaddr *)&addr, sizeof addr);
  int listen_rc = (bind_rc == 0) ? listen(g_listen_fd, 64) : -1;
  umask(prev_umask);

  if (bind_rc != 0 || listen_rc != 0) {
    close(g_listen_fd);
    g_listen_fd = -1;
    unlink(lock_path);
    return 1;
  }
  chmod(g_socket_path, 0600);
  if (lstat(g_socket_path, &existing) == 0) {
    g_socket_inode = existing.st_ino;
  }

  g_daemon_started_at = now_ms();
  make_token_hex(g_token);
  if (!write_meta_atomic()) {
    cleanup_own_files();
    unlink(lock_path);
    return 1;
  }
  unlink(lock_path);

  if (pipe(g_sig_pipe) != 0) {
    cleanup_own_files();
    return 1;
  }
  set_fd_flags(g_sig_pipe[0], true);
  set_fd_flags(g_sig_pipe[1], true);

  signal(SIGPIPE, SIG_IGN);
  struct sigaction sa;
  memset(&sa, 0, sizeof sa);
  sa.sa_handler = on_sigchld;
  sa.sa_flags = SA_RESTART | SA_NOCLDSTOP;
  sigaction(SIGCHLD, &sa, NULL);

  memset(&sa, 0, sizeof sa);
  sa.sa_handler = on_sigterm;
  sa.sa_flags = SA_RESTART;
  sigaction(SIGTERM, &sa, NULL);
  sigaction(SIGINT, &sa, NULL);

  if (g_socket_path[0] == '/' && g_meta_path[0] == '/' && chdir("/") != 0) {
    /* Stays where it is; nothing here depends on it. */
  }

  reset_idle_timer();

  struct pollfd *pfds = NULL;
  size_t pfds_cap = 0;

  for (;;) {
    reap_children();
    tick_stopping_sessions();
    expire_unauthed_clients();
    reap_dead_clients();

    if (!g_shutting_down && g_idle_deadline_mono > 0 && mono_ms() >= g_idle_deadline_mono && is_daemon_idle()) {
      begin_shutdown();
    }

    if (g_shutting_down && g_sessions == NULL) {
      bool any_pending = false;
      for (client_t *c = g_clients; c; c = c->next) {
        if (!c->dead && client_pending_bytes(c) > 0) {
          client_flush(c);
          if (!c->dead && client_pending_bytes(c) > 0) any_pending = true;
        }
      }
      if (!any_pending || mono_ms() - g_shutdown_started_mono >= 500) {
        break;
      }
    }

    /* Count fds to poll: sig_pipe + listen_fd + clients + session fds (up to 3 per pipe session). */
    size_t count = 2;
    for (client_t *c = g_clients; c; c = c->next) count++;
    for (live_session_t *s = g_sessions; s; s = s->next) {
      if (s->mode == MODE_PTY) {
        if (s->master_fd >= 0) count++;
      } else {
        if (s->stdout_fd >= 0) count++;
        if (s->stderr_fd >= 0) count++;
        if (s->stdin_fd >= 0 && (s->stdin_off < s->stdin_buf.len || s->close_stdin_after_flush)) count++;
      }
    }
    if (count > pfds_cap) {
      pfds_cap = count + 16;
      pfds = xrealloc(pfds, pfds_cap * sizeof *pfds);
    }

    size_t n = 0;
    pfds[n].fd = g_sig_pipe[0];
    pfds[n].events = POLLIN;
    pfds[n].revents = 0;
    size_t sig_idx = n++;

    size_t listen_idx = (size_t)-1;
    if (!g_shutting_down && g_listen_fd >= 0) {
      pfds[n].fd = g_listen_fd;
      pfds[n].events = POLLIN;
      pfds[n].revents = 0;
      listen_idx = n++;
    }

    size_t clients_start = n;
    size_t client_count = 0;
    for (client_t *c = g_clients; c; c = c->next) {
      pfds[n].fd = c->fd;
      pfds[n].events = (short)(POLLIN | (client_pending_bytes(c) > 0 ? POLLOUT : 0));
      pfds[n].revents = 0;
      n++;
      client_count++;
    }

    size_t sessions_start = n;
    for (live_session_t *s = g_sessions; s; s = s->next) {
      if (s->mode == MODE_PTY) {
        if (s->master_fd < 0) continue;
        pfds[n].fd = s->master_fd;
        pfds[n].events = (short)(POLLIN | (s->pty_out_off < s->pty_out.len ? POLLOUT : 0));
        pfds[n].revents = 0;
        n++;
      } else {
        if (s->stdout_fd >= 0) {
          pfds[n].fd = s->stdout_fd;
          pfds[n].events = POLLIN;
          pfds[n].revents = 0;
          n++;
        }
        if (s->stderr_fd >= 0) {
          pfds[n].fd = s->stderr_fd;
          pfds[n].events = POLLIN;
          pfds[n].revents = 0;
          n++;
        }
        if (s->stdin_fd >= 0 && (s->stdin_off < s->stdin_buf.len || s->close_stdin_after_flush)) {
          pfds[n].fd = s->stdin_fd;
          pfds[n].events = POLLOUT;
          pfds[n].revents = 0;
          n++;
        }
      }
    }

    int timeout_ms = 250;
    if (g_shutting_down) {
      timeout_ms = 20;
    } else {
      int64_t now = mono_ms();
      for (live_session_t *s = g_sessions; s; s = s->next) {
        if (s->stopping) { timeout_ms = 25; break; }
      }
      if (g_auth_timeout_ms > 0) {
        for (client_t *c = g_clients; c; c = c->next) {
          if (!c->dead && !c->authed) {
            int64_t rem = (c->connected_mono + g_auth_timeout_ms) - now;
            if (rem <= 0) { timeout_ms = 0; break; }
            if (rem < timeout_ms) timeout_ms = (int)rem;
          }
        }
      }
      if (g_idle_deadline_mono > 0) {
        int64_t rem = g_idle_deadline_mono - now;
        if (rem <= 0) timeout_ms = 0;
        else if (rem < timeout_ms) timeout_ms = (int)rem;
      }
    }

    int pr = poll(pfds, (nfds_t)n, timeout_ms);
    if (pr < 0) {
      if (errno == EINTR) continue;
      break;
    }

    if (pfds[sig_idx].revents & POLLIN) {
      char sbuf[64];
      ssize_t sr;
      while ((sr = read(g_sig_pipe[0], sbuf, sizeof sbuf)) > 0) {
        for (ssize_t i = 0; i < sr; i++) {
          if (sbuf[i] == 'T') begin_shutdown();
        }
      }
    }

    if (listen_idx != (size_t)-1 && (pfds[listen_idx].revents & POLLIN)) {
      for (;;) {
        int cfd = accept(g_listen_fd, NULL, NULL);
        if (cfd < 0) break;
        /* Kernel peer-UID enforcement (defense-in-depth alongside 0600 + 256-bit token). */
        uid_t peer_uid = (uid_t)-1;
        gid_t peer_gid = (gid_t)-1;
        if (getpeereid(cfd, &peer_uid, &peer_gid) != 0 || peer_uid != geteuid()) {
          close(cfd);
          continue;
        }
        if (g_client_count >= MAX_CLIENTS) {
          close(cfd);
          continue;
        }
        set_fd_flags(cfd, true);
        client_t *c = xcalloc(1, sizeof *c);
        c->fd = cfd;
        c->connected_mono = mono_ms();
        c->last_write_mono = c->connected_mono;
        c->next = g_clients;
        g_clients = c;
        g_client_count++;
      }
    }

    /* Process client events. */
    for (size_t i = 0; i < client_count; i++) {
      short rev = pfds[clients_start + i].revents;
      if (!rev) continue;
      int fd = pfds[clients_start + i].fd;
      client_t *c = g_clients;
      while (c && c->fd != fd) c = c->next;
      if (!c || c->dead) continue;
      if (rev & POLLOUT) {
        client_flush(c);
        if (!c->dead && client_pending_bytes(c) == 0) client_on_drained(c);
      }
      if (!c->dead && (rev & (POLLIN | POLLHUP))) {
        client_read(c);
      }
      if (rev & (POLLERR | POLLNVAL)) {
        c->dead = true;
      }
    }

    /* Process PTY & pipe session events. */
    for (size_t i = sessions_start; i < n; i++) {
      short rev = pfds[i].revents;
      if (!rev) continue;
      int fd = pfds[i].fd;
      live_session_t *s = g_sessions;
      while (s) {
        if (s->mode == MODE_PTY && s->master_fd == fd) {
          if (rev & POLLOUT) flush_pty_writes(s);
          if (rev & (POLLIN | POLLHUP)) drain_pty_fd(s, MAX_READ_PER_TICK);
          if ((rev & (POLLERR | POLLNVAL)) && s->master_fd >= 0) {
            close(s->master_fd);
            s->master_fd = -1;
          }
          break;
        }
        if (s->mode == MODE_PIPE) {
          size_t pipe_budget = g_max_backlog / 4;
          if (pipe_budget < 8192U) pipe_budget = 8192U;
          if (pipe_budget > MAX_READ_PER_TICK) pipe_budget = MAX_READ_PER_TICK;
          if (s->stdout_fd == fd) {
            if (rev & (POLLIN | POLLHUP)) drain_pipe_fd(s, PIPE_STREAM_STDOUT, pipe_budget);
            if ((rev & (POLLERR | POLLNVAL)) && s->stdout_fd >= 0) {
              ingest_pipe_bytes(s, PIPE_STREAM_STDOUT, NULL, 0, true);
              close(s->stdout_fd);
              s->stdout_fd = -1;
            }
            break;
          }
          if (s->stderr_fd == fd) {
            if (rev & (POLLIN | POLLHUP)) drain_pipe_fd(s, PIPE_STREAM_STDERR, pipe_budget);
            if ((rev & (POLLERR | POLLNVAL)) && s->stderr_fd >= 0) {
              ingest_pipe_bytes(s, PIPE_STREAM_STDERR, NULL, 0, true);
              close(s->stderr_fd);
              s->stderr_fd = -1;
            }
            break;
          }
          if (s->stdin_fd == fd) {
            if (rev & (POLLERR | POLLHUP | POLLNVAL)) {
              close_pipe_stdin_now(s);
            } else if (rev & POLLOUT) {
              flush_pipe_stdin(s);
            }
            break;
          }
        }
        s = s->next;
      }
    }
  }

  /* Tear down cleanly and scrub daemon token. */
  buf_free(&g_event_scratch);
  free(pfds);
  while (g_clients) {
    client_t *c = g_clients;
    g_clients = c->next;
    client_free(c);
  }
  while (g_exited) {
    exited_session_t *ex = g_exited;
    g_exited = ex->next;
    exited_session_free(ex);
  }
  while (g_sessions) {
    live_session_t *s = g_sessions;
    g_sessions = s->next;
    live_session_free(s);
  }
  if (g_sig_pipe[0] >= 0) close(g_sig_pipe[0]);
  if (g_sig_pipe[1] >= 0) close(g_sig_pipe[1]);
  cleanup_own_files();
  secure_zero(g_token, sizeof g_token);
  return 0;
}
