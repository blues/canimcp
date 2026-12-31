import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import YAML from 'yaml';
import { afterEach, beforeEach, describe, it, expect, vi, type MockInstance } from 'vitest';
import {
  main,
  stageObservations,
  validateObservationReport,
  type ObservationReport,
  type ObservationShape,
} from '../scripts/ingest-observations';
import { validateClientObservations } from '../lib/observations';
import type { ClientRecord } from '../lib/validate';

// A copy of the report that canimcp-probe's own tests generate.
const GOLDEN = fs.readFileSync('tests/fixtures/golden-observation-report.json', 'utf8');
const URL =
  'https://github.com/schalkneethling/canimcp-probe/blob/5a0a0a8b3a3a4a0f0c0d0e0f1a2b3c4d5e6f7a8b/reports/2026-12-21.json';
const OTHER_URL = URL.replace('5a0a0a8', '1111111');

const golden = (): ObservationReport => JSON.parse(GOLDEN);

const clients: ClientRecord[] = [
  { id: 'claude-code', title: 'Claude Code', url: 'https://a.example', clientInfo_name: 'claude-code' },
  { id: 'cursor-vscode', title: 'Cursor', url: 'https://b.example', clientInfo_name: 'cursor-vscode' },
  { id: 'mcp-inspector', title: 'MCP Inspector', url: 'https://c.example', aliases: ['inspector-client'] },
];

/** The golden report with only its Claude Code legacy shape, changed as given. */
function reportWith(...changes: Partial<ObservationShape>[]): ObservationReport {
  const report = golden();
  const [shape] = report.shapes;
  report.shapes = changes.map((change, index) => ({
    ...structuredClone(shape),
    shape_id: String(index).padStart(16, '0'),
    ...change,
  }));
  return report;
}

const stage = (report: ObservationReport) => stageObservations(report, clients, URL);

/** The feature ids one shape's change leads to, for the first client staged. */
function featuresOf(change: Partial<ObservationShape>): string[] {
  const [staged] = Object.values(stage(reportWith(change)).staged);
  return staged.observations.map((o) => o.feature_id);
}

const NO_CALLS = { initialize: { requests: 1, reporters: 1 } };

describe('stageObservations — the golden report', () => {
  it('stages one entry per feature and shape for each matched client', () => {
    const { staged } = stage(golden());
    expect(Object.keys(staged)).toEqual(['claude-code', 'cursor-vscode']);
    expect(staged['claude-code'].report_url).toBe(URL);
    expect(
      staged['claude-code'].observations.map((o) => `${o.feature_id} ${o.shape_id}`),
    ).toEqual([
      'core.stateless 9d3114158e81c47c',
      'core.discovery 9d3114158e81c47c',
      'transport.streamable_http 0cb0ee099c0fde78',
      'transport.streamable_http 9d3114158e81c47c',
      'tools.call 0cb0ee099c0fde78',
      'tools.list 0cb0ee099c0fde78',
      'sampling.createMessage 0cb0ee099c0fde78',
      'roots.list 0cb0ee099c0fde78',
    ]);
  });

  it("counts a called method by the method's own reporters and a declaration by the shape's", () => {
    const entries = stage(golden()).staged['claude-code'].observations;
    const common = {
      shape_id: '0cb0ee099c0fde78',
      clientInfo_name: 'claude-code',
      version: '2.1.333',
      protocol_revision: '2025-11-25',
      first_seen: '2026-12-14',
      last_seen: '2026-12-16',
    };
    expect(entries.find((o) => o.feature_id === 'tools.call')).toEqual({
      feature_id: 'tools.call',
      evidence: { kind: 'called_method', name: 'tools/call' },
      ...common,
      reporters: 1,
      requests: 1,
    });
    expect(entries.find((o) => o.feature_id === 'roots.list')).toEqual({
      feature_id: 'roots.list',
      evidence: { kind: 'declared_capability', name: 'roots' },
      ...common,
      reporters: 2,
      requests: 6,
    });
    expect(entries.find((o) => o.feature_id === 'core.stateless')?.evidence).toEqual({
      kind: 'request_format',
      name: 'modern era',
    });
    expect(entries.find((o) => o.feature_id === 'transport.streamable_http')?.evidence).toEqual({
      kind: 'request_format',
      name: 'HTTP POST',
    });
  });

  it('lists a shape whose name is withheld as unmatched and stages nothing for it', () => {
    const { staged, unmatched } = stage(golden());
    expect(unmatched).toEqual([
      { shape_id: '9075f24695944124', clientInfo_name: null, reason: 'the name is withheld' },
    ]);
    expect(JSON.stringify(staged)).not.toContain('9075f24695944124');
  });

  it('does not change its inputs, and does not depend on the order of the shapes', () => {
    const report = golden();
    const before = structuredClone({ report, clients });
    const { staged } = stage(report);
    expect({ report, clients }).toEqual(before);
    report.shapes.reverse();
    expect(stage(report).staged).toEqual(staged);
  });
});

