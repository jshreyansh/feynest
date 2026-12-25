import fs from "node:fs";
import { stripTypeScriptTypes } from "node:module";
import path from "node:path";
import { fileURLToPath } from "node:url";

// Package local source copies keep published imports inside the tarball.
const here = path.dirname(fileURLToPath(import.meta.url));
const shared = path.resolve(here, "../../shared");
const output = path.join(here, "dist");
fs.rmSync(output, { recursive: true, force: true });
const seen = new Set();
function copy(file, destination) {
  if (seen.has(file)) return;
  seen.add(file);
  let text = fs.readFileSync(file, "utf8");
  text = text.replace(/\b(from\s*|import\s*)(["'])(\.[^"']+)\2/g, (whole, prefix, quote, name) => {
    const resolved = path.resolve(path.dirname(file), name.endsWith(".ts") ? name : `${name}.ts`);
    const target = resolved.startsWith(`${shared}${path.sep}`) ? path.join(output, "shared", path.relative(shared, resolved)) : path.join(output, "src", path.relative(path.join(here, "src"), resolved));
    if (!target.startsWith(`${output}${path.sep}`)) throw new Error("External contract dependency refused");
    copy(resolved, target);
    let relative = path.relative(path.dirname(destination), target).split(path.sep).join("/");
    if (!relative.startsWith(".")) relative = `./${relative}`;
    return `${prefix}${quote}${relative}${quote}`;
  }).replace(/[\u2013\u2014]/g, "-");
  fs.mkdirSync(path.dirname(destination), { recursive: true }); fs.writeFileSync(destination, text);
  const javascript = stripTypeScriptTypes(text, { mode: "strip" }).replace(/\b(from\s*|import\s*)(["'])(\.[^"']+)\.ts\2/g, "$1$2$3.js$2");
  fs.writeFileSync(destination.replace(/\.ts$/, ".js"), javascript);
}
for (const file of fs.readdirSync(path.join(here, "src"))) if (file.endsWith(".ts")) copy(path.join(here, "src", file), path.join(output, "src", file));
