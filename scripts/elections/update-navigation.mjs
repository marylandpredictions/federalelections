// Points every primary/footer "Results" link at the Election Library (/elections).
// Keeps other links to /2026-results (hero buttons, race pages, board menus) intact.
import { readFile, writeFile, readdir } from "node:fs/promises";
import { join, relative, resolve } from "node:path";

const root = resolve(process.cwd());
const skipDirs = new Set([".git", ".runtime", "node_modules", "work", "data", "assets", "scripts", "tests", "docs", "admin", "features/map-maker/cities"]);
const files = [];
async function walk(dir) {
  for (const entry of await readdir(dir, { withFileTypes: true })) {
    if (skipDirs.has(entry.name)) continue;
    const full = join(dir, entry.name);
    if (entry.isDirectory()) await walk(full);
    else if (entry.name.endsWith(".html")) files.push(full);
  }
}
await walk(root);

let changedFiles = 0;
let changedLinks = 0;
for (const file of files) {
  const html = await readFile(file, "utf8");
  let count = 0;
  const next = html.replace(/href="\/2026-results"([^>]*)>Results<\/a>/g, (_match, attrs) => {
    count += 1;
    return `href="/elections"${attrs}>Results</a>`;
  });
  if (next !== html) {
    await writeFile(file, next);
    changedFiles += 1;
    changedLinks += count;
    console.log(`updated ${relative(root, file)} (${count})`);
  }
}
console.log(`Updated ${changedLinks} Results links in ${changedFiles} files.`);
