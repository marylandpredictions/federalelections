// Last-known-good source rows stored alongside a published polling dataset.
import { existsSync, readFileSync } from 'node:fs';

export function loadPublishedSourceReport(filePath, source) {
  if (!filePath || !existsSync(filePath)) return null;
  try {
    const data = JSON.parse(readFileSync(filePath, 'utf8'));
    const report = (data?.sources || []).find((item) => item?.source === source);
    if (!report || !Array.isArray(report.polls) || !report.polls.length) return null;
    return report;
  } catch {
    return null;
  }
}
