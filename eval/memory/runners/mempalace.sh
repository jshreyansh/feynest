#!/bin/sh
set -eu
pilot="${FEYNEST_MEMORY_PILOT:-$HOME/.feynest-memory-pilot}"
exec /usr/bin/sandbox-exec -p '(version 1)(allow default)(deny network*)' \
  "$pilot/engines/mempalace/venv/bin/python" -B "$(dirname "$0")/mempalace-runner.py" "$@"
