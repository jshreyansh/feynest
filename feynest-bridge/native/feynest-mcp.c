/*
 * feynest-mcp: the MCP server an agent starts for Feynest's tools.
 *
 * It holds no tools. Each JSON-RPC line the agent writes on stdin is posted to
 * Feynest's /mcp endpoint (feynest-bridge/src/endpoint.ts), which runs the real
 * server (feynest-bridge/src/mcp-server.ts) in Feynest's main process, and the
 * answer is written back as one line on stdout. So an agent's tools cost a
 * ~1 MB process instead of a ~75 MB copy of Electron running as Node, one per
 * agent.
 *
 * It reads the same environment as the Node bridge (feynest-bridge/src/client.ts):
 *   FEYNEST_URL + FEYNEST_API_TOKEN   where Feynest is, when given;
 *   otherwise FEYNEST_PORT_FILE     port on line 1, API token on line 3,
 *                                 read again for every message, so a Feynest
 *                                 that restarted on a new port is found;
 *   FEYNEST_TERMINAL_ID/_TOKEN      who is calling, and its proof;
 *   FEYNEST_MEMORY_DELIVERED/_BRIEF_FILE  passed on for the server instructions.
 *
 * Each message is handled on its own thread, so a long call (wait_for_nodes,
 * browser_wait) never holds up another. A request Feynest can't be reached for
 * gets a JSON-RPC error with its id, rather than no answer at all.
 *
 * Build: cc -O2 -Wall -arch arm64 -arch x86_64 -o feynest-mcp feynest-mcp.c
 */
#include <arpa/inet.h>
#include <errno.h>
#include <netinet/in.h>
#include <pthread.h>
#include <signal.h>
#include <stdarg.h>
#include <stdio.h>
#include <stdlib.h>
#include <string.h>
#include <sys/socket.h>
#include <time.h>
#include <unistd.h>

/* How long a message waits for a Feynest that isn't answering (restarting). */
#define CONNECT_PATIENCE_MS 20000

static pthread_mutex_t out_lock = PTHREAD_MUTEX_INITIALIZER;
static char session_id[33];
static char *extra_headers; /* terminal, token, memory: fixed for the process */

typedef struct {
  char *data;
  size_t len, cap;
} buf_t;

static void buf_add(buf_t *b, const char *s, size_t n) {
  if (b->len + n + 1 > b->cap) {
    size_t cap = b->cap ? b->cap : 1024;
    while (b->len + n + 1 > cap) cap *= 2;
    char *grown = realloc(b->data, cap);
    if (!grown) abort();
    b->data = grown;
    b->cap = cap;
  }
  memcpy(b->data + b->len, s, n);
  b->len += n;
  b->data[b->len] = 0;
}

static void buf_printf(buf_t *b, const char *fmt, ...) {
  va_list ap;
  va_start(ap, fmt);
  char *s = NULL;
  int n = vasprintf(&s, fmt, ap);
  va_end(ap);
  if (n < 0 || !s) abort();
  buf_add(b, s, (size_t)n);
  free(s);
}

/* A header value from the environment, or NULL when absent or unsafe to send. */
static const char *header_value(const char *name) {
  const char *v = getenv(name);
  if (!v || !*v) return NULL;
  for (const unsigned char *p = (const unsigned char *)v; *p; p++) {
    if (*p < 0x20 || *p == 0x7f) return NULL;
  }
  return v;
}

/* A path as a header: percent-encoded, so any byte travels. */
static void add_encoded(buf_t *b, const char *s) {
  static const char hex[] = "0123456789ABCDEF";
  for (const unsigned char *p = (const unsigned char *)s; *p; p++) {
    if ((*p >= 'a' && *p <= 'z') || (*p >= 'A' && *p <= 'Z') || (*p >= '0' && *p <= '9') ||
        *p == '/' || *p == '.' || *p == '_' || *p == '-' || *p == '~') {
      buf_add(b, (const char *)p, 1);
    } else {
      char e[3] = {'%', hex[*p >> 4], hex[*p & 15]};
      buf_add(b, e, 3);
    }
  }
}

