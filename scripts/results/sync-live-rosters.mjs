import { readFileSync, writeFileSync, renameSync, unlinkSync, existsSync } from "node:fs";
import { join } from "node:path";

const root = process.cwd();
const read = (p) => JSON.parse(readFileSync(join(root, p), "utf8"));
const write = (p, data) => {
  const target = join(root, p);
  const temp = target + `.tmp-${process.pid}`;
  writeFileSync(temp, JSON.stringify(data, null, 2) + "\n");
  try {
    renameSync(temp, target);
  } catch {
    writeFileSync(target, JSON.stringify(data, null, 2) + "\n");
    if (existsSync(temp)) unlinkSync(temp);
  }
};
const catalogue = read("data/election-night-races.json");
const live = read("data/live-results.json");
const party = (c) => String(c.partyCode || c.party || "").toUpperCase();

function mergeCandidates(source, liveCandidates = []) {
  const byName = new Map(liveCandidates.map((c) => [c.name, c]));
  return source.map((candidate) => {
    const prior = byName.get(candidate.name);
    return {
      ...candidate,
      votes: Number.isFinite(prior?.votes) ? prior.votes : candidate.votes || 0,
      percent: prior?.percent ?? candidate.percent ?? null,
      isWinner: prior?.isWinner ?? candidate.isWinner ?? false,
      winner: prior?.winner ?? candidate.winner ?? false,
    };
  });
}

let details = 0;
for (const race of catalogue.races) {
  const path = `data/live-results-races/${race.id}.json`;
  const detail = read(path);
  const next = {
    ...detail,
    candidates: mergeCandidates(race.candidates, detail.candidates),
  };
  if (JSON.stringify(next.candidates) !== JSON.stringify(detail.candidates)) {
    write(path, next);
    details += 1;
  }
}

let summaries = 0;
for (const group of live.groups || []) {
  for (const race of group.races || []) {
    const source = catalogue.races.find((row) => row.id === race.id);
    if (!source) continue;
    const next = mergeCandidates(source.candidates, race.candidates);
    const signature = (rows) => JSON.stringify(rows.map((c) => [c.name, party(c)]).sort((a, b) => a[0].localeCompare(b[0])));
    if (signature(next) !== signature(race.candidates)) {
      race.candidates = next;
      summaries += 1;
    }
  }
}
write("data/live-results.json", live);
console.log(JSON.stringify({ details, summaries, races: catalogue.races.length }));
