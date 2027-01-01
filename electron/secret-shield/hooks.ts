/**
 * Git hooks for the terminals Feynest opens, without touching the person's
 * repository or git settings. Git is pointed at a folder of ours through its
 * own environment variables; each hook there runs the repository's own hook of
 * the same name, and the commit and push ones look for secrets too.
 */
import fs from "node:fs";
import path from "node:path";

/** Every hook git runs on this side. The server's own never see these variables: git drops them. */
const HOOKS = [
  "applypatch-msg", "pre-applypatch", "post-applypatch", "pre-commit", "pre-merge-commit", "prepare-commit-msg", "commit-msg", "post-commit",
  "pre-rebase", "post-checkout", "post-merge", "pre-push", "post-rewrite", "pre-auto-gc", "reference-transaction", "post-index-change", "sendemail-validate",
] as const;

/** Which of git's numbered settings is ours. */
export const HOOKS_AT_ENV = "FEYNEST_GIT_HOOKS_AT";

const quote = (s: string) => `'${s.replaceAll("'", `'\\''`)}'`;

/** Only while that setting is still ours: a tool that numbers its own from the start has taken its place. */
const oursOff = (hooks: string) => `n=\${${HOOKS_AT_ENV}:-}
case $n in ""|*[!0-9]*) ;; *)
  eval "v=\\\${GIT_CONFIG_VALUE_$n:-}"
  [ "$v" -ef "${hooks}" ] && export "GIT_CONFIG_KEY_$n=feynest.hooksoff" "GIT_CONFIG_VALUE_$n=1" ;;
esac`;

/** One script for every hook; it goes by its own name. */
export function hookScript(scanner: { node: string; script: string; asNode: boolean } | null): string {
  return `#!/bin/sh
# Made by Feynest, for the terminals it opens. Runs this repository's own hook,
# and looks for secrets before a commit or a push. Edits are overwritten.
dir=\${0%/*}
name=\${0##*/}
${oursOff("$dir/hooks")}
own=$(git rev-parse --git-path hooks 2>/dev/null)/$name
# Never ourselves again.
[ "$own" -ef "$0" ] && own=

scan() {
  [ -e "$dir/off" ] && return 0
  ${scanner ? `${scanner.asNode ? "ELECTRON_RUN_AS_NODE=1 " : ""}${quote(scanner.node)} ${quote(scanner.script)} "$dir" "$@" 2>/dev/null` : "false"}
  code=$?
  [ "$code" -eq 0 ] && return 0
  [ "$code" -eq 3 ] && return 1
  # Our own fault never stops the person's work.
  echo "Feynest couldn't look for secrets this time. Git carried on."
  echo "$(date) $name $code" >> "$dir/faults.log" 2>/dev/null
  return 0
}

case $name in
  pre-commit)
    # Theirs first: it may change what's committed.
    if [ -n "$own" ] && [ -x "$own" ]; then "$own" "$@" || exit $?; fi
    scan commit || exit 1
    ;;
  pre-push)
    refs=$(cat)
    [ -n "$refs" ] && refs="$refs
"
    printf %s "$refs" | scan push "$@" || exit 1
    if [ -n "$own" ] && [ -x "$own" ]; then printf %s "$refs" | "$own" "$@"; exit $?; fi
    ;;
  *)
    if [ -n "$own" ] && [ -x "$own" ]; then exec "$own" "$@"; fi
    ;;
esac
exit 0
`;
}

/**
 * Tools that set up hooks ask git where hooks live, and would write into our
 * folder or refuse. For those two questions git answers as if we weren't here.
 */
export const GIT_WRAPPER = `#!/bin/sh
# Made by Feynest. Runs git, unchanged but for where "git config" and
# "git rev-parse" say hooks live. Edits are overwritten.
self=\${0%/*}
next=
for a in "$@"; do
  if [ -n "$next" ]; then next=; continue; fi
  case $a in
    -C|-c|--git-dir|--work-tree|--namespace|--config-env) next=1 ;;
    -*) ;;
    config|rev-parse)
      ${oursOff("$self/../hooks").replaceAll("\n", "\n      ")}
      break ;;
    *) break ;;
  esac
done
# The first git after this one, so two of these (one Feynest opened from another) can't call each other.
set -f
IFS=:
found=
for d in $PATH; do
  if [ "$d" = "$self" ]; then found=; continue; fi
  if [ -z "$found" ] && [ -n "$d" ] && [ -x "$d/git" ] && [ ! -d "$d/git" ] && ! [ "$d/git" -ef "$0" ]; then found=$d/git; fi
done
unset IFS
set +f
[ -n "$found" ] && exec "$found" "$@"
echo "git: command not found" >&2
exit 127
`;

/** Writes the folder: read-only, so nothing that looks up the hooks folder can put its own in ours. */
export function writeGitHooks(dir: string, scanner: Parameters<typeof hookScript>[0]): void {
  const hooks = path.join(dir, "hooks");
  const bin = path.join(dir, "bin");
  for (const d of [hooks, bin]) {
    fs.mkdirSync(d, { recursive: true, mode: 0o755 });
    fs.chmodSync(d, 0o755);
  }
  const put = (file: string, text: string) => {
    const temp = `${file}.${process.pid}`;
    fs.writeFileSync(temp, text, { mode: 0o555 });
    fs.renameSync(temp, file);
  };
  const script = hookScript(scanner).replace("dir=${0%/*}", `dir=${quote(dir)}`);
  for (const name of HOOKS) put(path.join(hooks, name), script);
  put(path.join(bin, "git"), GIT_WRAPPER);
  for (const d of [hooks, bin]) fs.chmodSync(d, 0o555);
}

/** A terminal's environment with the hooks on, after any git settings already in it. */
export function withGitHooks(env: Record<string, string>, dir: string): Record<string, string> {
  const given = Number.parseInt(env.GIT_CONFIG_COUNT ?? "0", 10);
  const count = Number.isInteger(given) && given > 0 ? given : 0;
  // Started from a terminal of another Feynest: take its place, or the repository's own hooks would be lost behind it.
  const theirs = /^\d+$/.test(env[HOOKS_AT_ENV] ?? "") ? Number(env[HOOKS_AT_ENV]) : -1;
  const taken = theirs >= 0 && theirs < count && env[`GIT_CONFIG_KEY_${theirs}`]?.toLowerCase() === "core.hookspath";
  const at = taken ? theirs : count;
  return { ...env, GIT_CONFIG_COUNT: String(taken ? count : count + 1), [`GIT_CONFIG_KEY_${at}`]: "core.hooksPath", [`GIT_CONFIG_VALUE_${at}`]: path.join(dir, "hooks"), [HOOKS_AT_ENV]: String(at) };
}

let active: Promise<string | null> = Promise.resolve(null);
/** The folder new terminals use; null for none. */
export const useGitHooks = (dir: Promise<string | null>): void => void (active = dir);
export const gitHooksDir = (): Promise<string | null> => active;
