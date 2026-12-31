import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { parseReportUrl } from '../lib/report-url';
import { findReport, main, type FindOptions } from '../scripts/find-observation-report';

const COMMIT = '857ab347008275bccd799d66d44e6b6340b79b78';
const PROBE = 'https://github.com/schalkneethling/canimcp-probe';
const REPORT_URL = `${PROBE}/blob/${COMMIT}/reports/2026-12-28.json`;
const TEXT = '{"report_version":1}';

const API = 'https://api.github.com/repos';
const PROBE_API = `${API}/schalkneethling/canimcp-probe`;
const LISTING = `${PROBE_API}/contents/reports?ref=main`;
const HISTORY = `${PROBE_API}/commits?sha=main&path=reports/2026-12-28.json&per_page=1`;
const COMPARE = `${PROBE_API}/compare/${COMMIT}...main`;
const FILE = `${PROBE_API}/contents/reports/2026-12-28.json?ref=${COMMIT}`;
const PULLS = `${API}/blues/canimcp/pulls?state=all&sort=created&direction=desc&per_page=100`;

const names = (...list: string[]) => list.map((name) => ({ name }));

/** GitHub as it was on December 31, 2026, with no ingest pull request yet. */
const answers = (): Record<string, unknown> => ({
  [LISTING]: names('2026-12-27.json', '2026-12-28.json', 'LICENSE.md', 'README.md', 'latest.json'),
  [HISTORY]: [{ sha: COMMIT }],
  [COMPARE]: { status: 'ahead' },
  [FILE]: TEXT,
  [PULLS]: [],
});

/** A fetch that knows only these addresses, and answers 404 to any other. */
function github(changes: Record<string, unknown> = {}) {
  const known = { ...answers(), ...changes };
  return vi.fn(async (input: string | URL | Request, _init?: RequestInit) => {
    const body = known[String(input)];
    if (body === undefined) return new Response('{}', { status: 404 });
    return new Response(typeof body === 'string' ? body : JSON.stringify(body));
  });
}

const find = (options: Partial<FindOptions>) =>
  findReport({
    eventName: 'schedule',
    inputUrl: '',
    repository: 'blues/canimcp',
    fetch: github(),
    ...options,
  });
const dispatch = (inputUrl: string, fetcher = github()) =>
  find({ eventName: 'workflow_dispatch', inputUrl, fetch: fetcher });

const REFUSED = [
  ['another host', REPORT_URL.replace('github.com', 'evil.example')],
  ['a host that only starts like GitHub', REPORT_URL.replace('github.com', 'github.com.evil.example')],
  ['another repository', REPORT_URL.replace('canimcp-probe', 'canimcp-probe-2')],
  ['another owner', REPORT_URL.replace('schalkneethling', 'someone')],
  ['a branch in place of the commit', REPORT_URL.replace(COMMIT, 'main')],
  ['a short commit hash', REPORT_URL.replace(COMMIT, COMMIT.slice(0, 7))],
  ['another folder', REPORT_URL.replace('/reports/', '/test/fixtures/')],
  ['a path that climbs out', REPORT_URL.replace('/reports/', '/reports/../')],
  ['latest.json, which has no date', REPORT_URL.replace('2026-12-28', 'latest')],
  ['a query', `${REPORT_URL}?raw=1`],
  ['http', REPORT_URL.replace('https:', 'http:')],
  ['shell syntax after the URL', `${REPORT_URL}; echo pwned`],
  ['a second line', `${REPORT_URL}\nurl=https://evil.example`],
  ['a trailing newline', `${REPORT_URL}\n`],
  ['text before the URL', `x${REPORT_URL}`],
  ['the test fixture', 'tests/fixtures/golden-observation-report.json'],
  ['shell syntax on another host', 'https://allowed.example/r.json; echo pwned'],
] as const;

describe('parseReportUrl', () => {
  it('reads the commit and the day', () => {
    expect(parseReportUrl(REPORT_URL)).toEqual({ url: REPORT_URL, commit: COMMIT, day: '2026-12-28' });
  });

  it.each(REFUSED)('refuses %s', (_case, url) => {
    expect(parseReportUrl(url)).toBeNull();
  });
});

