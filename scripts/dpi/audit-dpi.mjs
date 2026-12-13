#!/usr/bin/env node
/**
 * Coverage / consistency / provenance diagnostics for FEA DPI.
 * Reads built artifacts when present; otherwise runs a fresh build in-memory.
 */
import { readFileSync, existsSync } from "node:fs";
import { resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { buildDpi } from "./build-dpi.mjs";

const ROOT = resolve(import.meta.dirname, "../..");

function loadOrBuild() {
  const auditPath = resolve(ROOT, "data/dpi/audit-v2.json");
  const indexPath = resolve(ROOT, "data/dpi/index-v2.json");
  if (existsSync(auditPath) && existsSync(indexPath)) {
    return {
      audit: JSON.parse(readFileSync(auditPath, "utf8")),
      index: JSON.parse(readFileSync(indexPath, "utf8")),
      fromDisk: true,
    };
  }
  const built = buildDpi({ write: false });
  return { audit: built.audit, index: built.index, fromDisk: false };
}

export function runDpiAudit() {
  const { audit, index, fromDisk } = loadOrBuild();
  const failed = (audit.checks || []).filter((c) => !c.ok);
  const report = {
    fromDisk,
    contentHash: index.contentHash,
    coverage: index.coverage,
    modelStatus: index.modelStatus,
    checksPassed: (audit.checks || []).length - failed.length,
    checksTotal: (audit.checks || []).length,
    failed,
    missing2020Count: (audit.missing2020DistrictIds || []).length,
    dynamicGate: audit.dynamicGate,
  };
  return report;
}

const isMain = process.argv[1] && fileURLToPath(import.meta.url) === resolve(process.argv[1]);
if (isMain) {
  const report = runDpiAudit();
  console.log(JSON.stringify(report, null, 2));
  if (report.failed.length) process.exitCode = 1;
}
