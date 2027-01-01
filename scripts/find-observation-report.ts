/**
 * Finds the probe report that .github/workflows/ingest-observations.yml
 * ingests, and downloads it. See docs/observation-format.md.
 *
 * Started by hand, it takes the report whose URL the maintainer gave. On the
 * schedule, it takes the newest report on the probe's main branch, unless a
 * pull request already offered it.
 *
 * It reads EVENT_NAME, REPORT_URL and GH_TOKEN from the environment, next to the
 * variables that GitHub Actions sets. It writes the report's `url` and `path`
 * to GITHUB_OUTPUT, or neither when there is nothing to ingest.
 */
import fs from 'node:fs';
import path from 'node:path';
import {
  PROBE_REPO,
  describeReportUrl,
  parseReportUrl,
  reportUrlFor,
  type ReportUrl,
} from '../lib/report-url';

/** The label on the pull requests that the workflow opens. */
const LABEL = 'data:observed';

export type FindOptions = {
  /** The name of the event that started the workflow. */
  eventName: string;
  /** The `report_url` input, which is empty on a schedule. */
  inputUrl: string;
  /** The canimcp repository, owner/name. */
  repository: string;
  fetch: typeof fetch;
  token?: string;
};

export type Found = { report: ReportUrl; text: string } | { skipped: string };

type PullRequest = { number: number; body: string | null; labels: { name: string }[] };

export async function findReport(options: FindOptions): Promise<Found> {
  const { eventName, inputUrl, repository, token } = options;

  async function get(repo: string, resource: string, accept = 'application/vnd.github+json') {
    const url = `https://api.github.com/repos/${repo}/${resource}`;
    const response = await options.fetch(url, {
      headers: { accept, ...(token ? { authorization: `Bearer ${token}` } : {}) },
    });
    if (!response.ok) throw new Error(`GitHub answered ${response.status} for ${url}.`);
    return response;
  }

  async function getList<T>(repo: string, resource: string): Promise<T[]> {
    const data: unknown = await (await get(repo, resource)).json();
    if (!Array.isArray(data)) throw new Error(`GitHub sent an unexpected answer for ${resource}.`);
    return data;
  }

  async function download(report: ReportUrl): Promise<Found> {
    const file = `contents/reports/${report.day}.json?ref=${report.commit}`;
    const response = await get(PROBE_REPO, file, 'application/vnd.github.raw+json');
    return { report, text: await response.text() };
  }

  async function newestReport(): Promise<ReportUrl> {
    const files = await getList<{ name: string }>(PROBE_REPO, 'contents/reports?ref=main');
    const day = files
      .flatMap(({ name }) => /^(\d{4}-\d{2}-\d{2})\.json$/.exec(name)?.[1] ?? [])
      .sort()
      .at(-1);
    if (!day) throw new Error(`There is no report on the main branch of ${PROBE_REPO}.`);

    const history = `commits?sha=main&path=reports/${day}.json&per_page=1`;
    const [commit] = await getList<{ sha: string }>(PROBE_REPO, history);
    const report = commit && parseReportUrl(reportUrlFor(commit.sha, day).url);
    if (!report) throw new Error(`GitHub sent an unexpected answer for ${history}.`);
    return report;
  }

  if (eventName !== 'schedule') {
    if (!inputUrl) throw new Error('No report URL given. Pass one as the report_url input.');
    const report = parseReportUrl(inputUrl);
    if (!report) {
      throw new Error(
        `The report URL is not on the allowlist. It must be ${describeReportUrl()}, ` +
          `but is ${JSON.stringify(inputUrl)}.`,
      );
    }
    // GitHub serves a commit from any fork, or from an unmerged branch, under the
    // probe's own address. Only a commit on main was reviewed and will not go away.
    const comparison = await get(PROBE_REPO, `compare/${report.commit}...main`);
    const { status } = (await comparison.json()) as { status: string };
    if (status !== 'ahead' && status !== 'identical') {
      throw new Error(`Commit ${report.commit} is not on the main branch of ${PROBE_REPO}.`);
    }
    return download(report);
  }

  const report = await newestReport();
  const recent = 'pulls?state=all&sort=created&direction=desc&per_page=100';
  const offered = (await getList<PullRequest>(repository, recent)).find(
    // Only someone with write access can add the label, so nobody else can block a report.
    ({ labels, body }) => labels.some(({ name }) => name === LABEL) && body?.includes(report.url),
  );
  if (offered) {
    return { skipped: `Nothing changed: pull request #${offered.number} already offered ${report.url}.` };
  }
  return download(report);
}

export async function main(env: NodeJS.ProcessEnv, fetcher: typeof fetch): Promise<void> {
  const found = await findReport({
    eventName: env.EVENT_NAME ?? '',
    inputUrl: env.REPORT_URL ?? '',
    repository: env.GITHUB_REPOSITORY ?? '',
    fetch: fetcher,
    token: env.GH_TOKEN,
  });
  if ('skipped' in found) {
    console.log(found.skipped);
    return;
  }
  const { RUNNER_TEMP, GITHUB_OUTPUT } = env;
  if (!RUNNER_TEMP || !GITHUB_OUTPUT) throw new Error('RUNNER_TEMP and GITHUB_OUTPUT must be set.');
  // Outside the checkout, so that the report is never part of the pull request.
  const file = path.join(RUNNER_TEMP, 'observation-report.json');
  fs.writeFileSync(file, found.text, 'utf8');
  fs.appendFileSync(GITHUB_OUTPUT, `url=${found.report.url}\npath=${file}\n`);
  console.log(`Using the report ${found.report.url}`);
}

// Only run main() when invoked directly (not when imported by tests).
if (process.argv[1] && path.resolve(process.argv[1]) === path.resolve(import.meta.filename)) {
  await main(process.env, fetch);
}
