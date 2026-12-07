import { readdir, readFile, writeFile } from "node:fs/promises";
import { join } from "node:path";

async function walk(dir, out = []) {
  for (const entry of await readdir(dir, { withFileTypes: true })) {
    if (["node_modules", ".git", ".runtime"].includes(entry.name)) continue;
    const path = join(dir, entry.name);
    if (entry.isDirectory()) await walk(path, out);
    else if (entry.name.endsWith(".html")) out.push(path);
  }
  return out;
}

const block = /\s*<div class="site-nav-right">\s*<button class="theme-toggle"[\s\S]*?<\/button>\s*<\/div>/g;
const button = /\s*<button class="theme-toggle"[\s\S]*?<\/button>/g;
let updated = 0;
for (const file of await walk(".")) {
  const html = await readFile(file, "utf8");
  const next = html.replace(block, "").replace(button, "");
  if (next !== html) {
    await writeFile(file, next);
    updated += 1;
    console.log(file);
  }
}
console.log(`updated ${updated}`);
