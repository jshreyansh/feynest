/*
 * feynest-worker-daemon: native macOS universal detached local Worker Daemon
 * (Protocol v2).
 *
 * Keeps agent worker PTY sessions alive across Feynest Desktop quits, crashes,
 * and auto-updates over an owner-only Unix domain socket (umask 0077, mode
 * 0600) authenticated with a 256-bit random per-daemon token stored in an
 * owner-only meta file (mode 0600, never passed in argv or env).
 *
 * Ships as its own signed universal Mach-O binary (non-Keychain signing
 * identity, zero JIT / unsigned-executable-memory entitlements, cannot run
 * arbitrary JavaScript) so Feynest.app keeps Electron's `runAsNode: false`
 * fuse hardened while detached background workers start reliably.
 *
 * Build:
 *   cc -O2 -Wall -Wextra -Werror -arch arm64 -arch x86_64 \
 *      -mmacosx-version-min=11.0 -o feynest-worker-daemon feynest-worker-daemon.c
 */

#include <ctype.h>
#include <errno.h>
#include <fcntl.h>
#include <limits.h>
#include <poll.h>
#include <signal.h>
#include <stdbool.h>
#include <stdint.h>
#include <stdio.h>
#include <stdlib.h>
#include <string.h>
#include <sys/ioctl.h>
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

#define PROTOCOL_VERSION 2
#define ALREADY_RUNNING_EXIT_CODE 3

#define DEFAULT_IDLE_SHUTDOWN_MS (10LL * 60LL * 1000LL)
#define DEFAULT_KILL_GRACE_MS 1500LL
#define KILL_REPORT_MS 1000LL
#define START_LOCK_STALE_MS 10000LL
#define MAX_EXITED_RECORDS 200
#define MAX_LINE_BYTES (4U * 1024U * 1024U)
#define DEFAULT_MAX_CLIENT_BACKLOG (4U * 1024U * 1024U)
#define MAX_CLIENT_BACKLOG_HARD (16U * 1024U * 1024U)
#define DEFAULT_REPLAY_BYTES 190000U
#define REPLAY_CARRY_BYTES 64U
#define MAX_READ_PER_TICK 65536U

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

typedef struct {
  char *data;
  size_t len;
  size_t cap;
} buf_t;

static void buf_free(buf_t *b) {
  free(b->data);
  b->data = NULL;
  b->len = 0;
  b->cap = 0;
}