describe('stageObservations — mapping', () => {
  const always = ['transport.streamable_http'];

  it.each([
    [{ roots: {} }, ['roots.list']],
    [{ sampling: {} }, ['sampling.createMessage']],
    [{ sampling: { tools: {} } }, ['sampling.createMessage', 'sampling.tools']],
    [{ sampling: { tools: false } }, ['sampling.createMessage']],
    [{ sampling: { tools: null } }, ['sampling.createMessage']],
    [{ sampling: { tools: 'string' } }, ['sampling.createMessage']],
    [{ elicitation: {} }, ['elicitation.create']],
    [{ elicitation: { form: {} } }, ['elicitation.create']],
    [{ elicitation: { url: {} } }, ['elicitation.url']],
    [{ elicitation: { url: true } }, ['elicitation.url']],
    [{ elicitation: { url: [] } }, []],
    [{ elicitation: { form: {}, url: {} } }, ['elicitation.create', 'elicitation.url']],
    // The probe withheld a key here, so the object was not empty.
    [{ elicitation: { _withheld: true } }, []],
    [{ sampling: { _withheld: true } }, ['sampling.createMessage']],
    [{ tasks: { list: {} } }, []],
    [{ extensions: { key_paths: [['io.modelcontextprotocol/tasks']] } }, []],
    // Only key names are left of capabilities this large, not their values.
    [{ _truncated: true, keys: ['elicitation', 'roots', 'sampling'], keys_complete: true }, []],
    [null, []],
  ])('maps the declared capabilities %j', (capabilities, features) => {
    expect(featuresOf({ capabilities, methods: NO_CALLS })).toEqual([...always, ...features]);
  });

  it('maps no feature from a method that has no row', () => {
    const once = { requests: 1, reporters: 1 };
    const methods = {
      'logging/setLevel': once,
      'subscriptions/listen': once,
      'tasks/get': once,
      'tasks/cancel': once,
      'resources/list': once,
      other: once,
    };
    expect(featuresOf({ capabilities: {}, methods })).toEqual(always);
  });

  it.each([null, { _withheld: true }, { _truncated: true }, ''] as const)(
    'stages no version when the report has %j',
    (clientInfo_version) => {
      const { staged } = stage(reportWith({ clientInfo_version }));
      expect(staged['claude-code'].observations[0].version).toBeNull();
    },
  );
});

describe('stageObservations — names', () => {
  it('resolves an alias, and lists an unknown name while the run continues', () => {
    const { staged, unmatched } = stage(
      reportWith(
        { clientInfo_name: 'nobody' },
        { clientInfo_name: null },
        { clientInfo_name: 'inspector-client' },
        { clientInfo_name: 'mcp-inspector' },
      ),
    );
    expect(Object.keys(staged)).toEqual(['mcp-inspector']);
    expect(new Set(staged['mcp-inspector'].observations.map((o) => o.clientInfo_name))).toEqual(
      new Set(['inspector-client', 'mcp-inspector']),
    );
    expect(unmatched).toEqual([
      { shape_id: '0000000000000000', clientInfo_name: 'nobody', reason: 'no client has this name' },
      { shape_id: '0000000000000001', clientInfo_name: null, reason: 'the client sent no name' },
    ]);
  });

  it('strips the suffix mcp-remote adds, and keeps the name as sent in the entry', () => {
    const name = 'inspector-client (via mcp-remote 0.1.29)';
    const { staged, unmatched } = stage(reportWith({ clientInfo_name: name }));
    expect(unmatched).toEqual([]);
    expect(staged['mcp-inspector'].observations[0].clientInfo_name).toBe(name);
  });

  it('stages nothing about the connection when mcp-remote made it', () => {
    const once = { requests: 1, reporters: 1 };
    expect(
      featuresOf({
        clientInfo_name: 'cursor-vscode (via mcp-remote 0.18.3)',
        era: 'modern',
        capabilities: { roots: {} },
        methods: { 'server/discover': once, 'tools/list': once, 'tools/call': once },
      }),
    ).toEqual(['tools.call', 'tools.list', 'roots.list']);
  });

  it.each(['cursor-vscode (via other 1.0.0)', ' (via mcp-remote 1.0.0)cursor-vscode'])(
    'does not strip anything else: %s',
    (clientInfo_name) => {
      expect(stage(reportWith({ clientInfo_name })).unmatched).toHaveLength(1);
    },
  );

  it('skips a client behind mcp-remote that declared and called nothing', () => {
    const { staged, unmatched } = stage(
      reportWith({
        clientInfo_name: 'cursor-vscode (via mcp-remote 0.1.0-1)',
        capabilities: {},
        methods: NO_CALLS,
      }),
    );
    expect({ staged, unmatched }).toEqual({ staged: {}, unmatched: [] });
  });

  it("ignores mcp-remote's own connectivity check", () => {
    expect(stage(reportWith({ clientInfo_name: 'mcp-remote-fallback-test' }))).toMatchObject({
      staged: {},
      unmatched: [],
    });
  });
});

