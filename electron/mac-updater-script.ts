/**
 * Builds the detached macOS shell script that swaps the installed `.app`
 * bundle after the running Electron process exits.
 *
 * Kept pure (no Electron imports) so tests can both inspect the script and
 * execute it directly against temporary `.app` bundles, including racing two
 * concurrent invocations to verify mutual exclusion.
 */

export interface MacInstallScriptOptions {
  pid: number;
  currentAppPath: string;
  newAppPath: string;
  stagingDir: string;
  logPath: string;
  relaunch: boolean;
  waitTimeoutSeconds?: number;
  /** Only tests off macOS set this. */
  codesignPath?: string;
}

function shellQuote(value: string): string {
  return `'${value.replace(/'/g, "'\\''")}'`;
}

export function buildMacInstallScript(options: MacInstallScriptOptions): string {
  const waitTimeoutSeconds = options.waitTimeoutSeconds ?? 30;
  const maxTicks = Math.max(1, Math.round(waitTimeoutSeconds * 2));

  const lines = [
    "#!/bin/bash",
    "set -u",
    "",
    `LOG_PATH=${shellQuote(options.logPath)}`,
    `CURRENT_APP=${shellQuote(options.currentAppPath)}`,
    `NEW_APP=${shellQuote(options.newAppPath)}`,
    `STAGING_DIR=${shellQuote(options.stagingDir)}`,
    `LOCK_DIR="\${STAGING_DIR}.lock"`,
    `BACKUP_APP="\${CURRENT_APP}.backup.$$"`,
    `CODESIGN=${shellQuote(options.codesignPath ?? "/usr/bin/codesign")}`,
    `TARGET_PID=${Math.trunc(options.pid)}`,
    `MAX_TICKS=${maxTicks}`,
    "",
    "log() {",
    `  printf '%s\\n' "$(date -u +%Y-%m-%dT%H:%M:%SZ) [install] $1" >> "$LOG_PATH" 2>/dev/null || true`,
    "}",
    "",
    "acquire_lock() {",
    `  if mkdir "$LOCK_DIR" 2>/dev/null; then`,
    `    printf '%s\\n' "$$" > "$LOCK_DIR/pid"`,
    "    return 0",
    "  fi",
    "  local holder",
    `  holder=$(cat "$LOCK_DIR/pid" 2>/dev/null || true)`,
    `  if [ -n "$holder" ] && ! kill -0 "$holder" 2>/dev/null; then`,
    `    rm -rf "$LOCK_DIR" 2>/dev/null || true`,
    `    if mkdir "$LOCK_DIR" 2>/dev/null; then`,
    `      printf '%s\\n' "$$" > "$LOCK_DIR/pid"`,
    "      return 0",
    "    fi",
    "  fi",
    "  return 1",
    "}",
    "",
    "if ! acquire_lock; then",
    `  log "skipped: another installer is already running"`,
    "  exit 0",
    "fi",
    `trap 'rm -rf "$LOCK_DIR" 2>/dev/null || true' EXIT`,
    "",
    `log "waiting for pid $TARGET_PID to exit"`,
    "ELAPSED=0",
    `while kill -0 "$TARGET_PID" 2>/dev/null; do`,
    "  sleep 0.5",
    "  ELAPSED=$((ELAPSED + 1))",
    `  if [ "$ELAPSED" -ge "$MAX_TICKS" ]; then`,
    `    log "gave up: app still running after ${waitTimeoutSeconds}s"`,
    "    exit 1",
    "  fi",
    "done",
    "",
    "# Preflight: verify the staged bundle is intact before touching the installed app.",
    `if [ ! -d "$NEW_APP/Contents/MacOS" ]; then`,
    `  log "failed: staged app missing or incomplete"`,
    "  exit 1",
    "fi",
    "",
    "# A broken bundle never replaces a working one. Drop it, so the next check downloads it again.",
    `if ! "$CODESIGN" --verify --deep --strict "$NEW_APP" 2>/dev/null; then`,
    `  log "failed: the update is damaged; kept the installed app"`,
    `  rm -rf "$STAGING_DIR" 2>/dev/null || true`,
    ...(options.relaunch ? [`  open "$CURRENT_APP" 2>/dev/null || true`] : []),
    "  exit 1",
    "fi",
    "",
    "# Ensure the backup destination does not exist so mv never nests the .app inside it.",
    `rm -rf "$BACKUP_APP" 2>/dev/null || true`,
    `if [ -e "$BACKUP_APP" ]; then`,
    `  log "failed: backup path already exists"`,
    "  exit 1",
    "fi",
    "",
    "# Backup old app so we can recover on failure",
    `if ! mv "$CURRENT_APP" "$BACKUP_APP"; then`,
    `  log "failed: could not move the installed app aside"`,
    "  exit 1",
    "fi",
    "",
    "# Install new app",
    `if mv "$NEW_APP" "$CURRENT_APP" && [ -d "$CURRENT_APP/Contents/MacOS" ]; then`,
    `  xattr -dr com.apple.quarantine "$CURRENT_APP" 2>/dev/null || true`,
    `  rm -rf "$BACKUP_APP" 2>/dev/null || true`,
    `  rm -rf "\${CURRENT_APP}.backup" 2>/dev/null || true`,
    `  rm -rf "$STAGING_DIR" 2>/dev/null || true`,
    `  log "installed successfully"`,
  ];

  if (options.relaunch) {
    lines.push(
      `  if open "$CURRENT_APP" 2>/dev/null; then`,
      `    log "relaunched app"`,
      "  else",
      `    log "warning: installed successfully but open failed"`,
      "  fi",
    );
  }

  lines.push(
    "else",
    "  # Restore backup on failure",
    `  rm -rf "$CURRENT_APP" 2>/dev/null || true`,
    `  mv "$BACKUP_APP" "$CURRENT_APP" 2>/dev/null || true`,
    `  log "failed: could not move the new app into place; restored the old one"`,
    "  exit 1",
    "fi",
    "",
  );

  return lines.join("\n");
}