static void buf_reserve(buf_t *b, size_t extra) {
  if (b->len + extra + 1 <= b->cap) return;
  size_t cap = b->cap ? b->cap : 256;
  while (cap < b->len + extra + 1) cap *= 2;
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

static bool timing_safe_eq(const char *a, const char *b) {
  if (!a || !b) return false;
  size_t la = strlen(a);
  size_t lb = strlen(b);
  if (la != lb) return false;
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

/* ---- Minimal Strict JSON Parser (supports full UTF-8 & surrogate pairs) ---- */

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
  jval_t *val;
} jpair_t;

struct jval {
  jtype_t type;
  bool bval;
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
    free(v->sval);
  } else if (v->type == J_ARR) {
    for (size_t i = 0; i < v->item_count; i++) jval_free(v->items[i]);
    free(v->items);
  } else if (v->type == J_OBJ) {
    for (size_t i = 0; i < v->pair_count; i++) {
      free(v->pairs[i].key);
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

static const char *j_parse_raw_str(const char *p, char **out_str, size_t *out_len) {
  if (*p != '"') return NULL;
  p++;
  buf_t b = {0};
  while (*p && *p != '"') {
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
          if (!parse_hex4(p + 1, &cp)) { buf_free(&b); return NULL; }
          p += 5;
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
          buf_free(&b);
          return NULL;
      }
    } else {
      buf_add_char(&b, *p++);
    }
  }
  if (*p != '"') {
    buf_free(&b);
    return NULL;
  }
  *out_str = b.data ? b.data : xstrdup("");
  if (out_len) *out_len = b.len;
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
    p = j_parse_raw_str(p, &key, NULL);
    if (!p) { jval_free(obj); return NULL; }
    p = j_skip_ws(p);
    if (*p != ':') { free(key); jval_free(obj); return NULL; }
    p = j_skip_ws(p + 1);
    jval_t *val = NULL;
    p = j_parse_val(p, &val, depth + 1);
    if (!p) { free(key); jval_free(obj); return NULL; }
    if (obj->pair_count == cap) {
      cap = cap ? cap * 2 : 8;
      obj->pairs = xrealloc(obj->pairs, cap * sizeof *obj->pairs);
    }
    obj->pairs[obj->pair_count].key = key;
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
    p = j_parse_raw_str(p, &v->sval, &v->slen);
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
    char *end = NULL;
    double n = strtod(p, &end);
    if (!end || end == p) return NULL;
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

static const char *j_str(const jval_t *obj, const char *key, size_t *out_len) {
  jval_t *v = j_get(obj, key);
  if (!v || v->type != J_STR) return NULL;
  if (out_len) *out_len = v->slen;
  return v->sval;
}

static bool j_i64(const jval_t *obj, const char *key, int64_t *out) {
  jval_t *v = j_get(obj, key);
  if (!v || v->type != J_NUM) return false;
  *out = (int64_t)v->nval;
  return true;
}

static bool j_bool(const jval_t *obj, const char *key, bool fallback) {
  jval_t *v = j_get(obj, key);
  if (!v || v->type != J_BOOL) return fallback;
  return v->bval;
}

/* ---- PtyReplay (1:1 match with electron/pty-replay.ts) ---- */

static const int TRACKED_MODES[13] = {
  1049, 1047, 47, 1, 25, 1000, 1002, 1003, 1005, 1006, 1015, 1004, 2004
};

typedef struct {
  buf_t body;
  bool truncated;
  uint32_t modes_mask; /* bit i corresponds to TRACKED_MODES[i] */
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
    /* Indices 0..2 are screen modes (1049, 1047, 47); emit them first. */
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

/* ---- Daemon Data Structures ---- */

typedef struct {
  char *provider;
  char *tool_pack;
} session_meta_t;

typedef struct live_session {
  char *terminal_id;
  char instance_id[37];
  session_meta_t meta;
  pid_t pid;
  int master_fd;
  int cols;
  int rows;
  char *cwd;
  int64_t started_at;
  pty_replay_t replay;
  buf_t pty_out;
  size_t pty_out_off;
  uint8_t utf8_carry[4];
  size_t utf8_carry_len;
  bool exited;
  int exit_code;
  int64_t exited_at;
  bool stopping;
  int64_t stop_started_mono;
  bool sigkill_sent;
  int64_t sigkill_sent_mono;
  struct live_session *next;
} live_session_t;

typedef struct exited_session {
  char *terminal_id;
  char instance_id[37];
  session_meta_t meta;
  pid_t pid;
  int cols;
  int rows;
  char *cwd;
  int64_t started_at;
  int exit_code;
  int64_t exited_at;
  char *replay;
  size_t replay_len;
  struct exited_session *next;
} exited_session_t;

typedef struct id_set_node {
  char id[37];
  struct id_set_node *next;
} id_set_node_t;

typedef struct client {
  int fd;
  bool authed;
  bool dead;
  bool close_after_write;
  buf_t in_buf;
  buf_t out_buf;
  size_t out_off;
  id_set_node_t *watching;
  id_set_node_t *behind;
  struct client *next;
} client_t;

static char g_socket_path[PATH_MAX];
static char g_meta_path[PATH_MAX];
static char g_token[65];
static ino_t g_socket_inode = 0;
static int g_listen_fd = -1;
static int g_sig_pipe[2] = {-1, -1};

static int64_t g_idle_shutdown_ms = DEFAULT_IDLE_SHUTDOWN_MS;
static int64_t g_kill_grace_ms = DEFAULT_KILL_GRACE_MS;
static size_t g_max_backlog = DEFAULT_MAX_CLIENT_BACKLOG;
static size_t g_max_backlog_hard = MAX_CLIENT_BACKLOG_HARD;

static live_session_t *g_sessions = NULL;
static exited_session_t *g_exited = NULL;
static size_t g_exited_count = 0;
static client_t *g_clients = NULL;

static bool g_shutting_down = false;
static int64_t g_shutdown_started_mono = 0;
static int64_t g_idle_deadline_mono = 0;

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
  m->provider = NULL;
  m->tool_pack = NULL;
}

static session_meta_t clean_meta(const jval_t *raw) {
  session_meta_t m = {0};
  if (!raw || raw->type != J_OBJ) return m;
  size_t plen = 0;
  const char *p = j_str(raw, "provider", &plen);
  if (p && plen > 0 && plen <= 100) m.provider = xstrdup(p);
  size_t tlen = 0;
  const char *tp = j_str(raw, "toolPack", &tlen);
  if (tp && tlen > 0 && tlen <= 100) m.tool_pack = xstrdup(tp);
  return m;
}

static void live_session_free(live_session_t *s) {
  if (!s) return;
  if (s->master_fd >= 0) close(s->master_fd);
  free(s->terminal_id);
  meta_free(&s->meta);
  free(s->cwd);
  replay_free(&s->replay);
  buf_free(&s->pty_out);
  free(s);
}

static void exited_session_free(exited_session_t *ex) {
  if (!ex) return;
  free(ex->terminal_id);
  meta_free(&ex->meta);
  free(ex->cwd);
  free(ex->replay);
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
  if (s->meta.provider) ex->meta.provider = xstrdup(s->meta.provider);
  if (s->meta.tool_pack) ex->meta.tool_pack = xstrdup(s->meta.tool_pack);
  ex->pid = s->pid;
  ex->cols = s->cols;
  ex->rows = s->rows;
  ex->cwd = xstrdup(s->cwd);
  ex->started_at = s->started_at;
  ex->exit_code = s->exit_code;
  ex->exited_at = s->exited_at;
  buf_t rep = {0};
  replay_build(&s->replay, &rep);
  ex->replay = rep.data ? rep.data : xstrdup("");
  ex->replay_len = rep.len;

  /* Append at tail so head is oldest (matches JS Map insertion order). */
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

/* ---- Client Writing & Backpressure ---- */

static size_t client_pending_bytes(const client_t *c) {
  return c->out_buf.len - c->out_off;
}

static void client_flush(client_t *c) {
  while (!c->dead && c->out_off < c->out_buf.len) {
    ssize_t w = write(c->fd, c->out_buf.data + c->out_off, c->out_buf.len - c->out_off);
    if (w > 0) {
      c->out_off += (size_t)w;
    } else if (w < 0 && errno == EINTR) {
      continue;
    } else if (w < 0 && (errno == EAGAIN || errno == EWOULDBLOCK)) {
      break;
    } else {
      c->dead = true;
      return;
    }
  }
  if (c->out_off == c->out_buf.len) {
    c->out_buf.len = 0;
    c->out_off = 0;
    if (c->close_after_write) c->dead = true;
  } else if (c->out_off > 65536 && c->out_off > c->out_buf.len / 2) {
    size_t rem = c->out_buf.len - c->out_off;
    memmove(c->out_buf.data, c->out_buf.data + c->out_off, rem);
    c->out_buf.len = rem;
    c->out_off = 0;
  }
}

static void client_send_raw(client_t *c, const char *json, size_t len) {
  if (c->dead) return;
  if (client_pending_bytes(c) > g_max_backlog_hard) {
    c->dead = true;
    return;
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

static void append_meta_fields(buf_t *b, const session_meta_t *m) {
  if (m->provider) {
    buf_add_cstr(b, ",\"provider\":");
    buf_add_json_str(b, m->provider);
  }
  if (m->tool_pack) {
    buf_add_cstr(b, ",\"toolPack\":");
    buf_add_json_str(b, m->tool_pack);
  }
}

static void append_live_info(buf_t *b, const live_session_t *s, bool with_replay) {
  buf_add_cstr(b, "{\"terminalId\":");
  buf_add_json_str(b, s->terminal_id);
  buf_add_cstr(b, ",\"instanceId\":");
  buf_add_json_str(b, s->instance_id);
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
  buf_add_cstr(b, ",\"alive\":true,\"exitCode\":null,\"exitedAt\":null");
  if (s->stopping) buf_add_cstr(b, ",\"closing\":true");
  if (with_replay) {
    buf_t rep = {0};
    replay_build(&s->replay, &rep);
    buf_add_cstr(b, ",\"replay\":");
    buf_add_json_str_n(b, rep.data ? rep.data : "", rep.len);
    buf_free(&rep);
  }
  buf_add_char(b, '}');
}

static void append_exited_info(buf_t *b, const exited_session_t *ex, bool with_replay) {
  buf_add_cstr(b, "{\"terminalId\":");
  buf_add_json_str(b, ex->terminal_id);
  buf_add_cstr(b, ",\"instanceId\":");
  buf_add_json_str(b, ex->instance_id);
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
  buf_add_i64(b, ex->exit_code);
  buf_add_cstr(b, ",\"exitedAt\":");
  buf_add_i64(b, ex->exited_at);
  if (with_replay) {
    buf_add_cstr(b, ",\"replay\":");
    buf_add_json_str_n(b, ex->replay ? ex->replay : "", ex->replay_len);
  }
  buf_add_char(b, '}');
}

static void catch_up_client(client_t *c, live_session_t *s) {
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

static void publish_data(live_session_t *s, const char *data, size_t len) {
  if (len == 0) return;
  buf_t frame = {0};
  bool built = false;
  for (client_t *c = g_clients; c; c = c->next) {
    if (c->dead || !c->authed || !id_set_has(c->watching, s->instance_id)) continue;
    if (id_set_has(c->behind, s->instance_id)) continue;
    if (client_pending_bytes(c) > g_max_backlog) {
      id_set_add(&c->behind, s->instance_id);
      continue;
    }
    if (!built) {
      buf_add_cstr(&frame, "{\"event\":\"data\",\"terminalId\":");
      buf_add_json_str(&frame, s->terminal_id);
      buf_add_cstr(&frame, ",\"instanceId\":");
      buf_add_json_str(&frame, s->instance_id);
      buf_add_cstr(&frame, ",\"data\":");
      buf_add_json_str_n(&frame, data, len);
      buf_add_char(&frame, '}');
      built = true;
    }
    client_send_raw(c, frame.data, frame.len);
  }
  buf_free(&frame);
}

/* ---- Process Signaling & Stopping (P1-5) ---- */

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

static void stop_session(live_session_t *s) {
  if (s->stopping) return;
  s->stopping = true;
  s->stop_started_mono = mono_ms();
  s->sigkill_sent = false;
  signal_session(s, SIGHUP);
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

/* ---- PTY Read (UTF-8 boundary preserving) & Reap ---- */

/* Splits raw bytes into complete UTF-8 prefix + trailing partial sequence in carry. */
static void ingest_pty_bytes(live_session_t *s, const uint8_t *raw, size_t n, bool flush_all) {
  if (n == 0 && (!flush_all || s->utf8_carry_len == 0)) return;
  size_t total = s->utf8_carry_len + n;
  uint8_t *combined = xmalloc(total);
  if (s->utf8_carry_len > 0) memcpy(combined, s->utf8_carry, s->utf8_carry_len);
  if (n > 0) memcpy(combined + s->utf8_carry_len, raw, n);
  s->utf8_carry_len = 0;

  size_t emit_len = total;
  if (!flush_all && total > 0) {
    /* Check if the last 1..3 bytes start an incomplete UTF-8 sequence. */
    size_t back = total < 3 ? total : 3;
    for (size_t k = 1; k <= back; k++) {
      uint8_t lead = combined[total - k];
      size_t expected = 0;
      if ((lead & 0xE0) == 0xC0) expected = 2;
      else if ((lead & 0xF0) == 0xE0) expected = 3;
      else if ((lead & 0xF8) == 0xF0) expected = 4;
      else if ((lead & 0xC0) == 0x80) continue; /* continuation byte */
      else break; /* ASCII */
      if (k < expected) {
        emit_len = total - k;
        memcpy(s->utf8_carry, combined + emit_len, k);
        s->utf8_carry_len = k;
      }
      break;
    }
  }

  if (emit_len > 0) {
    replay_push(&s->replay, (const char *)combined, emit_len);
    publish_data(s, (const char *)combined, emit_len);
  }
  free(combined);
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
      /* EIO on macOS when all slave fds close. */
      close(s->master_fd);
      s->master_fd = -1;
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

static void handle_session_exited(live_session_t *s, int exit_code) {
  if (s->exited) return;
  /* Drain any final bytes still sitting in the PTY master buffer before exit. */
  drain_pty_fd(s, 1024U * 1024U);
  ingest_pty_bytes(s, NULL, 0, true);
  if (s->master_fd >= 0) {
    close(s->master_fd);
    s->master_fd = -1;
  }
  s->exited = true;
  s->exit_code = exit_code;
  s->exited_at = now_ms();

  if (!s->stopping) {
    record_exited(s);
  }

  buf_t exit_frame = {0};
  buf_add_cstr(&exit_frame, "{\"event\":\"exit\",\"terminalId\":");
  buf_add_json_str(&exit_frame, s->terminal_id);
  buf_add_cstr(&exit_frame, ",\"instanceId\":");
  buf_add_json_str(&exit_frame, s->instance_id);
  buf_add_cstr(&exit_frame, ",\"exitCode\":");
  buf_add_i64(&exit_frame, exit_code);
  buf_add_cstr(&exit_frame, ",\"exitedAt\":");
  buf_add_i64(&exit_frame, s->exited_at);
  buf_add_char(&exit_frame, '}');

  for (client_t *c = g_clients; c; c = c->next) {
    if (c->dead || !c->authed) continue;
    if (!id_set_del(&c->watching, s->instance_id)) continue;
    catch_up_client(c, s);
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
    int code = 1;
    if (WIFEXITED(status)) code = WEXITSTATUS(status);
    else if (WIFSIGNALED(status)) code = 128 + WTERMSIG(status);
    for (live_session_t *s = g_sessions; s; s = s->next) {
      if (s->pid == pid && !s->exited) {
        handle_session_exited(s, code);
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
    if (!s->sigkill_sent && now - s->stop_started_mono >= g_kill_grace_ms) {
      s->sigkill_sent = true;
      s->sigkill_sent_mono = now;
      signal_session(s, SIGKILL);
    } else if (s->sigkill_sent && now - s->sigkill_sent_mono >= KILL_REPORT_MS) {
      if (!s->exited) {
        /* Ensure watching clients receive an exit before force-dropping. */
        handle_session_exited(s, 137);
      }
      *pp = s->next;
      live_session_free(s);
      reset_idle_timer();
      continue;
    }
    pp = &s->next;
  }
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

  size_t arg_count = (args_val && args_val->type == J_ARR) ? args_val->item_count : 0;
  char **argv = xcalloc(arg_count + 2, sizeof(char *));
  argv[0] = xstrdup(file);
  size_t argc = 1;
  for (size_t i = 0; i < arg_count; i++) {
    if (args_val->items[i] && args_val->items[i]->type == J_STR) {
      argv[argc++] = xstrdup(args_val->items[i]->sval);
    }
  }
  argv[argc] = NULL;

  size_t env_pairs = (env_val && env_val->type == J_OBJ) ? env_val->pair_count : 0;
  char **envp = xcalloc(env_pairs + 3, sizeof(char *));
  size_t envc = 0;
  bool has_term = false;
  bool has_pwd = false;
  for (size_t i = 0; i < env_pairs; i++) {
    const char *k = env_val->pairs[i].key;
    jval_t *v = env_val->pairs[i].val;
    if (!k || !v || v->type != J_STR) continue;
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
  if (!has_term) envp[envc++] = xstrdup("TERM=xterm-256color");
  if (!has_pwd && cwd && *cwd) {
    size_t cl = strlen(cwd);
    char *kv = xmalloc(4 + cl + 1);
    memcpy(kv, "PWD=", 4);
    memcpy(kv + 4, cwd, cl + 1);
    envp[envc++] = kv;
  }
  envp[envc] = NULL;

  int err_pipe[2];
  if (pipe(err_pipe) != 0) {
    snprintf(err_buf, err_len, "pipe failed: %s", strerror(errno));
    for (size_t i = 0; i < argc; i++) free(argv[i]);
    free(argv);
    for (size_t i = 0; i < envc; i++) free(envp[i]);
    free(envp);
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
    for (size_t i = 0; i < argc; i++) free(argv[i]);
    free(argv);
    for (size_t i = 0; i < envc; i++) free(envp[i]);
    free(envp);
    meta_free(&meta);
    return NULL;
  }

  if (pid == 0) {
    /* Child process: all daemon fds have FD_CLOEXEC; reset signals and exec. */
    close(err_pipe[0]);
    signal(SIGPIPE, SIG_DFL);
    signal(SIGCHLD, SIG_DFL);
    signal(SIGTERM, SIG_DFL);
    signal(SIGINT, SIG_DFL);
    signal(SIGHUP, SIG_DFL);
    signal(SIGTSTP, SIG_DFL);
    signal(SIGTTIN, SIG_DFL);
    signal(SIGTTOU, SIG_DFL);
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

  /* Parent */
  close(err_pipe[1]);
  for (size_t i = 0; i < argc; i++) free(argv[i]);
  free(argv);
  for (size_t i = 0; i < envc; i++) free(envp[i]);
  free(envp);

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
  s->meta = meta;
  s->pid = pid;
  s->master_fd = master_fd;
  s->cols = cols;
  s->rows = rows;
  s->cwd = xstrdup(cwd ? cwd : "/");
  s->started_at = now_ms();
  return s;
}

/* ---- RPC Request Handler ---- */

static void handle_request(client_t *c, const jval_t *req) {
  int64_t req_id = 0;
  const char *op = j_str(req, "op", NULL);
  if (!j_i64(req, "id", &req_id) || !op) return;

  if (strcmp(op, "auth") == 0) {
    const char *tok = j_str(req, "token", NULL);
    if (tok && timing_safe_eq(tok, g_token)) {
      c->authed = true;
      reset_idle_timer();
      char res[128];
      snprintf(res, sizeof res, "{\"protocolVersion\":%d,\"pid\":%lld}", PROTOCOL_VERSION, (long long)getpid());
      send_ok_raw(c, req_id, res);
    } else {
      send_fail(c, req_id, "Invalid daemon auth token");
      c->close_after_write = true;
    }
    return;
  }

  if (!c->authed) {
    send_fail(c, req_id, "Authentication required");
    c->close_after_write = true;
    return;
  }

  if (strcmp(op, "ping") == 0) {
    int64_t live_count = 0;
    for (live_session_t *s = g_sessions; s; s = s->next) {
      if (!s->stopping) live_count++;
    }
    char res[128];
    snprintf(res, sizeof res, "{\"pid\":%lld,\"liveSessions\":%lld}", (long long)getpid(), (long long)live_count);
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
        append_live_info(&res, s, false);
      }
    }
    for (live_session_t *s = g_sessions; s; s = s->next) {
      if (s->stopping) {
        if (!first) buf_add_char(&res, ',');
        first = false;
        append_live_info(&res, s, false);
      }
    }
    for (exited_session_t *ex = g_exited; ex; ex = ex->next) {
      if (find_live_by_terminal(ex->terminal_id)) continue;
      if (!first) buf_add_char(&res, ',');
      first = false;
      append_exited_info(&res, ex, false);
    }
    buf_add_cstr(&res, "]}");
    send_ok_raw(c, req_id, res.data);
    buf_free(&res);
    return;
  }

  if (strcmp(op, "spawn") == 0) {
    size_t tid_len = 0;
    const char *tid = j_str(req, "terminalId", &tid_len);
    if (!tid || tid_len == 0) {
      send_fail(c, req_id, "terminalId is required");
      return;
    }
    if (g_shutting_down) {
      send_fail(c, req_id, "The worker daemon is shutting down");
      return;
    }
    bool replace = j_bool(req, "replace", false);
    live_session_t *live = find_live_by_terminal(tid);
    if (live && !replace) {
      id_set_add(&c->watching, live->instance_id);
      buf_t res = {0};
      buf_add_cstr(&res, "{\"terminalId\":");
      buf_add_json_str(&res, live->terminal_id);
      buf_add_cstr(&res, ",\"instanceId\":");
      buf_add_json_str(&res, live->instance_id);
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

    const char *file = j_str(req, "file", NULL);
    const char *cwd = j_str(req, "cwd", NULL);
    if (!file || !*file) {
      send_fail(c, req_id, "file is required");
      return;
    }
    int64_t cols = 80, rows = 24;
    j_i64(req, "cols", &cols);
    j_i64(req, "rows", &rows);
    session_meta_t meta = clean_meta(j_get(req, "meta"));

    char err[256] = "";
    live_session_t *s = spawn_pty_session(
      tid,
      file,
      j_get(req, "args"),
      cwd ? cwd : "/",
      j_get(req, "env"),
      (int)cols,
      (int)rows,
      meta,
      err,
      sizeof err
    );
    if (!s) {
      send_fail(c, req_id, err[0] ? err : "spawn failed");
      return;
    }
    if (live) stop_session(live);
    delete_exited(tid, NULL);
    s->next = g_sessions;
    g_sessions = s;
    id_set_add(&c->watching, s->instance_id);
    reset_idle_timer();

    buf_t res = {0};
    buf_add_cstr(&res, "{\"terminalId\":");
    buf_add_json_str(&res, s->terminal_id);
    buf_add_cstr(&res, ",\"instanceId\":");
    buf_add_json_str(&res, s->instance_id);
    buf_add_cstr(&res, ",\"pid\":");
    buf_add_i64(&res, (int64_t)s->pid);
    buf_add_cstr(&res, ",\"cols\":");
    buf_add_i64(&res, s->cols);
    buf_add_cstr(&res, ",\"rows\":");
    buf_add_i64(&res, s->rows);
    buf_add_char(&res, '}');
    send_ok_raw(c, req_id, res.data);
    buf_free(&res);
    return;
  }

  if (strcmp(op, "attach") == 0) {
    const char *tid = j_str(req, "terminalId", NULL);
    if (!tid) {
      send_fail(c, req_id, "Session not found");
      return;
    }
    live_session_t *live = find_live_by_terminal(tid);
    if (live) {
      id_set_add(&c->watching, live->instance_id);
      id_set_del(&c->behind, live->instance_id);
      buf_t res = {0};
      append_live_info(&res, live, true);
      send_ok_raw(c, req_id, res.data);
      buf_free(&res);
      return;
    }
    exited_session_t *ex = find_exited(tid);
    if (ex) {
      buf_t res = {0};
      append_exited_info(&res, ex, true);
      send_ok_raw(c, req_id, res.data);
      buf_free(&res);
      return;
    }
    send_fail(c, req_id, "Session not found");
    return;
  }

  if (strcmp(op, "write") == 0) {
    const char *tid = j_str(req, "terminalId", NULL);
    const char *iid = j_str(req, "instanceId", NULL);
    size_t dlen = 0;
    const char *data = j_str(req, "data", &dlen);
    live_session_t *live = tid ? find_live_for(tid, iid) : NULL;
    if (!live || live->master_fd < 0) {
      send_fail(c, req_id, "Session not running");
      return;
    }
    if (data && dlen > 0) {
      buf_add(&live->pty_out, data, dlen);
      flush_pty_writes(live);
    }
    send_ok_raw(c, req_id, NULL);
    return;
  }

  if (strcmp(op, "resize") == 0) {
    const char *tid = j_str(req, "terminalId", NULL);
    const char *iid = j_str(req, "instanceId", NULL);
    int64_t cols = 80, rows = 24;
    j_i64(req, "cols", &cols);
    j_i64(req, "rows", &rows);
    live_session_t *live = tid ? find_live_for(tid, iid) : NULL;
    if (!live || live->master_fd < 0) {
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

  if (strcmp(op, "kill") == 0) {
    const char *tid = j_str(req, "terminalId", NULL);
    const char *iid = j_str(req, "instanceId", NULL);
    live_session_t *live = tid ? find_live_for(tid, iid) : NULL;
    if (tid) delete_exited(tid, iid);
    send_ok_raw(c, req_id, live ? "{\"killed\":true}" : "{\"killed\":false}");
    if (live) stop_session(live);
    else reset_idle_timer();
    return;
  }

  if (strcmp(op, "clear_exited") == 0) {
    const char *tid = j_str(req, "terminalId", NULL);
    const char *iid = j_str(req, "instanceId", NULL);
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
}

/* ---- Client Read & Lifecycle ---- */

static void client_free(client_t *c) {
  if (c->fd >= 0) close(c->fd);
  buf_free(&c->in_buf);
  buf_free(&c->out_buf);
  id_set_clear(&c->watching);
  id_set_clear(&c->behind);
  free(c);
}

static void client_read(client_t *c) {
  char chunk[8192];
  for (;;) {
    ssize_t r = read(c->fd, chunk, sizeof chunk);
    if (r > 0) {
      buf_add(&c->in_buf, chunk, (size_t)r);
      if (c->in_buf.len > MAX_LINE_BYTES) {
        c->dead = true;
        return;
      }
      size_t start = 0;
      for (;;) {
        char *nl = memchr(c->in_buf.data + start, '\n', c->in_buf.len - start);
        if (!nl) break;
        size_t line_len = (size_t)(nl - (c->in_buf.data + start));
        char *line = xstrndup(c->in_buf.data + start, line_len);
        start = (size_t)(nl - c->in_buf.data) + 1;
        jval_t *req = j_parse(line);
        free(line);
        if (req) {
          if (req->type == J_OBJ) handle_request(c, req);
          jval_free(req);
        }
        if (c->dead) return;
      }
      if (start > 0) {
        size_t rem = c->in_buf.len - start;
        if (rem > 0) memmove(c->in_buf.data, c->in_buf.data + start, rem);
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
  /* Snapshot behind list because catch_up_client removes nodes. */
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
    if (s) catch_up_client(c, s);
    else id_set_del(&c->behind, ids[i]);
    if (c->dead) break;
  }
  free(ids);
}

static void reap_dead_clients(void) {
  bool removed = false;
  client_t **pp = &g_clients;
  while (*pp) {
    client_t *c = *pp;
    if (c->dead) {
      *pp = c->next;
      client_free(c);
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
      ok = true; /* Timed out probing -> assume active. */
    }
    close(fd);
    return ok;
  }
  close(fd);
  return false;
}

/* 1: taken. 0: another daemon is starting. -1: the lock file can't be made. */
static int take_start_lock(const char *lock_path) {
  for (int attempt = 0; attempt < 2; attempt++) {
    int fd = open(lock_path, O_WRONLY | O_CREAT | O_EXCL, 0600);
    if (fd >= 0) {
      close(fd);
      return 1;
    }
    if (errno != EEXIST) return -1;
    struct stat st;
    if (stat(lock_path, &st) == 0) {
      int64_t mtime_ms = (int64_t)st.st_mtimespec.tv_sec * 1000LL + (int64_t)(st.st_mtimespec.tv_nsec / 1000000LL);
      if (now_ms() - mtime_ms < START_LOCK_STALE_MS) return 0;
      unlink(lock_path);
    }
  }
  return 0;
}

static bool write_meta_atomic(void) {
  char tmp_path[PATH_MAX];
  snprintf(tmp_path, sizeof tmp_path, "%s.%lld.tmp", g_meta_path, (long long)getpid());
  int fd = open(tmp_path, O_WRONLY | O_CREAT | O_EXCL, 0600);
  if (fd < 0) return false;

  buf_t b = {0};
  buf_add_cstr(&b, "{\"pid\":");
  buf_add_i64(&b, (int64_t)getpid());
  buf_add_cstr(&b, ",\"socketPath\":");
  buf_add_json_str(&b, g_socket_path);
  buf_add_cstr(&b, ",\"token\":");
  buf_add_json_str(&b, g_token);
  buf_add_cstr(&b, ",\"startedAt\":");
  buf_add_i64(&b, now_ms());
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
  buf_free(&b);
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
  /* Only unlink metaPath if it still contains our own token. */
  int fd = open(g_meta_path, O_RDONLY | O_NOFOLLOW);
  if (fd >= 0) {
    char buf[8192];
    ssize_t r = read(fd, buf, sizeof(buf) - 1);
    close(fd);
    if (r > 0) {
      buf[r] = '\0';
      jval_t *parsed = j_parse(buf);
      if (parsed) {
        const char *tok = j_str(parsed, "token", NULL);
        if (tok && timing_safe_eq(tok, g_token)) unlink(g_meta_path);
        jval_free(parsed);
      }
    }
  }
}

/* ---- Main ---- */

int main(int argc, char **argv) {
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

  /* Owner-only from the moment the socket inode is created. */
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

  /* Outliving the app, it shouldn't hold the app's folder or a disk image open. */
  if (g_socket_path[0] == '/' && g_meta_path[0] == '/' && chdir("/") != 0) {
    /* Stays where it is; nothing here depends on it. */
  }

  reset_idle_timer();

  struct pollfd *pfds = NULL;
  size_t pfds_cap = 0;

  for (;;) {
    reap_children();
    tick_stopping_sessions();
    reap_dead_clients();

    if (!g_shutting_down && g_idle_deadline_mono > 0 && mono_ms() >= g_idle_deadline_mono && is_daemon_idle()) {
      begin_shutdown();
    }

    if (g_shutting_down && g_sessions == NULL) {
      /* Wait briefly for clients to receive final responses/exit frames. */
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

    /* Count fds to poll: sig_pipe + optional listen_fd + clients + live PTYs. */
    size_t count = 2;
    for (client_t *c = g_clients; c; c = c->next) count++;
    for (live_session_t *s = g_sessions; s; s = s->next) {
      if (s->master_fd >= 0) count++;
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

    size_t ptys_start = n;
    for (live_session_t *s = g_sessions; s; s = s->next) {
      if (s->master_fd < 0) continue;
      pfds[n].fd = s->master_fd;
      pfds[n].events = (short)(POLLIN | (s->pty_out_off < s->pty_out.len ? POLLOUT : 0));
      pfds[n].revents = 0;
      n++;
    }

    int timeout_ms = 250;
    if (g_shutting_down) {
      timeout_ms = 20;
    } else {
      for (live_session_t *s = g_sessions; s; s = s->next) {
        if (s->stopping) { timeout_ms = 25; break; }
      }
      if (g_idle_deadline_mono > 0) {
        int64_t rem = g_idle_deadline_mono - mono_ms();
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
        set_fd_flags(cfd, true);
        client_t *c = xcalloc(1, sizeof *c);
        c->fd = cfd;
        c->next = g_clients;
        g_clients = c;
      }
    }

    /* Process client events (match by fd since new clients may prepend). */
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

    /* Process PTY events (match by master_fd). */
    for (size_t i = ptys_start; i < n; i++) {
      short rev = pfds[i].revents;
      if (!rev) continue;
      int mfd = pfds[i].fd;
      live_session_t *s = g_sessions;
      while (s && s->master_fd != mfd) s = s->next;
      if (!s) continue;
      if (rev & POLLOUT) flush_pty_writes(s);
      if (rev & (POLLIN | POLLHUP)) drain_pty_fd(s, MAX_READ_PER_TICK);
      if ((rev & (POLLERR | POLLNVAL)) && s->master_fd >= 0) {
        close(s->master_fd);
        s->master_fd = -1;
      }
    }
  }

  /* Tear down cleanly. */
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
  return 0;
}