describe('validation', () => {
  it('accepts the golden report', () => {
    expect(() => validateObservationReport(golden())).not.toThrow();
  });

  it('names the supported version when the report has another', () => {
    expect(() => validateObservationReport({ ...golden(), report_version: 2 })).toThrow(
      /report_version 2.*supports.*version 1/,
    );
  });

  it.each([null, [], {}, { ...golden(), shapes: [{}] }])('rejects a malformed report', (bad) => {
    expect(() => validateObservationReport(bad)).toThrow();
  });

  it('accepts what the ingester stages and rejects an unknown feature id', () => {
    const file = stage(golden()).staged['claude-code'];
    expect(() => validateClientObservations(file)).not.toThrow();
    file.observations[0].feature_id = 'not.a.feature';
    expect(() => validateClientObservations(file)).toThrow(/unknown feature/i);
    expect(() => validateClientObservations({ ...file, observations: [] })).toThrow(/observations/);
  });
});

// The command, run in a temporary copy of the data directory.
describe('the command', () => {
  const root = process.cwd();
  let dir: string;
  let warn: MockInstance<typeof console.warn>;
  const run = (report: unknown, url = URL) => {
    fs.writeFileSync('report.json', JSON.stringify(report));
    main(['report.json', url]);
  };
  const tree = () =>
    Object.fromEntries(
      (fs.readdirSync('data', { recursive: true }) as string[])
        .filter((f) => f.endsWith('.yaml'))
        .sort()
        .map((f) => [f, fs.readFileSync(path.join('data', f), 'utf8')]),
    );
  const staging = (id: string) => `data/observations/${id}.yaml`;
  const read = (id: string) => YAML.parse(fs.readFileSync(staging(id), 'utf8'));

  beforeEach(() => {
    dir = fs.mkdtempSync(path.join(os.tmpdir(), 'canimcp-'));
    for (const name of ['data', 'schema']) {
      fs.cpSync(path.join(root, name), path.join(dir, name), { recursive: true });
    }
    fs.rmSync(path.join(dir, 'data/observations'), { recursive: true, force: true });
    process.chdir(dir);
    warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
    vi.spyOn(console, 'log').mockImplementation(() => {});
  });
  afterEach(() => {
    vi.restoreAllMocks();
    process.chdir(root);
    fs.rmSync(dir, { recursive: true, force: true });
  });

  it('writes valid staging files, changes no client file, and changes nothing on a second run', () => {
    // No two reporters agree on anything here, so nothing is promoted.
    const report = golden();
    for (const counts of report.shapes.flatMap((s) => [s, ...Object.values(s.methods)])) {
      counts.reporters = Math.min(counts.reporters, 1);
    }
    const before = tree();
    run(report);
    const after = tree();
    expect(Object.keys(after).filter((f) => !(f in before))).toEqual([
      'observations/claude-code.yaml',
      'observations/cursor-vscode.yaml',
    ]);
    expect(after).toMatchObject(before);
    expect(after['observations/claude-code.yaml']).toMatch(/^# Generated by scripts\/ingest-obs/);
    expect(validateClientObservations(read('claude-code'))).toEqual(
      stage(report).staged['claude-code'],
    );
    expect(warn.mock.calls.flat().filter((line) => !line.startsWith('[review needed]'))).toEqual([
      '[ingest-observations] shape 9075f24695944124 (null) skipped: the name is withheld.',
    ]);

    run(report);
    expect(tree()).toEqual(after);
  });

  it('keeps the earlier permalink when a newer report has the same observations', () => {
    run(golden());
    const before = tree();
    run(golden(), OTHER_URL);
    expect(tree()).toEqual(before);
  });

  it('replaces a changed file and removes one whose client is not in the newer report', () => {
    run(golden());
    const newer = golden();
    newer.shapes = newer.shapes.filter((s) => s.shape_id === '9d3114158e81c47c');
    fs.writeFileSync('data/observations/notes.md', '');
    run(newer, OTHER_URL);
    expect(fs.existsSync('data/observations/notes.md')).toBe(true);
    expect(fs.existsSync(staging('cursor-vscode'))).toBe(false);
    expect(read('claude-code').report_url).toBe(OTHER_URL);
    expect(read('claude-code').observations).toHaveLength(3);
  });

  it('prints an unknown name on one line, so it cannot start a workflow command', () => {
    const report = golden();
    report.shapes[0].clientInfo_name = 'x\n::error::boo';
    run(report);
    expect(warn.mock.calls.flat().join(' ')).toContain('"x\\n::error::boo"');
  });

  describe('given a report from another day', () => {
    const reportOf = (day: string) => ({ ...golden(), generated_at: `${day}T04:41:00.000Z` });
    const urlOf = (day: string) => URL.replace('2026-12-21', day);

    it('refuses one that is older than the newest report ingested, and writes nothing', () => {
      run(golden());
      // Each file has the date of the report that last changed it.
      const text = fs.readFileSync(staging('claude-code'), 'utf8');
      fs.writeFileSync(staging('claude-code'), text.replace('2026-12-21.json', '2027-01-04.json'));
      fs.writeFileSync(staging('zed'), text.replace('2026-12-21.json', '2026-12-27.json'));
      const before = tree();
      expect(() => run(reportOf('2026-12-28'), urlOf('2026-12-28'))).toThrow(
        /2026-12-28 is older than .*2027-01-04/,
      );
      expect(tree()).toEqual(before);
    });

    it('accepts a newer one, and the same one again', () => {
      run(golden());
      const newer = reportOf('2027-01-04');
      newer.shapes = newer.shapes.filter((s) => s.shape_id === '9d3114158e81c47c');
      run(newer, urlOf('2027-01-04'));
      expect(read('claude-code').report_url).toBe(urlOf('2027-01-04'));
      expect(() => run(newer, urlOf('2027-01-04'))).not.toThrow();
    });
  });

  it('refuses a report with no shapes, which would remove every staging file', () => {
    run(golden());
    const before = tree();
    expect(() => run({ ...golden(), shapes: [], clients: [] })).toThrow(/no shapes/);
    expect(tree()).toEqual(before);
  });

  it.each([
    ['another report version', { ...golden(), report_version: 2 }, URL, /version 1/],
    ['an invalid report', { report_version: 1 }, URL, /schema/],
    ['no report URL', golden(), '', /Usage/],
    ['a URL that is not pinned to a commit', golden(), URL.replace(/blob\/\w+/, 'blob/main'), /commit/],
    ['a URL with a short commit hash', golden(), URL.replace(/blob\/\w+/, 'blob/5a0a0a8'), /commit/],
    ['a URL on another site', golden(), `https://evil.example/${URL}`, /commit/],
    ['the URL of another day', golden(), URL.replace('12-21', '12-20'), /2026-12-21/],
  ])('fails before it writes anything, given %s', (_case, report, url, message) => {
    const before = tree();
    expect(() => run(report, url)).toThrow(message);
    expect(tree()).toEqual(before);
  });

  it('exits with an error and leaves the files alone when run from a shell', () => {
    fs.writeFileSync('report.json', JSON.stringify({ ...golden(), report_version: 2 }));
    const before = tree();
    const { status, stderr } = spawnSync(
      path.join(root, 'node_modules/.bin/tsx'),
      [path.join(root, 'scripts/ingest-observations.ts'), 'report.json', URL],
      { encoding: 'utf8' },
    );
    expect(status).not.toBe(0);
    expect(stderr).toMatch(/supports only version 1/);
    expect(tree()).toEqual(before);
  });
});
