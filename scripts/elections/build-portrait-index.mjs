// Builds a compact portrait lookup for collection pages.
// Sources: provider headshot URLs already stored in race detail files and
// FEA's local candidate images in assets/img/candidates/live-results.
import { readFile, writeFile, readdir, access } from "node:fs/promises";
import { join, resolve } from "node:path";

const root = resolve(process.cwd());
const detailDir = join(root, "data/live-results-races");
const liveResults = JSON.parse(await readFile(join(root, "data/live-results.json"), "utf8"));
const localDir = join(root, "assets/img/candidates/live-results");
const localFiles = new Set(await readdir(localDir).catch(() => []));

const slugifyName = (value) =>
  String(value || "")
    .normalize("NFD")
    .replace(/[\u0300-\u036f]/g, "")
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-+|-+$/g, "");

const fromDetail = new Map();
for (const file of await readdir(detailDir).catch(() => [])) {
  if (!file.endsWith(".json")) continue;
  let detail;
  try {
    detail = JSON.parse(await readFile(join(detailDir, file), "utf8"));
  } catch {
    continue;
  }
  if (!detail?.id || !/^(?:house|senate|governor)-[A-Z]{2}/.test(detail.id)) continue;
  for (const candidate of detail.candidates || []) {
    const url = candidate.headshotUrl || "";
    if (!url || /candidate_fallback/i.test(url)) continue;
    if (!fromDetail.has(detail.id)) fromDetail.set(detail.id, new Map());
    fromDetail.get(detail.id).set(candidate.name, url);
  }
}

const index = {};
for (const group of liveResults.groups || []) {
  for (const race of group.races || []) {
    const photos = {};
    for (const candidate of race.candidates || []) {
      if (candidate.writeIn) continue;
      const slug = slugifyName(candidate.name);
      const localFile = `${slug}.webp`;
      const detailUrl = fromDetail.get(race.id)?.get(candidate.name);
      if (detailUrl) photos[candidate.name] = detailUrl;
      else if (localFiles.has(localFile)) photos[candidate.name] = `/assets/img/candidates/live-results/${localFile}`;
    }
    if (Object.keys(photos).length) index[race.id] = photos;
  }
}

await writeFile(
  join(root, "data/elections/candidate-portraits.json"),
  JSON.stringify({ generatedAt: new Date().toISOString(), source: "data/live-results-races and assets/img/candidates/live-results", races: index }, null, 2) + "\n"
);
const raceCount = Object.keys(index).length;
const photoCount = Object.values(index).reduce((sum, entry) => sum + Object.keys(entry).length, 0);
console.log(`Wrote portrait index: ${raceCount} races, ${photoCount} candidate portraits`);
