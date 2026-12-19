// One-time helper to fetch verified Wikimedia portrait thumbnails for the
// Chicago 2027 mayoral page. Only candidates with a Wikipedia article are used.
// Existing files are kept. Requires network access.
import { readFile, writeFile, mkdir, access } from "node:fs/promises";
import { join, resolve } from "node:path";

const root = resolve(process.cwd());
const dataPath = join(root, "data/elections/chicago-mayor-2027.json");
const data = JSON.parse(await readFile(dataPath, "utf8"));
const outDir = join(root, "assets/img/candidates/chicago-2027");
await mkdir(outDir, { recursive: true });

const headers = { "User-Agent": "FederalElectionsAnalysis/1.0 (election page portraits; contact: federalelectionsanalysis@gmail.com)" };
const credits = {};
for (const candidate of data.candidates) {
  if (!candidate.wikipedia || !candidate.photo) continue;
  const filePath = join(root, candidate.photo.replace(/^\//, ""));
  try {
    await access(filePath);
    console.log("exists", candidate.slug);
    continue;
  } catch {}
  const api = `https://en.wikipedia.org/w/api.php?action=query&format=json&prop=pageimages&piprop=thumbnail|name&pithumbsize=480&titles=${encodeURIComponent(candidate.wikipedia)}`;
  const response = await fetch(api, { headers });
  if (!response.ok) { console.warn("api failed", candidate.slug, response.status); continue; }
  const payload = await response.json();
  const page = Object.values(payload.query?.pages || {})[0];
  const source = page?.thumbnail?.source;
  if (!source) { console.warn("no thumbnail", candidate.slug); continue; }
  const image = await fetch(source, { headers });
  if (!image.ok) { console.warn("image failed", candidate.slug, image.status); continue; }
  const type = image.headers.get("content-type") || "image/jpeg";
  const ext = type.includes("png") ? "png" : type.includes("webp") ? "webp" : "jpg";
  const target = candidate.photo.replace(/^\.?\/?assets\//, "assets/").replace(/\.jpg$/, `.${ext}`);
  await writeFile(join(root, target), Buffer.from(await image.arrayBuffer()));
  candidate.photo = `/${target}`;
  credits[candidate.slug] = {
    page: `https://en.wikipedia.org/wiki/${encodeURIComponent(candidate.wikipedia.replace(/ /g, "_"))}`,
    file: page?.pageimage || null,
  };
  console.log("saved", target);
}
if (Object.keys(credits).length) {
  data.portraitCredits = {
    note: "Candidate portraits are Wikimedia Commons images shown via their Wikipedia article thumbnails. Follow the linked article page for the image license and author.",
    byCandidate: credits,
  };
  await writeFile(dataPath, JSON.stringify(data, null, 2) + "\n");
}
