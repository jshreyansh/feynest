/**
 * What Feynest's git hooks run (electron/secret-shield/hooks.ts):
 * `git-shield <folder> commit` or `git-shield <folder> push <remote> <url>`.
 * Exit 0 goes on, 3 stops git; anything else is our own fault, and git goes on.
 */
import fs from "node:fs";
import path from "node:path";
import { MAX_ITEMS } from "../electron/secret-shield/allow-once";
import { repoOf, secretsInCommit, secretsInPush, type FoundSecret } from "../electron/secret-shield/scan";

const STOP = 3;

/** Whether the person lets it through; null when Feynest can't be asked. */
async function ask(body: object): Promise<boolean | null> {
  // Most commits have nothing to ask: they don't wait for this to load.
  const http = await import("node:http");
  return new Promise((resolve) => {
    const terminal = process.env.FEYNEST_TERMINAL_ID ?? "";
    const portFile = process.env.FEYNEST_PORT_FILE ?? "";
    let port = 0;
    let token = "";
    try {
      const [p, , t] = fs.readFileSync(portFile, "utf8").trim().split("\n");
      port = Number(p);
      token = t ?? "";
    } catch {
      return resolve(null);
    }
    if (!terminal || !port) return resolve(null);
    const data = JSON.stringify(body);
    const req = http.request(
      {
        host: "127.0.0.1",
        port,
        method: "POST",
        path: `/terminal/${encodeURIComponent(terminal)}/secret-check`,
        timeout: 5_000,
        headers: {
          "Content-Type": "application/json",
          "Content-Length": Buffer.byteLength(data),
          ...(token ? { Authorization: `Bearer ${token}` } : {}),
          "X-Feynest-Terminal": terminal,
          "X-Feynest-Terminal-Token": process.env.FEYNEST_TERMINAL_TOKEN ?? "",
        },
      },
      (res) => {
        let text = "";
        res.on("data", (c: Buffer) => (text += c));
        res.on("end", () => {
          try {
            resolve(res.statusCode === 200 ? (JSON.parse(text) as { allowed?: unknown }).allowed === true : null);
          } catch {
            resolve(null);
          }
        });
      },
    );
    req.on("timeout", () => req.destroy());
    req.on("error", () => resolve(null));
    req.end(data);
  });
}

async function main(): Promise<number> {
  delete process.env.ELECTRON_RUN_AS_NODE;
  const [dir, operation, remote = ""] = process.argv.slice(2);
  const cwd = process.cwd();
  let found: FoundSecret[];
  if (operation === "commit") found = secretsInCommit(cwd);
  else if (operation === "push") found = secretsInPush(cwd, remote, fs.readFileSync(0, "utf8"));
  else return 2;
  if (found.length === 0) {
    // A card still waiting for what was just taken out has nothing left to ask.
    if (fs.existsSync(path.join(dir, "asking"))) await ask({ operation, repo: repoOf(cwd), found: [] });
    return 0;
  }
  const tooMany = found.length > MAX_ITEMS;
  const allowed = tooMany ? false : await ask({ operation, repo: repoOf(cwd), found });
  if (allowed) return 0;
  const lines = found.slice(0, 5).map((f) => `  ${f.path}:${f.line}  ${f.masked}`);
  if (found.length > 5) lines.push(`  and ${found.length - 5} more`);
  console.log(
    [
      `Feynest stopped this ${operation}: it holds what looks like a secret.`,
      ...lines,
      tooMany ? "That's too many to let through at once. Take them out first." : allowed === null ? "Take it out, or open Feynest to let it through once." : "Take it out, or wait for the user's answer in Feynest.",
    ].join("\n"),
  );
  return STOP;
}

main().then(
  (code) => process.exit(code),
  () => process.exit(2),
);
