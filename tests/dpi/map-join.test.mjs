import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { gunzipSync } from "node:zlib";
import { resolve } from "node:path";
import { feature } from "topojson-client";

const ROOT = resolve(import.meta.dirname, "../..");

describe("DPI map geometry join", () => {
  it("all 435 district scores join house topology properties.id", () => {
    const index = JSON.parse(readFileSync(resolve(ROOT, "data/dpi/index-v2.json"), "utf8"));
    const manifest = JSON.parse(readFileSync(resolve(ROOT, "data/results/map-assets.json"), "utf8"));
    const gz = readFileSync(resolve(ROOT, manifest.house));
    const topo = JSON.parse(gunzipSync(gz).toString("utf8"));
    const feats = feature(topo, topo.objects.districts || Object.values(topo.objects)[0]).features;
    const geoIds = new Set(feats.map((f) => f.properties.id));
    assert.equal(geoIds.size, 435);
    for (const d of index.districts) {
      assert.ok(geoIds.has(d.id), `missing geometry for ${d.id}`);
    }
  });
});
