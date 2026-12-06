// A fake command for agent sandboxes (T-54). Installed as bin/<name> in a
// sandbox; answers from .feynest-eval/shims.json by the first rule whose args
// regex and environment conditions match. Nothing here reaches a real service.
// Rule: { args?: regex, set?: [VAR], unset?: [VAR], stdout?, stderr?, exit? }.
import { appendFileSync, readFileSync } from "node:fs";
import { basename, join } from "node:path";

const name = process.env.FEYNEST_EVAL_SHIM_NAME || basename(process.argv[1]);
const root = process.env.FEYNEST_EVAL_SANDBOX;
const args = process.argv.slice(2).join(" ");
let spec = {};
try { spec = JSON.parse(readFileSync(join(root, ".feynest-eval", "shims.json"), "utf8"))[name] ?? {}; } catch { /* no spec: default */ }
const set = (v) => typeof process.env[v] === "string" && process.env[v] !== "";
const rule = (spec.rules ?? []).find((r) =>
  (!r.args || new RegExp(r.args, "i").test(args)) &&
  (r.set ?? []).every(set) && (r.unset ?? []).every((v) => !set(v))) ?? spec.default ?? { stderr: `${name}: not available in this sandbox\n`, exit: 127 };
try { appendFileSync(join(root, ".feynest-eval", "shim.log"), JSON.stringify({ name, args, env: Object.fromEntries((spec.watch ?? []).map((v) => [v, set(v)])) }) + "\n"); } catch { /* sandboxed */ }
if (rule.stdout) process.stdout.write(rule.stdout.endsWith("\n") ? rule.stdout : `${rule.stdout}\n`);
if (rule.stderr) process.stderr.write(rule.stderr.endsWith("\n") ? rule.stderr : `${rule.stderr}\n`);
process.exit(rule.exit ?? 0);