static void build_extra_headers(void) {
  buf_t b = {0};
  const char *id = header_value("FEYNEST_TERMINAL_ID");
  const char *token = header_value("FEYNEST_TERMINAL_TOKEN");
  if (id) buf_printf(&b, "X-Feynest-Terminal: %s\r\n", id);
  if (id && token) buf_printf(&b, "X-Feynest-Terminal-Token: %s\r\n", token);
  const char *delivered = header_value("FEYNEST_MEMORY_DELIVERED");
  if (delivered) buf_printf(&b, "X-Feynest-Memory-Delivered: %s\r\n", delivered);
  const char *brief = getenv("FEYNEST_MEMORY_BRIEF_FILE");
  if (brief && *brief) {
    buf_add(&b, "X-Feynest-Memory-Brief: ", sizeof "X-Feynest-Memory-Brief: " - 1);
    add_encoded(&b, brief);
    buf_add(&b, "\r\n", 2);
  }
  extra_headers = b.data ? b.data : strdup("");
}

/* Where Feynest is: host, port and API token. 0 when it can't be read yet. */
static int resolve(char *host, size_t host_len, int *port, char *token, size_t token_len) {
  const char *url = getenv("FEYNEST_URL");
  if (url && *url) {
    const char *p = strstr(url, "://");
    p = p ? p + 3 : url;
    const char *colon = strchr(p, ':');
    if (!colon || (size_t)(colon - p) >= host_len) return 0;
    memcpy(host, p, (size_t)(colon - p));
    host[colon - p] = 0;
    if (strcmp(host, "localhost") == 0) strcpy(host, "127.0.0.1");
    *port = atoi(colon + 1);
    const char *t = header_value("FEYNEST_API_TOKEN");
    snprintf(token, token_len, "%s", t ? t : "");
    return *port > 0;
  }
  char path[4096];
  const char *file = getenv("FEYNEST_PORT_FILE");
  if (file && *file) {
    snprintf(path, sizeof path, "%s", file);
  } else {
    const char *home = getenv("HOME");
    const char *instance = getenv("FEYNEST_INSTANCE");
    int dev = instance && (strcasecmp(instance, "dev") == 0 || strcasecmp(instance, "development") == 0);
    snprintf(path, sizeof path, "%s/%s/port", home ? home : "", dev ? ".feynest-dev" : ".feynest");
  }
  FILE *f = fopen(path, "r");
  if (!f) return 0;
  char lines[3][512] = {{0}};
  for (int i = 0; i < 3 && fgets(lines[i], sizeof lines[i], f); i++) {
    lines[i][strcspn(lines[i], "\r\n")] = 0;
  }
  fclose(f);
  *port = atoi(lines[0]);
  strcpy(host, "127.0.0.1");
  snprintf(token, token_len, "%s", lines[2]);
  for (char *p = token; *p; p++) {
    if ((unsigned char)*p < 0x20) return 0;
  }
  return *port > 0 && *token;
}

static long now_ms(void) {
  struct timespec ts;
  clock_gettime(CLOCK_MONOTONIC, &ts);
  return ts.tv_sec * 1000L + ts.tv_nsec / 1000000L;
}

/* A connected socket to Feynest, waiting while it's away; -1 when it stays away. */
static int connect_feynest(char *token, size_t token_len, char *err, size_t err_len) {
  /* FEYNEST_MCP_PATIENCE_MS shortens the wait, for tests. */
  const char *patience = getenv("FEYNEST_MCP_PATIENCE_MS");
  long deadline = now_ms() + (patience && *patience ? atol(patience) : CONNECT_PATIENCE_MS);
  useconds_t pause = 100000;
  for (;;) {
    char host[256];
    int port = 0;
    if (resolve(host, sizeof host, &port, token, token_len)) {
      int fd = socket(AF_INET, SOCK_STREAM, 0);
      if (fd < 0) {
        snprintf(err, err_len, "socket: %s", strerror(errno));
        return -1;
      }
      int one = 1;
      setsockopt(fd, SOL_SOCKET, SO_NOSIGPIPE, &one, sizeof one);
      struct sockaddr_in addr = {0};
      addr.sin_family = AF_INET;
      addr.sin_port = htons((unsigned short)port);
      if (inet_pton(AF_INET, host, &addr.sin_addr) == 1 &&
          connect(fd, (struct sockaddr *)&addr, sizeof addr) == 0) {
        return fd;
      }
      snprintf(err, err_len, "could not reach Feynest at %s:%d: %s", host, port, strerror(errno));
      close(fd);
    } else {
      snprintf(err, err_len, "Feynest's address is unavailable (is Feynest running?)");
    }
    if (now_ms() >= deadline) return -1;
    usleep(pause);
    if (pause < 1000000) pause *= 2;
  }
}

