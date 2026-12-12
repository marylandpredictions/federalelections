import test from "node:test";
import assert from "node:assert/strict";
import { readFile, access } from "node:fs/promises";
import { join, resolve } from "node:path";
import { spawn } from "node:child_process";
import { once } from "node:events";
import { buildPefPublicBundle } from "../../scripts/pef/read-public.mjs";

const root = resolve(import.meta.dirname, "../..");

test("PEF public pages and config exist", async () => {
  for (const file of [
    "features/presidential-entry-forecast.html",
    "features/presidential-entry-forecast-methodology.html",
    "assets/pef.js",
    "assets/pef.css",
    "data/pef/config.json",
    "data/pef/historical/announcements-verified.json",
    "data/pef/candidates/2028-seed.json",
    "scripts/pef/pef/model/hazard.py",
    "scripts/pef/pef/nlp/pipeline.py",
  ]) {
    await access(join(root, file));
  }
});

test("Homepage does not surface Presidential Entry Forecast while hidden", async () => {
  const html = await readFile(join(root, "index.html"), "utf8");
  assert.doesNotMatch(html, /href="\/presidential-entry-forecast"/);
});

test("Historical announcement dataset has source-cited rows and explicit gaps", async () => {
  const data = JSON.parse(
    await readFile(join(root, "data/pef/historical/announcements-verified.json"), "utf8"),
  );
  assert.ok(data.announcements.length >= 100);
  assert.equal(data.summaryStatsFromSources.fullCorpusImported, false);
  assert.ok(data.gaps.length);
  assert.ok(data.announcements.every((row) => row.announced && row.sourceIds?.length));
});

test("PEF public bundle reads without throwing when forecast is absent", async () => {
  const bundle = await buildPefPublicBundle(root);
  assert.equal(bundle.ok, true);
  assert.ok(Array.isArray(bundle.candidates));
});

test("Server exposes PEF routes", async (t) => {
  const port = 19110 + Math.floor(Math.random() * 200);
  const child = spawn(process.execPath, ["server.mjs"], {
    cwd: root,
    env: {
      ...process.env,
      PORT: String(port),
      ADMIN_SECRET: "local-test-only",
      RESULTS_MODE: "legacy-primary",
      GITHUB_TOKEN: "",
      GH_TOKEN: "",
    },
    stdio: ["ignore", "pipe", "pipe"],
  });
  t.after(async () => {
    if (child.exitCode === null) {
      const exited = once(child, "exit");
      child.kill();
      await exited;
    }
  });
  let ready = "";
  child.stdout.on("data", (chunk) => {
    ready += chunk.toString();
  });
  child.stderr.on("data", (chunk) => {
    ready += chunk.toString();
  });
  const start = Date.now();
  while (!/running on port/.test(ready) && Date.now() - start < 60000) {
    await new Promise((resolveWait) => setTimeout(resolveWait, 200));
  }
  assert.match(ready, /running on port/);
  const page = await fetch(`http://127.0.0.1:${port}/presidential-entry-forecast`);
  assert.equal(page.status, 200);
  const pageHtml = await page.text();
  assert.match(pageHtml, /When will the next presidential candidate announce/);
  assert.match(pageHtml, /At a glance/);
  assert.match(pageHtml, /When could it happen/);
  assert.match(pageHtml, /Who might announce next/);
  assert.match(pageHtml, /Data and research status/);
  assert.match(pageHtml, /pef-tooltip/);
  assert.match(pageHtml, /polling-538/);
  assert.match(pageHtml, /data-pef-range/);
  assert.doesNotMatch(pageHtml, /How the model works/);
  assert.doesNotMatch(pageHtml, /Live Brier score/);
  const api = await fetch(`http://127.0.0.1:${port}/api/pef/status`);
  assert.equal(api.status, 200);
  const body = await api.json();
  assert.equal(body.ok, true);
  const events = await fetch(`http://127.0.0.1:${port}/api/pef/events`);
  assert.equal(events.status, 200);
  const ops = await fetch(`http://127.0.0.1:${port}/api/pef/ops`);
  assert.equal(ops.status, 200);
  const opsBody = await ops.json();
  assert.equal(opsBody.ok, true);
  const history = await fetch(`http://127.0.0.1:${port}/api/pef/history?detail=1`);
  assert.equal(history.status, 200);
  const cand = await fetch(`http://127.0.0.1:${port}/api/pef/candidate/jd-vance`);
  assert.equal(cand.status, 200);
  const candPage = await fetch(`http://127.0.0.1:${port}/presidential-entry-forecast/candidate/jd-vance`);
  assert.equal(candPage.status, 200);
});
