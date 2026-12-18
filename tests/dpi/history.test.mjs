import test from "node:test";
import assert from "node:assert/strict";
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  readdirSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { buildDpi, contentHash } from "../../scripts/dpi/build-dpi.mjs";

function writeSnapshot(dir, index) {
  mkdirSync(dir, { recursive: true });
  writeFileSync(join(dir, "index-v2.json"), JSON.stringify(index, null, 2) + "\n");
}

test("prior movement skips dangling, corrupt, legacy, and mismatched snapshots", () => {
  const outDir = mkdtempSync(join(tmpdir(), "fea-dpi-history-"));
  const historyDir = join(outDir, "history");
  mkdirSync(historyDir, { recursive: true });
  try {
    const current = buildDpi({ write: false });
    const currentHash = current.index.contentHash;
    const oldHash = "a".repeat(64);
    const oldDir = join(historyDir, "old-valid");
    writeSnapshot(oldDir, {
      schemaVersion: "fea-dpi-v2",
      contentHash: oldHash,
      builtAt: "2026-12-01T00:00:00.000Z",
      states: [{ id: "NH", livingMargin: 3.5 }],
      districts: [{ id: "NH-01", livingMargin: 1.2 }],
    });

    const corruptDir = join(historyDir, "corrupt");
    mkdirSync(corruptDir, { recursive: true });
    writeFileSync(join(corruptDir, "index-v2.json"), "{not valid json");

    const legacyDir = join(historyDir, "legacy-v1");
    mkdirSync(legacyDir, { recursive: true });
    writeFileSync(join(legacyDir, "index.json"), JSON.stringify({ contentHash: "d".repeat(64) }));

    const mismatchedDir = join(historyDir, "mismatched");
    writeSnapshot(mismatchedDir, {
      schemaVersion: "fea-dpi-v2",
      contentHash: "e".repeat(64),
      builtAt: "2026-12-02T00:00:00.000Z",
      states: [{ id: "NH", livingMargin: 9.9 }],
      districts: [],
    });

    writeFileSync(join(historyDir, "index.json"), JSON.stringify({
      schemaVersion: "fea-dpi-history-v1",
      snapshots: [
        { contentHash: oldHash, builtAt: "2026-12-01T00:00:00.000Z", path: oldDir },
        { contentHash: "b".repeat(64), builtAt: "2026-12-19T00:00:00.000Z", path: join(historyDir, "missing") },
        { contentHash: "c".repeat(64), builtAt: "2026-12-18T00:00:00.000Z", path: corruptDir },
        { contentHash: "d".repeat(64), builtAt: "2026-12-17T00:00:00.000Z", path: legacyDir },
        { contentHash: "f".repeat(64), builtAt: "2026-12-16T00:00:00.000Z", path: mismatchedDir },
        { contentHash: currentHash, builtAt: "2026-12-20T00:00:00.000Z", path: join(historyDir, "current") },
      ],
    }));

    const built = buildDpi({ write: false, outDir, historyDir });
    assert.equal(built.index.priorSnapshot.contentHash, oldHash);
    const nh = built.index.states.find((row) => row.id === "NH");
    assert.equal(nh.priorLivingMargin, 3.5);
    assert.ok(Number.isFinite(nh.shiftSincePrior));
    assert.notEqual(nh.shiftSincePrior, null);
    const nh01 = built.index.districts.find((row) => row.id === "NH-01");
    assert.equal(nh01.priorLivingMargin, 1.2);
  } finally {
    rmSync(outDir, { recursive: true, force: true });
  }
});

test("content hash ignores cross-runtime last-ULP float drift but detects real changes", () => {
  assert.equal(
    contentHash({ margin: 5.51478229987997, nested: [{ weight: 1.2345678901234 }] }),
    contentHash({ margin: 5.514782299879969, nested: [{ weight: 1.2345678901234001 }] }),
  );
  assert.notEqual(
    contentHash({ margin: 5.51478229987997 }),
    contentHash({ margin: 5.514782299881 }),
  );
  assert.equal(contentHash({ value: -0 }), contentHash({ value: 0 }));
});

test("existing history snapshots stay immutable across rebuilds", () => {
  const outDir = mkdtempSync(join(tmpdir(), "fea-dpi-history-immutable-"));
  try {
    const first = buildDpi({ write: true, outDir });
    const ledgerPath = join(outDir, "history", "index.json");
    const beforeLedger = readFileSync(ledgerPath, "utf8");
    const snapshotDir = join(outDir, "history", first.index.contentHash.slice(0, 16));
    const beforeIndex = readFileSync(join(snapshotDir, "index-v2.json"), "utf8");
    const beforeManifest = readFileSync(join(snapshotDir, "manifest.json"), "utf8");

    buildDpi({ write: true, outDir });
    assert.equal(readFileSync(ledgerPath, "utf8"), beforeLedger);
    assert.equal(readFileSync(join(snapshotDir, "index-v2.json"), "utf8"), beforeIndex);
    assert.equal(readFileSync(join(snapshotDir, "manifest.json"), "utf8"), beforeManifest);
  } finally {
    rmSync(outDir, { recursive: true, force: true });
  }
});

test("corrupt history ledger is backed up and rebuilt from snapshot directories", () => {
  const outDir = mkdtempSync(join(tmpdir(), "fea-dpi-history-corrupt-"));
  try {
    const first = buildDpi({ write: true, outDir });
    const ledgerPath = join(outDir, "history", "index.json");
    writeFileSync(ledgerPath, "not-json");

    const rebuilt = buildDpi({ write: true, outDir });
    assert.equal(rebuilt.index.contentHash, first.index.contentHash);
    const entries = readdirSync(join(outDir, "history"));
    const backup = entries.find((name) => name.startsWith("index.json.corrupt-"));
    assert.ok(backup, "expected corrupt ledger backup");
    assert.equal(readFileSync(join(outDir, "history", backup), "utf8"), "not-json");
    const ledger = JSON.parse(readFileSync(ledgerPath, "utf8"));
    assert.ok(ledger.snapshots.some((row) => row.contentHash === first.index.contentHash));
    const snapshotDir = join(outDir, "history", first.index.contentHash.slice(0, 16));
    assert.ok(existsSync(join(snapshotDir, "index-v2.json")));
  } finally {
    rmSync(outDir, { recursive: true, force: true });
  }
});