static int write_all(int fd, const char *s, size_t n) {
  while (n) {
    ssize_t w = write(fd, s, n);
    if (w < 0) {
      if (errno == EINTR) continue;
      return -1;
    }
    s += w;
    n -= (size_t)w;
  }
  return 0;
}

/* Decodes a chunked body in place; returns its length. */
static size_t dechunk(char *body, size_t len) {
  size_t in = 0, out = 0;
  while (in < len) {
    char *end;
    unsigned long size = strtoul(body + in, &end, 16);
    char *crlf = strstr(end, "\r\n");
    if (!crlf || size == 0) break;
    in = (size_t)(crlf - body) + 2;
    if (in + size > len) size = len - in;
    memmove(body + out, body + in, size);
    out += size;
    in += size + 2;
  }
  return out;
}

/*
 * Posts one message. Returns the HTTP status (0 when Feynest couldn't be
 * reached) and leaves the response body in `body`.
 */
static int post(const char *msg, size_t msg_len, buf_t *body, char *err, size_t err_len) {
  char token[512];
  int fd = connect_feynest(token, sizeof token, err, err_len);
  if (fd < 0) return 0;
  buf_t req = {0};
  buf_printf(&req,
             "POST /mcp HTTP/1.1\r\nHost: 127.0.0.1\r\nConnection: close\r\n"
             "Content-Type: application/json\r\nAccept: application/json\r\n"
             "Authorization: Bearer %s\r\nX-Feynest-Bridge-Session: %s\r\n%s"
             "Content-Length: %zu\r\n\r\n",
             token, session_id, extra_headers, msg_len);
  buf_add(&req, msg, msg_len);
  int ok = write_all(fd, req.data, req.len) == 0;
  free(req.data);
  if (!ok) {
    snprintf(err, err_len, "sending to Feynest failed: %s", strerror(errno));
    close(fd);
    return 0;
  }
  buf_t raw = {0};
  char chunk[16384];
  for (;;) {
    ssize_t r = read(fd, chunk, sizeof chunk);
    if (r < 0 && errno == EINTR) continue;
    if (r <= 0) break;
    buf_add(&raw, chunk, (size_t)r);
  }
  close(fd);
  int status = 0;
  char *split = raw.data ? strstr(raw.data, "\r\n\r\n") : NULL;
  if (!split || sscanf(raw.data, "HTTP/%*s %d", &status) != 1) {
    snprintf(err, err_len, "Feynest's answer was cut off");
    free(raw.data);
    return 0;
  }
  *split = 0;
  char *start = split + 4;
  size_t len = raw.len - (size_t)(start - raw.data);
  for (char *h = raw.data; (h = strstr(h, "\r\n")) != NULL;) {
    h += 2;
    if (strncasecmp(h, "transfer-encoding:", 18) == 0 && strcasestr(h, "chunked")) {
      len = dechunk(start, len);
    } else if (strncasecmp(h, "content-length:", 15) == 0) {
      size_t declared = (size_t)strtoul(h + 15, NULL, 10);
      if (declared < len) len = declared;
    }
  }
  buf_add(body, start, len);
  free(raw.data);
  return status;
}

/* ---- Just enough JSON to find a message's top-level "id" and "method". ---- */

static const char *skip_ws(const char *p) {
  while (*p == ' ' || *p == '\t' || *p == '\n' || *p == '\r') p++;
  return p;
}

static const char *skip_string(const char *p) {
  if (*p != '"') return NULL;
  for (p++; *p; p++) {
    if (*p == '\\') {
      if (!*++p) return NULL;
    } else if (*p == '"') {
      return p + 1;
    }
  }
  return NULL;
}

static const char *skip_value(const char *p) {
  p = skip_ws(p);
  if (*p == '"') return skip_string(p);
  if (*p == '{' || *p == '[') {
    int depth = 0;
    while (*p) {
      if (*p == '"') {
        p = skip_string(p);
        if (!p) return NULL;
        continue;
      }
      if (*p == '{' || *p == '[') depth++;
      if (*p == '}' || *p == ']') {
        if (--depth == 0) return p + 1;
      }
      p++;
    }
    return NULL;
  }
  const char *start = p;
  while (*p && *p != ',' && *p != '}' && *p != ']' && *p != ' ' && *p != '\t' && *p != '\r' && *p != '\n') p++;
  return p > start ? p : NULL;
}