describe('findReport, started by hand', () => {
  it('fetches the report at the commit in its URL', async () => {
    expect(await dispatch(REPORT_URL)).toEqual({
      report: { url: REPORT_URL, commit: COMMIT, day: '2026-12-28' },
      text: TEXT,
    });
  });

  it.each(REFUSED)('fails before it fetches anything, given %s', async (_case, url) => {
    const fetcher = github();
    await expect(dispatch(url, fetcher)).rejects.toThrow(
      /allowlist.*https:\/\/github\.com\/schalkneethling\/canimcp-probe\/blob\/<full commit hash>\/reports\/<YYYY-MM-DD>\.json/,
    );
    expect(fetcher).not.toHaveBeenCalled();
  });

  it('puts a refused URL on one line, so that it cannot start a workflow command', async () => {
    await expect(dispatch('x\n::error::boo')).rejects.toThrow('"x\\n::error::boo"');
  });

  it('fails without a URL instead of choosing a report', async () => {
    const fetcher = github();
    await expect(dispatch('', fetcher)).rejects.toThrow(/report_url/);
    expect(fetcher).not.toHaveBeenCalled();
  });

  it('accepts the newest commit on main', async () => {
    const found = await dispatch(REPORT_URL, github({ [COMPARE]: { status: 'identical' } }));
    expect(found).toHaveProperty('text', TEXT);
  });

  // GitHub also serves the commits of forks and unmerged branches under the
  // probe's own address, so the URL alone does not show who wrote the file.
  it.each(['behind', 'diverged'])(
    'refuses a commit that is not on main (%s) and does not read the file',
    async (status) => {
      const fetcher = github({ [COMPARE]: { status } });
      await expect(dispatch(REPORT_URL, fetcher)).rejects.toThrow(/not on the main branch/);
      expect(fetcher).not.toHaveBeenCalledWith(FILE, expect.anything());
    },
  );

  it('ingests a report again that a pull request already offered', async () => {
    const pulls = [{ number: 60, labels: names('data:observed'), body: REPORT_URL }];
    expect(await dispatch(REPORT_URL, github({ [PULLS]: pulls }))).toHaveProperty('text', TEXT);
  });
});

