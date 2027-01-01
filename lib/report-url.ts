/**
 * The address of a canimcp probe report: a file in the probe's `reports/`
 * folder on GitHub, pinned to a full commit hash so that it keeps resolving to
 * the same file. This is the allowlist for what canimcp ingests.
 */
export const PROBE_REPO = 'schalkneethling/canimcp-probe';

export type ReportUrl = {
  url: string;
  commit: string;
  /** The UTC day in the file name, YYYY-MM-DD. */
  day: string;
};

/** What an accepted URL looks like, for error messages. */
export const describeReportUrl = (day = '<YYYY-MM-DD>') =>
  `https://github.com/${PROBE_REPO}/blob/<full commit hash>/reports/${day}.json`;

export function reportUrlFor(commit: string, day: string): ReportUrl {
  return { url: `https://github.com/${PROBE_REPO}/blob/${commit}/reports/${day}.json`, commit, day };
}

/** null for anything that is not exactly such an address. */
export function parseReportUrl(url: string): ReportUrl | null {
  const [, commit, day] = /\/blob\/([0-9a-f]{40})\/reports\/(\d{4}-\d{2}-\d{2})\.json$/.exec(url) ?? [];
  if (!commit || !day) return null;
  const parsed = reportUrlFor(commit, day);
  // The pattern only finds the two parts. The whole URL has to be the one they give.
  return parsed.url === url ? parsed : null;
}
