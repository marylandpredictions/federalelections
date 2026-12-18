// Cache-Control policy for static assets and published JSON files.
export function staticCacheControl({ fileExt = "", isCacheable = false, precompressed = false, filePath = "", searchParams } = {}) {
  const hasVersion = Boolean(searchParams?.has?.("v"));
  const contentHashed = /\.[a-f0-9]{12}\.json(?:\.gz)?$/.test(String(filePath || ""));
  if (hasVersion && (isCacheable || precompressed)) {
    return "public, max-age=31536000, immutable";
  }
  if (contentHashed && (precompressed || fileExt === ".json")) {
    return "public, max-age=31536000, immutable";
  }
  if (fileExt === ".html") return "public, max-age=60";
  if (fileExt === ".json") return "public, max-age=60, must-revalidate";
  return null;
}
