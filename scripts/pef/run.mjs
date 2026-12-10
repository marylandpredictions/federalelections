#!/usr/bin/env node
/** Thin Node launcher for the Python PEF CLI. */
import { spawnSync } from "node:child_process";
import { fileURLToPath } from "node:url";
import { dirname, join } from "node:path";

const root = join(dirname(fileURLToPath(import.meta.url)));
const args = process.argv.slice(2);
const python = process.env.PYTHON || process.env.PEF_PYTHON || "python";
const result = spawnSync(python, ["-m", "pef", ...args], {
  cwd: root,
  stdio: "inherit",
  env: { ...process.env, PYTHONPATH: root },
});
process.exit(result.status ?? 1);
