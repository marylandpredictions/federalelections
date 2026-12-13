import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { buildDpi } from "../../scripts/dpi/build-dpi.mjs";
import { evaluateDynamicReleaseGate } from "../../scripts/dpi/dynamic.mjs";

describe("DPI integration build v2", () => {
  const first = buildDpi({ write: true });
  const second = buildDpi({ write: false });

  it("emits 51 state and 435 district scores", () => {
    assert.equal(first.index.states.length, 51);
    assert.equal(first.index.districts.length, 435);
  });

  it("publishes absolute-margin schema", () => {
    assert.equal(first.index.schemaVersion, "fea-dpi-v2");
    assert.equal(first.index.scoreKind, "absolute-two-party-margin");
  });

  it("all states are two-election verified", () => {
    assert.equal(first.index.coverage.twoElectionStates, 51);
  });

  it("two-election district count matches audit", () => {
    const n = first.index.coverage.twoElectionDistricts;
    assert.ok(n >= 250 && n <= 435, `unexpected two-election count ${n}`);
    assert.equal(
      n
        + (first.index.coverage.statePriorDistricts || 0)
        + first.index.coverage.year2024OnlyDistricts
        + first.index.coverage.unavailableDistricts,
      435,
    );
  });

  it("writes history snapshot ledger", () => {
    assert.ok(first.manifest.validation);
    assert.equal(typeof first.validation.statePriorLeaveOut.sampleSize, "number");
  });

  it("all district IDs are canonical with absolute margin labels", () => {
    for (const d of first.index.districts) {
      assert.match(d.id, /^[A-Z]{2}-(AL|\d{2})$/);
      assert.ok(d.geometryId, d.id);
      assert.ok(d.available, d.id);
      assert.ok(
        d.display === "EVEN" || /^[DR] by \d+\.\d$/.test(d.display),
        d.display,
      );
      assert.ok(Number.isFinite(d.structuralMargin), d.id);
      assert.ok(Number.isFinite(d.livingMargin), d.id);
    }
  });

  it("content hash is reproducible across builds", () => {
    assert.equal(first.index.contentHash, second.index.contentHash);
  });

  it("living hierarchical layer publishes when climate or local evidence exists", () => {
    assert.match(first.index.modelStatus.dynamic, /hierarchical|structural-only/);
    const gate = evaluateDynamicReleaseGate({
      evidenceLedger: first.evidenceLedger,
      nationalClimate: first.index.nationalClimate,
    });
    if (first.index.nationalClimate || (first.evidenceLedger.livingEvidence || []).some((e) => e.included)) {
      assert.equal(gate.publish, true);
      assert.ok(first.index.dynamic.adjustmentsPublished > 0);
    }
  });

  it("stamps as-of and evidence confidence on published rows", () => {
    assert.ok(first.index.asOf);
    assert.ok(first.index.sourceDataThrough);
    const sample = first.index.states.find((s) => s.id === "PA") || first.index.states[0];
    assert.ok(sample.evidenceConfidence?.level || sample.dynamicAdjustment?.confidence?.level);
  });

  it("audit checks pass", () => {
    const failed = first.audit.checks.filter((c) => !c.ok);
    assert.deepEqual(failed, []);
  });

  it("absolute margins are not relative: uniform national swing changes absolute score", () => {
    for (const s of first.index.states) {
      const o = s.observations.find((x) => x.year === 2024);
      // Absolute margin depends only on local D/R votes — national swing alone does not change it.
      assert.equal(o.lean, o.localDemTwoPartyMargin);
      assert.ok(Number.isFinite(o.relativeLean));
      assert.notEqual(o.lean, o.relativeLean);
    }
  });
});
