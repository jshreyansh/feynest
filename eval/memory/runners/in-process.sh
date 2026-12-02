#!/bin/sh
set -eu
exec /usr/bin/sandbox-exec -p '(version 1)(allow default)(deny network*)' \
  node "$(dirname "$0")/in-process.mjs" "$@"
