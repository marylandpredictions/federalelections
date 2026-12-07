import test from "node:test";
import assert from "node:assert/strict";
import { createRequire } from "node:module";
import { readFile, mkdtemp, mkdir, cp, writeFile, rm, readdir } from "node:fs/promises";
import { join, resolve } from "node:path";
import { tmpdir } from "node:os";
import { spawn } from "node:child_process";
import { once } from "node:events";

const require = createRequire(import.meta.url);
const routes = require("../../assets/race-results.js");
const repository = resolve(import.meta.dirname, "../..");

test("Race routes accept only board race ids and keep the view in the URL", () => {
  assert.equal(routes.raceIdFromPath("/2026-results/senate-NE"), "senate-NE");
  assert.equal(routes.raceIdFromPath("/2026-results/house-AK-AL/"), "house-AK-AL");
  assert.equal(routes.raceIdFromPath("/2026-results/governor-NY"), "governor-NY");
  for (const path of ["/2026-results", "/2026-results/", "/2026-results/bogus", "/2026-results/senate-ne", "/2026-results/house-NE-123", "/2026-results/..%2Fsenate-NE", "/result"])
    assert.equal(routes.raceIdFromPath(path), "", path);
  assert.equal(routes.raceUrl("senate-NE"), "/2026-results/senate-NE");
  assert.equal(routes.raceUrl("senate-ME", { tab: "trends", county: "23005", lens: "" }), "/2026-results/senate-ME?tab=trends&county=23005");
  assert.equal(routes.officeUrl("governor"), "/2026-results?office=governor");
  assert.equal(routes.officeUrl("mayor"), "/2026-results");
});

test("Race pages link to neighbouring races in state and district order", () => {
  const races = [
    { id: "house-NE-3", state: "NE", district: 3 },
    { id: "house-NE-1", state: "NE", district: 1 },
    { id: "house-AK-AL", state: "AK", district: "AL" },
    { id: "house-NE-2", state: "NE", district: 2 },
  ];
  const around = routes.siblingRaces(races, "house-NE-2");
  assert.equal(around.previous.id, "house-NE-1");
  assert.equal(around.next.id, "house-NE-3");
  assert.equal(routes.siblingRaces(races, "house-AK-AL").previous, null);
  assert.deepEqual(routes.siblingRaces(races, "house-ZZ-1"), { previous: null, next: null });
});

test("Race page markup carries the dedicated layout and no appearance presets", async () => {
  const html = await readFile(join(repository, "race-results.html"), "utf8");
  assert.match(html, /<base href="\/">/);
  assert.match(html, /<body class="results-board has-site-header race-page">/);
  for (const id of ["race-results-card", "election-map", "race-county-section", "focused-race-panel", "race-page-title", "race-share"])
    assert.match(html, new RegExp(`id="${id}"`), id);
  assert.ok(html.indexOf('id="race-results-card"') < html.indexOf('id="election-map"'));
  assert.ok(html.indexOf('id="election-map"') < html.indexOf('id="race-county-section"'));
  assert.ok(html.indexOf('id="race-county-section"') < html.indexOf('id="focused-race-panel"'));
  assert.doesNotMatch(html, /desk-appearance|data-desk-appearance/);
  assert.ok(html.indexOf("race-results.js") < html.indexOf("election-night.js"));
  for (const file of ["results.html", "election-night.html"])
    assert.doesNotMatch(await readFile(join(repository, file), "utf8"), /desk-appearance\.js|data-desk-appearance/, file);
  const links = (await readFile(join(repository, "assets/home-results.js"), "utf8")) + (await readFile(join(repository, "assets/incoming-congress.js"), "utf8"));
  assert.doesNotMatch(links, /\/result\?|result\.html/);
});

test("Server serves race pages, 404s unknown slugs and redirects legacy result links", async (t) => {
  const root = await mkdtemp(join(tmpdir(), "fea-race-pages-"));
  await mkdir(join(root, "data"));
  await mkdir(join(root, "assets"));
  await cp(join(repository, "server.mjs"), join(root, "server.mjs"));
  await cp(join(repository, "assets/candidate-order.js"), join(root, "assets/candidate-order.js"));
  await cp(join(repository, "scripts"), join(root, "scripts"), { recursive: true, filter: (src) => !/[\\/]scripts[\\/]dpi([\\/]|$)/.test(src) });
  for (const file of (await readdir(repository)).filter((name) => name.endsWith(".html")))
    await cp(join(repository, file), join(root, file));
  await writeFile(join(root, "data/election-night-races.json"), JSON.stringify({ races: [{ id: "senate-NE", type: "senate", state: "NE", electionDate: "2026-11-03", candidates: [] }] }));
  await writeFile(join(root, "data/result-calls.json"), JSON.stringify({ races: {} }));
  await writeFile(join(root, "data/results-provider.json"), JSON.stringify({ sources: [] }));
  const port = 18000 + Math.floor(Math.random() * 20000);
  const child = spawn(process.execPath, ["server.mjs"], {
    cwd: root,
    env: { ...process.env, PORT: String(port), ADMIN_SECRET: "local-test-only", GITHUB_TOKEN: "", GH_TOKEN: "", GITHUB_REPOSITORY: "", RESULTS_MODE: "" },
    stdio: ["ignore", "pipe", "pipe"],
  });
  t.after(async () => {
    if (child.exitCode === null) {
      const exited = once(child, "exit");
      child.kill();
      await exited;
    }
    await rm(root, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });
  });
  let stderr = "";
  child.stderr.on("data", (b) => { stderr += b; });
  await new Promise((resolveStart, reject) => {
    const timeout = setTimeout(() => reject(Error("server startup timeout")), 15000);
    child.stdout.on("data", (b) => { if (String(b).includes("server running")) { clearTimeout(timeout); resolveStart(); } });
    child.on("exit", (code) => { clearTimeout(timeout); reject(Error(`server exited ${code}: ${stderr.slice(-600)}`)); });
  });
  const base = `http://localhost:${port}`;
  for (const route of ["/2026-results/senate-NE", "/2026-results/house-AK-AL/"]) {
    const response = await fetch(base + route);
    assert.equal(response.status, 200, route);
    assert.match(await response.text(), /race-page/, route);
  }
  for (const route of ["/2026-results/bogus", "/2026-results/senate-ne", "/2026-results/senate-NE/extra"])
    assert.equal((await fetch(base + route)).status, 404, route);
  const redirects = {
    "/result?race=senate-TX&tab=trends": "/2026-results/senate-TX?tab=trends",
    "/result.html?id=house-NE-2": "/2026-results/house-NE-2",
    "/race-results.html?race=governor-NY": "/2026-results/governor-NY",
    "/2026-results?race=senate-ME&county=23005": "/2026-results/senate-ME?county=23005",
    "/result": "/2026-results",
    "/result?race=../admin": "/2026-results",
  };
  for (const [from, to] of Object.entries(redirects)) {
    const response = await fetch(base + from, { redirect: "manual" });
    assert.equal(response.status, 302, from);
    assert.equal(response.headers.get("location"), to, from);
  }
  assert.equal((await fetch(base + "/2026-results?office=house", { redirect: "manual" })).status, 200);
});
