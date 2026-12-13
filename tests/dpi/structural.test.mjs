import { describe, it } from "node:test";
import assert from "node:assert/strict";
import {
  twoPartyDemShare,
  twoPartyMargin,
  relativeLean,
  baselineTwoElection,
  formatDpiLabel,
  roundToTenths,
  buildYearObservation,
  buildStructuralScore,
  WEIGHT_2024,
  WEIGHT_2020,
  SCHEMA_VERSION,
  METHODOLOGY_VERSION,
} from "../../scripts/dpi/structural.mjs";
import { canonicalizeDistrictId, canonicalizeStateId } from "../../scripts/dpi/geography.mjs";
import {
  blendLivingMargin,
  localEvidenceWeight,
  evidenceConfidence,
  FORWARD_LOCAL_SHARE_CAP,
} from "../../scripts/dpi/dynamic.mjs";
import {
  impliedMarginFromProb,
  expectedMarginFromMovLadder,
} from "../../scripts/dpi/kalshi-forward.mjs";

describe("DPI structural math v2 absolute margin", () => {
  it("exposes fea-dpi-v2 schema", () => {
    assert.equal(SCHEMA_VERSION, "fea-dpi-v2");
    assert.equal(METHODOLOGY_VERSION, "2.0.0");
  });

  it("55/45 two-party => D by 10.0 absolute margin", () => {
    assert.equal(twoPartyMargin(55, 45), 10);
    assert.equal(formatDpiLabel(10), "D by 10.0");
  });

  it("45/55 two-party => R by 10.0 absolute margin", () => {
    assert.equal(twoPartyMargin(45, 55), -10);
    assert.equal(formatDpiLabel(-10), "R by 10.0");
  });

  it("two-party share excludes third parties", () => {
    assert.equal(twoPartyDemShare(550, 450), 55);
    assert.equal(twoPartyMargin(550, 450), 10);
  });

  it("published observation uses absolute margin, not relative lean", () => {
    const o = buildYearObservation({
      year: 2024, demVotes: 55, repVotes: 45, nationalShare: 52, nationalMargin: 4, sourcePath: "x",
    });
    assert.equal(o.lean, 10);
    assert.equal(o.localDemTwoPartyMargin, 10);
    assert.equal(roundToTenths(o.relativeLean), 3);
    assert.equal(formatDpiLabel(o.lean), "D by 10.0");
  });

  it("relative lean helper remains available for diagnostics", () => {
    assert.equal(formatDpiLabel(relativeLean(55, 50)), "D by 5.0");
  });

  it("75/25 two-election weighting", () => {
    const lean = baselineTwoElection(8, -4);
    assert.equal(lean, 0.75 * 8 + 0.25 * -4);
    assert.equal(WEIGHT_2024, 0.75);
    assert.equal(WEIGHT_2020, 0.25);
  });

  it("missing 2020 yields labeled 2024-only tier on absolute margin", () => {
    const o2024 = buildYearObservation({
      year: 2024, demVotes: 60, repVotes: 40, nationalShare: 50, sourcePath: "x",
    });
    const score = buildStructuralScore({
      id: "XX-01", scope: "district", name: "Test", observations: [o2024],
    });
    assert.equal(score.tier, "2024-only");
    assert.equal(score.weights["2024"], 1);
    assert.equal(score.lean, 20);
    assert.equal(score.display, "D by 20.0");
  });

  it("missing 2020 with state lean uses 2024-plus-state-2020 tier", () => {
    const o2024 = buildYearObservation({
      year: 2024, demVotes: 60, repVotes: 40, nationalShare: 50, sourcePath: "x",
    });
    const score = buildStructuralScore({
      id: "XX-01",
      scope: "district",
      name: "Test",
      observations: [o2024],
      stateLean2020: -4,
    });
    assert.equal(score.tier, "2024-plus-state-2020");
    assert.equal(score.lean, 0.75 * 20 + 0.25 * -4);
    assert.equal(score.weights["state-2020"], 0.25);
  });

  it("EVEN when rounds to 0.0", () => {
    assert.equal(formatDpiLabel(0.04), "EVEN");
    assert.equal(formatDpiLabel(-0.04), "EVEN");
    assert.equal(formatDpiLabel(0), "EVEN");
    assert.equal(formatDpiLabel(0.06), "D by 0.1");
  });

  it("rejects zero denominator", () => {
    assert.throws(() => twoPartyDemShare(0, 0));
    assert.throws(() => twoPartyMargin(0, 0));
  });

  it("rejects negative votes", () => {
    assert.throws(() => twoPartyDemShare(-1, 10));
    assert.throws(() => twoPartyMargin(-1, 10));
  });
});