describe('findReport, on the schedule', () => {
  it('takes the newest report on main, pinned to the commit that last changed it', async () => {
    expect(await find({})).toEqual({
      report: { url: REPORT_URL, commit: COMMIT, day: '2026-12-28' },
      text: TEXT,
    });
  });

  it('does not depend on the order of the listing', async () => {
    const listing = names('latest.json', '2026-12-28.json', '2026-12-26.json', '2026-12-27.json');
    expect(await find({ fetch: github({ [LISTING]: listing }) })).toHaveProperty('report.url', REPORT_URL);
  });

  it('takes no file whose name is not just a date', async () => {
    const listing = names('2026-12-28.json', 'draft-2099-01-01.json', '2099-01-01.json.bak');
    expect(await find({ fetch: github({ [LISTING]: listing }) })).toHaveProperty('report.url', REPORT_URL);
  });

  it('ignores an input, which a schedule does not have', async () => {
    expect(await find({ inputUrl: 'https://evil.example' })).toHaveProperty('report.url', REPORT_URL);
  });

  it('fails when there is no report', async () => {
    const fetcher = github({ [LISTING]: names('README.md', 'latest.json') });
    await expect(find({ fetch: fetcher })).rejects.toThrow(/no report/i);
  });

  it('skips a report that a pull request already offered, open or closed', async () => {
    const pulls = [
      { number: 61, labels: [], body: null },
      { number: 62, labels: names('data:observed'), body: null },
      { number: 60, labels: names('docs', 'data:observed'), body: `- Report: ${REPORT_URL}\n` },
    ];
    const fetcher = github({ [PULLS]: pulls });
    const found = await find({ fetch: fetcher });
    expect(found).toEqual({ skipped: expect.stringMatching(/^Nothing changed.*#60/) });
    expect(fetcher).not.toHaveBeenCalledWith(FILE, expect.anything());
  });

  it.each([
    ['is about another report', names('data:observed'), REPORT_URL.replace('12-28', '12-27')],
    ['has no data:observed label, so anyone could have opened it', names('submission'), REPORT_URL],
  ])('does not skip because of a pull request that %s', async (_case, labels, body) => {
    const fetcher = github({ [PULLS]: [{ number: 60, labels, body }] });
    expect(await find({ fetch: fetcher })).toHaveProperty('text', TEXT);
  });
});

describe('requests to GitHub', () => {
  it('sends the token, and asks for the file itself', async () => {
    const fetcher = github();
    await find({ fetch: fetcher, token: 'secret' });
    for (const [, init] of fetcher.mock.calls) {
      expect(new Headers(init?.headers).get('authorization')).toBe('Bearer secret');
    }
    const [, init] = fetcher.mock.calls.find(([url]) => url === FILE)!;
    expect(new Headers(init?.headers).get('accept')).toBe('application/vnd.github.raw+json');
  });

  it('sends no authorization header without a token', async () => {
    const fetcher = github();
    await find({ fetch: fetcher });
    expect(new Headers(fetcher.mock.calls[0]?.[1]?.headers).has('authorization')).toBe(false);
  });

  it.each([
    ['the listing', LISTING],
    ['the history', HISTORY],
    ['the file', FILE],
    ['the pull requests', PULLS],
  ])('fails with the status when GitHub does not serve %s', async (_case, url) => {
    await expect(find({ fetch: github({ [url]: undefined }) })).rejects.toThrow(/404/);
  });

  it.each([
    ['the listing', LISTING, {}],
    ['the history', HISTORY, []],
    ['the history, with a commit that is not a hash', HISTORY, [{ sha: 'main' }]],
    ['the pull requests', PULLS, {}],
  ])('fails when GitHub answers something unexpected for %s', async (_case, url, answer) => {
    await expect(find({ fetch: github({ [url]: answer }) })).rejects.toThrow(/unexpected/i);
  });
});

describe('the command', () => {
  let dir: string;
  const env = (extra: NodeJS.ProcessEnv = {}): NodeJS.ProcessEnv => ({
    EVENT_NAME: 'workflow_dispatch',
    REPORT_URL,
    GITHUB_REPOSITORY: 'blues/canimcp',
    GITHUB_OUTPUT: path.join(dir, 'output'),
    RUNNER_TEMP: dir,
    ...extra,
  });
  beforeEach(() => {
    dir = fs.mkdtempSync(path.join(os.tmpdir(), 'canimcp-'));
    vi.spyOn(console, 'log').mockImplementation(() => {});
  });
  afterEach(() => {
    vi.restoreAllMocks();
    fs.rmSync(dir, { recursive: true, force: true });
  });

  it('saves the report outside the checkout and hands its path and URL to the next steps', async () => {
    await main(env(), github());
    const file = path.join(dir, 'observation-report.json');
    expect(fs.readFileSync(file, 'utf8')).toBe(TEXT);
    expect(fs.readFileSync(path.join(dir, 'output'), 'utf8')).toBe(`url=${REPORT_URL}\npath=${file}\n`);
  });

  it('sets no output when it skips, and says that nothing changed', async () => {
    const pulls = [{ number: 60, labels: names('data:observed'), body: REPORT_URL }];
    await main(env({ EVENT_NAME: 'schedule', REPORT_URL: '' }), github({ [PULLS]: pulls }));
    expect(fs.readdirSync(dir)).toEqual([]);
    expect(vi.mocked(console.log).mock.calls.flat().join()).toMatch(/Nothing changed/);
  });

  it.each(['RUNNER_TEMP', 'GITHUB_OUTPUT'])('fails without %s, and writes nothing', async (name) => {
    await expect(main(env({ [name]: undefined }), github())).rejects.toThrow(/must be set/);
    expect(fs.readdirSync(dir)).toEqual([]);
  });

  it('exits with an error and evaluates nothing when run from a shell with a hostile input', () => {
    const marker = path.join(dir, 'pwned');
    const { status, stderr } = spawnSync(
      path.resolve('node_modules/.bin/tsx'),
      [path.resolve('scripts/find-observation-report.ts')],
      {
        encoding: 'utf8',
        env: { ...process.env, ...env({ REPORT_URL: `https://allowed.example/r.json; touch ${marker}` }) },
      },
    );
    expect(status).not.toBe(0);
    expect(stderr).toMatch(/allowlist/);
    expect(fs.existsSync(marker)).toBe(false);
  });
});