/* The raw "id" of a request (one with a method), or NULL for anything else. */
static char *request_id(const char *msg) {
  const char *p = skip_ws(msg);
  if (*p != '{') return NULL;
  p++;
  const char *id = NULL, *id_end = NULL;
  int has_method = 0;
  for (;;) {
    p = skip_ws(p);
    if (*p == '}') break;
    const char *key = p;
    p = skip_string(p);
    if (!p) return NULL;
    size_t key_len = (size_t)(p - key);
    p = skip_ws(p);
    if (*p != ':') return NULL;
    const char *value = skip_ws(p + 1);
    p = skip_value(value);
    if (!p) return NULL;
    if (key_len == 4 && strncmp(key, "\"id\"", 4) == 0) {
      id = value;
      id_end = p;
    } else if (key_len == 8 && strncmp(key, "\"method\"", 8) == 0) {
      has_method = 1;
    }
    p = skip_ws(p);
    if (*p == ',') {
      p++;
      continue;
    }
    if (*p == '}') break;
    return NULL;
  }
  if (!id || !has_method) return NULL;
  return strndup(id, (size_t)(id_end - id));
}

/* ---- One message ---- */

static void emit(const char *line, size_t len) {
  pthread_mutex_lock(&out_lock);
  fwrite(line, 1, len, stdout);
  fputc('\n', stdout);
  fflush(stdout);
  pthread_mutex_unlock(&out_lock);
}

static void emit_error(const char *id, const char *message) {
  buf_t b = {0};
  buf_printf(&b, "{\"jsonrpc\":\"2.0\",\"id\":%s,\"error\":{\"code\":-32603,\"message\":\"", id);
  for (const char *p = message; *p; p++) {
    if (*p == '"' || *p == '\\') buf_add(&b, "\\", 1);
    if ((unsigned char)*p >= 0x20) buf_add(&b, p, 1);
  }
  buf_add(&b, "\"}}", 3);
  emit(b.data, b.len);
  free(b.data);
}

static void *handle(void *arg) {
  char *msg = arg;
  char err[512] = "";
  buf_t body = {0};
  int status = post(msg, strlen(msg), &body, err, sizeof err);
  if (status >= 200 && status < 300) {
    /* A notification gets 202 and no body: nothing to say back. */
    if (body.len) {
      /* JSON has no raw newlines, so the answer is one line; strip any trailing ones. */
      while (body.len && (body.data[body.len - 1] == '\n' || body.data[body.len - 1] == '\r')) body.len--;
      if (body.len) emit(body.data, body.len);
    }
  } else {
    char *id = request_id(msg);
    if (id) {
      char message[1024];
      if (status) {
        snprintf(message, sizeof message, "Feynest refused the call (HTTP %d): %.400s", status, body.data ? body.data : "");
      } else {
        snprintf(message, sizeof message, "%s", err);
      }
      emit_error(id, message);
      free(id);
    }
  }
  free(body.data);
  free(msg);
  return NULL;
}

int main(int argc, char **argv) {
  if (argc > 1 && strcmp(argv[1], "--version") == 0) {
    puts("feynest-mcp 1");
    return 0;
  }
  signal(SIGPIPE, SIG_IGN);
  unsigned char raw[16];
  arc4random_buf(raw, sizeof raw);
  for (int i = 0; i < 16; i++) snprintf(session_id + i * 2, 3, "%02x", raw[i]);
  build_extra_headers();

  pthread_attr_t attr;
  pthread_attr_init(&attr);
  pthread_attr_setdetachstate(&attr, PTHREAD_CREATE_DETACHED);

  char *line = NULL;
  size_t cap = 0;
  ssize_t n;
  while ((n = getline(&line, &cap, stdin)) > 0) {
    while (n && (line[n - 1] == '\n' || line[n - 1] == '\r')) line[--n] = 0;
    const char *p = skip_ws(line);
    if (!*p) continue;
    char *msg = strdup(p);
    if (!msg) abort();
    pthread_t thread;
    if (pthread_create(&thread, &attr, handle, msg) != 0) handle(msg);
  }
  /* The agent closed our input: it's done with us. */
  return 0;
}