describe("DPI living hierarchical blend", () => {
  it("with no local evidence, national climate only fills at base weight", () => {
    const out = blendLivingMargin({
      structuralMargin: -10,
      localWeight: 0,
      localImplied: null,
      nationalMargin: 4,
      nationalBaseWeight: 0.18,
      maxNonStructural: 0.35,
    });
    assert.equal(out.weights.local, 0);
    assert.ok(out.weights.national > 0);
    assert.ok(out.weights.structural > 0.6);
    assert.ok(out.livingMargin > -10);
    assert.ok(out.livingMargin < 4);
  });

  it("local evidence reduces national fill-in weight", () => {
    const thin = blendLivingMargin({
      structuralMargin: -10,
      localWeight: 0,
      nationalMargin: 5,
    });
    const thick = blendLivingMargin({
      structuralMargin: -10,
      localWeight: 0.3,
      localImplied: -2,
      nationalMargin: 5,
    });
    assert.ok(thick.weights.national < thin.weights.national);
    assert.ok(thick.weights.local > 0);
  });

  it("living equals structural when no living signals", () => {
    const out = blendLivingMargin({ structuralMargin: -6.5 });
    assert.equal(out.livingMargin, -6.5);
    assert.equal(out.weights.structural, 1);
    assert.equal(out.weights.local, 0);
    assert.equal(out.weights.national, 0);
  });

  it("localEvidenceWeight returns 0 without rows", () => {
    const out = localEvidenceWeight([]);
    assert.equal(out.weight, 0);
    assert.equal(out.impliedMargin, null);
  });

  it("caps forward Kalshi share inside the local bucket when hard signals exist", () => {
    const asOf = "2026-11-10";
    const hard = {
      kind: "house-2026-pv-state",
      impliedMargin: 8,
      date: "2026-11-05",
      coverageScore: 0.95,
      weightBoost: 1.4,
      sourcePath: "data/live-results.json",
    };
    const forward = {
      kind: "kalshi-forward",
      impliedMargin: -4,
      date: "2026-11-08",
      coverageScore: 0.9,
      weightBoost: 5,
      sourcePath: "data/results/kalshi-forward-markets.json",
    };
    const out = localEvidenceWeight([hard, forward], { asOf });
    assert.ok(out.forwardShare <= FORWARD_LOCAL_SHARE_CAP + 1e-9, `forwardShare=${out.forwardShare}`);
    assert.ok(out.kinds.includes("house-2026-pv-state"));
    assert.ok(out.kinds.includes("kalshi-forward"));
  });

  it("labels evidence confidence from local vs climate weight", () => {
    assert.equal(
      evidenceConfidence({
        localWeight: 0.22,
        nationalWeight: 0.05,
        kinds: ["house-2026-pv-state"],
      }).level,
      "thick-local",
    );
    assert.equal(
      evidenceConfidence({
        localWeight: 0.1,
        nationalWeight: 0.12,
        kinds: ["kalshi-market"],
      }).level,
      "thin-local",
    );
    assert.equal(
      evidenceConfidence({
        localWeight: 0,
        nationalWeight: 0.15,
        kinds: [],
      }).level,
      "climate-only",
    );
  });
});

describe("Kalshi margin helpers", () => {
  it("uses logit projectedMargin, not raw percent points", () => {
    const m = impliedMarginFromProb(0.34, 10);
    assert.ok(m < -3 && m > -6, `expected modest R lean from 34% Dem, got ${m}`);
    assert.notEqual(Math.round(m), Math.round((0.34 - 0.5) * 100));
  });

  it("estimates expected margin from MOV greater-or-equal ladder", () => {
    const markets = [
      { floor_strike: 3, last_price_dollars: 0.8, status: "active" },
      { floor_strike: 6, last_price_dollars: 0.55, status: "active" },
      { floor_strike: 9, last_price_dollars: 0.3, status: "active" },
      { floor_strike: 12, last_price_dollars: 0.12, status: "active" },
    ];
    const exp = expectedMarginFromMovLadder(markets, { sign: 1 });
    assert.ok(Number.isFinite(exp) && exp > 5 && exp < 12, `got ${exp}`);
  });
});

describe("DPI 2026 living evidence coverage", () => {
  it("publishes House PV, Senate/governor, and special-runoff living rows", async () => {
    const { buildEvidenceLedger } = await import("../../scripts/dpi/evidence.mjs");
    const { loadDpiInputs } = await import("../../scripts/dpi/inputs.mjs");
    const inputs = loadDpiInputs();
    const ledger = buildEvidenceLedger(inputs);
    const living = ledger.livingEvidence || [];
    const statePv = living.filter((e) => e.kind === "house-2026-pv-state");
    assert.ok(statePv.length >= 45, `expected statewide House PV rows, got ${statePv.length}`);
    for (const row of statePv) {
      assert.equal(row.scope, "state");
      assert.match(row.jurisdictionId, /^[A-Z]{2}$/);
      assert.equal(row.included, true);
      assert.ok(Number.isFinite(row.impliedMargin));
    }
    const ca = statePv.find((r) => r.jurisdictionId === "CA");
    assert.ok(ca);
    assert.ok(ca.impliedMargin > 20, "CA House PV should be strongly Democratic");

    const senate = living.filter((e) => e.kind === "senate-2026-state");
    const governor = living.filter((e) => e.kind === "governor-2026-state");
    assert.ok(senate.length + governor.length >= 1, "expected at least one statewide Senate/gov living row");

    const specials = living.filter((e) => e.kind === "special-runoff");
    assert.ok(specials.length >= 1, "expected LA (or similar) special/runoff living rows");
    for (const row of specials) {
      assert.equal(row.scope, "district");
      assert.ok(Number.isFinite(row.impliedMargin));
    }
  });
});

describe("DPI geography IDs", () => {
  it("normalizes district codes", () => {
    assert.equal(canonicalizeDistrictId("il-8"), "IL-08");
    assert.equal(canonicalizeDistrictId("IL-08"), "IL-08");
    assert.equal(canonicalizeDistrictId("AK-AL"), "AK-AL");
    assert.equal(canonicalizeDistrictId("akal"), "AK-AL");
    assert.equal(canonicalizeDistrictId("house-CA-1"), "CA-01");
  });

  it("normalizes state codes", () => {
    assert.equal(canonicalizeStateId("il"), "IL");
    assert.equal(canonicalizeStateId("17"), "IL");
    assert.equal(canonicalizeStateId("District of Columbia"), "DC");
  });
});
