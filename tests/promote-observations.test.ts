import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import YAML from 'yaml';
import { afterEach, beforeEach, describe, it, expect, vi, type MockInstance } from 'vitest';
import { describeReview, editClientFile, promoteObservations } from '../lib/promote-observations';
import type { ClientRecord, SupportCell } from '../lib/validate';
import {
  main,
  stageObservations,
  type ObservationReport,
  type ObservationShape,
} from '../scripts/ingest-observations';

const GOLDEN = fs.readFileSync('tests/fixtures/golden-observation-report.json', 'utf8');
const URL =
  'https://github.com/schalkneethling/canimcp-probe/blob/5a0a0a8b3a3a4a0f0c0d0e0f1a2b3c4d5e6f7a8b/reports/2026-12-21.json';

const count = (reporters: number, requests = reporters) => ({ reporters, requests });

/** A report of one client, "acme", with one shape per argument. */
function reportOf(...shapes: Partial<ObservationShape>[]): ObservationReport {
  const report: ObservationReport = JSON.parse(GOLDEN);
  const [base] = report.shapes;
  report.shapes = shapes.map((shape, index) => ({
    ...base,
    shape_id: String(index).padStart(16, '0'),
    clientInfo_name: 'acme',
    clientInfo_version: '1.0.0',
    capabilities: {},
    methods: {},
    reporters: 1,
    requests: 1,
    ...shape,
  }));
  report.clients = [{ ...report.clients[0], clientInfo_name: 'acme', reporters: 2 }];
  return report;
}

const acme = (rest: Partial<ClientRecord> = {}): ClientRecord => ({
  id: 'acme',
  title: 'Acme',
  url: 'https://acme.example',
  protocolVersion: '2025-11-25',
  ...rest,
});

function promote(report: ObservationReport, client = acme(), approved: string[] = []) {
  const result = promoteObservations([client], stageObservations(report, [client], URL), approved);
  return {
    cells: result.changes['acme']?.cells ?? {},
    protocolVersion: result.changes['acme']?.protocolVersion,
    reviews: result.reviews,
    lines: result.reviews.map(describeReview),
  };
}

/** The review lines about one feature or about protocolVersion. */
const linesAbout = (lines: string[], target: string) =>
  lines.filter((line) => line.startsWith(`[review needed] acme / ${target}:`));

describe('the corroboration gate', () => {
  it('promotes what two reporters sent in one shape', () => {
    const { cells, lines } = promote(
      reportOf({
        capabilities: { roots: {} },
        methods: { 'tools/call': count(2, 5) },
        ...count(3, 9),
        last_seen: '2026-12-16',
      }),
    );
    const common: Partial<SupportCell> = {
      status: 'yes',
      provenance: 'observed',
      source: URL,
      last_verified: '2026-12-16',
      version_tested: '1.0.0',
    };
    expect(cells).toEqual({
      'transport.streamable_http': {
        ...common,
        notes: 'Request format: HTTP POST. 3 reporters.',
      },
      'tools.call': { ...common, notes: 'Called method: tools/call. 2 reporters.' },
      'roots.list': { ...common, notes: 'Declared capability: roots. 3 reporters.' },
    });
    expect(lines).toEqual([]);
  });

  it("uses a called method's own reporters, not the shape's", () => {
    const { cells, lines } = promote(
      reportOf({
        capabilities: { roots: {} },
        methods: { 'tools/call': count(1, 2) },
        ...count(2, 6),
      }),
    );
    expect(cells).toHaveProperty(['roots.list']);
    expect(cells).not.toHaveProperty(['tools.call']);
    expect(linesAbout(lines, 'tools.call')).toEqual([
      '[review needed] acme / tools.call: observed yes (1 reporter, 2 requests), existing unknown. ' +
        'It needs two reporters in one shape or a maintainer\'s approval.',
    ]);
  });

  it('does not add up reporters across shapes', () => {
    const roots = { capabilities: { roots: {} } };
    const { cells, lines } = promote(
      reportOf(
        { ...roots, clientInfo_version: '1.0.0' },
        { ...roots, clientInfo_version: '1.1.0' },
      ),
    );
    expect(cells).toEqual({});
    expect(linesAbout(lines, 'roots.list')).toEqual([
      expect.stringContaining('1 reporter, 1 request; also in 1 other shape'),
    ]);
  });

  it('says when every observation of the client came from one reporter', () => {
    const report = reportOf({ clientInfo_version: '1.0.0' }, { clientInfo_version: '1.1.0' });
    report.clients[0].reporters = 1;
    expect(promote(report).lines.join()).toContain('Every observation of this client is from one');
    report.clients[0].reporters = 2;
    expect(promote(report).lines.join()).not.toContain('Every observation');
  });

  it('does not say so for a client seen under two names, which may be two reporters', () => {
    const names = ['acme', 'acme-old'];
    const report = reportOf(...names.map((clientInfo_name) => ({ clientInfo_name })));
    report.clients = names.map((clientInfo_name) => ({
      ...report.clients[0],
      clientInfo_name,
      reporters: 1,
    }));
    const { lines } = promote(report, acme({ aliases: ['acme-old'] }));
    expect(lines).toHaveLength(1);
    expect(lines.join()).not.toContain('Every observation');
  });

  it('counts the shape with more requests when two have as many reporters', () => {
    const { lines } = promote(reportOf(count(1, 3), count(1, 8)));
    expect(linesAbout(lines, 'transport.streamable_http')).toEqual([
      expect.stringContaining('1 reporter, 8 requests'),
    ]);
  });

  it('promotes eight cells for one client without holding any back', () => {
    const { cells, lines } = promote(
      reportOf({
        era: 'modern',
        capabilities: { roots: {}, elicitation: { form: {}, url: {} } },
        methods: { 'server/discover': count(2), 'tools/list': count(2), 'tools/call': count(2) },
        ...count(2),
      }),
    );
    expect(Object.keys(cells)).toHaveLength(8);
    expect(lines).toEqual([]);
  });

  it('takes versions and dates only from the shapes that passed', () => {
    const { cells } = promote(
      reportOf(
        { clientInfo_version: '1.10.0', ...count(2, 4), last_seen: '2026-12-10' },
        { clientInfo_version: '1.9.0', ...count(3, 3), last_seen: '2026-12-12' },
        { clientInfo_version: '1.9.0', ...count(2, 2), last_seen: '2026-12-11' },
        { clientInfo_version: null, ...count(2, 2), last_seen: '2026-12-09' },
        { clientInfo_version: '6.6.6', ...count(1, 9), last_seen: '2026-12-20' },
      ),
    );
    expect(cells['transport.streamable_http']).toMatchObject({
      version_tested: '1.9.0, 1.10.0',
      notes: 'Request format: HTTP POST. 3 reporters; also in 3 other shapes.',
    });
    expect(cells['transport.streamable_http'].last_verified).toBe('2026-12-12');
  });

  it.each([
    ['no version is known', { clientInfo_version: null }, acme()],
    ['the version is not a plain one', { clientInfo_version: '[x](https://a.example)' }, acme()],
    ['the version is too long', { clientInfo_version: '1'.repeat(65) }, acme()],
    [
      'Cursor sends 1.0.0, which is not its app version',
      { clientInfo_name: 'cursor-vscode' },
      acme({ id: 'cursor-vscode' }),
    ],
  ])('writes no version_tested when %s', (_case, shape, client) => {
    const staging = stageObservations(reportOf({ ...shape, ...count(2) }), [client], URL);
    const { changes } = promoteObservations([client], staging);
    expect(changes[client.id].cells['transport.streamable_http']).not.toHaveProperty(
      'version_tested',
    );
  });
});

describe('a maintainer approval', () => {
  const report = reportOf({ capabilities: { roots: {} }, methods: { 'tools/call': count(0, 3) } });

  it('promotes only the cell it names, and the notes say so', () => {
    const { cells, lines } = promote(report, acme(), ['acme:tools.call']);
    expect(Object.keys(cells)).toEqual(['tools.call']);
    expect(cells['tools.call'].notes).toBe(
      'Called method: tools/call. 0 reporters. Approved by a maintainer.',
    );
    expect(linesAbout(lines, 'tools.call')).toEqual([]);
    expect(linesAbout(lines, 'roots.list')).toHaveLength(1);
  });

  it('is not mentioned when the gate passes without it', () => {
    const { cells } = promote(reportOf(count(2)), acme(), ['acme:transport.streamable_http']);
    expect(cells['transport.streamable_http'].notes).not.toContain('Approved');
  });

  it.each(['acme:tools.list', 'acme:nope', 'other:tools.call', 'acme', 'acme:', 'constructor:x'])(
    'fails when nothing was observed for %s',
    (approval) => {
      expect(() => promote(report, acme(), [approval])).toThrow(JSON.stringify(approval));
    },
  );
});

describe('the merge policy', () => {
  const report = reportOf({ capabilities: { roots: {} }, ...count(2, 6) });
  const withRoots = (cell: SupportCell) => acme({ support: { 'roots.list': cell } });

  it.each(['manual', 'submission', 'conformance'] as const)(
    'never writes over a %s cell, and flags one that disagrees',
    (provenance) => {
      for (const approved of [[], ['acme:roots.list']]) {
        for (const status of ['no', 'partial', 'unknown'] as const) {
          const { cells, lines } = promote(report, withRoots({ status, provenance }), approved);
          expect(cells).not.toHaveProperty(['roots.list']);
          expect(linesAbout(lines, 'roots.list')).toEqual([
            `[review needed] acme / roots.list: observed yes (2 reporters, 6 requests), ` +
              `existing ${status} (${provenance}). The existing cell was left as it is.`,
          ]);
        }
      }
      const agreeing = promote(report, withRoots({ status: 'yes', provenance }));
      expect(agreeing.cells).not.toHaveProperty(['roots.list']);
      expect(agreeing.lines).toEqual([]);
    },
  );

  it.each([
    { status: 'yes', provenance: 'apify' },
    { status: 'yes', provenance: 'observed' },
    { status: 'unknown', provenance: 'apify' },
    { status: 'unknown' },
  ] as const)('replaces %j', (cell) => {
    const { cells, lines } = promote(report, withRoots(cell));
    expect(cells['roots.list'].provenance).toBe('observed');
    expect(lines).toEqual([]);
  });

  it.each([
    { status: 'no', provenance: 'apify' },
    { status: 'partial', provenance: 'observed' },
    { status: 'no' },
  ] as const)('flags %j and does not write', (cell) => {
    const { cells, lines } = promote(report, withRoots(cell));
    expect(cells).not.toHaveProperty(['roots.list']);
    expect(linesAbout(lines, 'roots.list')).toHaveLength(1);
  });

  it('leaves a yes without a provenance alone, because a person wrote it', () => {
    const { cells, lines } = promote(report, withRoots({ status: 'yes' }));
    expect(cells).not.toHaveProperty(['roots.list']);
    expect(linesAbout(lines, 'roots.list')).toEqual([]);
  });

  it.each([{ status: 'yes', provenance: 'manual' }, { status: 'yes' }] as const)(
    'says that an approval changed nothing for %j',
    (cell) => {
      const { cells, lines } = promote(report, withRoots(cell), ['acme:roots.list']);
      expect(cells).not.toHaveProperty(['roots.list']);
      expect(linesAbout(lines, 'roots.list')).toEqual([
        expect.stringContaining('The existing cell was left as it is.'),
      ]);
    },
  );

  it('does not replace an observed cell with older evidence', () => {
    const newer: SupportCell = {
      status: 'yes',
      provenance: 'observed',
      last_verified: '2027-01-01',
    };
    const { cells, lines } = promote(report, withRoots(newer));
    expect(cells).not.toHaveProperty(['roots.list']);
    expect(linesAbout(lines, 'roots.list')).toEqual([]);
    const approved = promote(report, withRoots(newer), ['acme:roots.list']);
    expect(approved.cells).not.toHaveProperty(['roots.list']);
    expect(linesAbout(approved.lines, 'roots.list')).toHaveLength(1);
  });

  it.each(['apify', 'observed'] as const)(
    'does not ask for a review of a %s cell that already says yes',
    (provenance) => {
      const { cells, lines } = promote(
        reportOf({ capabilities: { roots: {} } }),
        withRoots({ status: 'yes', provenance }),
      );
      expect(cells).toEqual({});
      expect(linesAbout(lines, 'roots.list')).toEqual([]);
    },
  );

  it('flags a disagreement even before two reporters agree', () => {
    const { lines } = promote(
      reportOf({ capabilities: { roots: {} } }),
      withRoots({ status: 'no', provenance: 'manual' }),
    );
    expect(linesAbout(lines, 'roots.list')).toEqual([expect.stringContaining('no (manual)')]);
  });

  it('keeps the earlier permalink when nothing else about the cell changed', () => {
    const { cells } = promote(report);
    const before = { ...cells['roots.list'], source: 'https://earlier.example' };
    expect(promote(report, withRoots(before)).cells).not.toHaveProperty(['roots.list']);
    const busier = promote(reportOf({ capabilities: { roots: {} }, ...count(2, 9) }), withRoots(before));
    expect(busier.cells).not.toHaveProperty(['roots.list']);
    const older = { ...before, last_verified: '2026-01-01' };
    expect(promote(report, withRoots(older)).cells['roots.list'].source).toBe(URL);
  });
});

describe('protocolVersion', () => {
  const revision = (protocol_revision: string, reporters: number) =>
    reportOf({ protocol_revision, ...count(reporters) });

  it('moves forward when two reporters declared the newer revision', () => {
    const { protocolVersion, lines } = promote(revision('2026-07-28', 2));
    expect(protocolVersion).toBe('2026-07-28');
    expect(linesAbout(lines, 'protocolVersion')).toEqual([]);
  });

  it('is filled in when the record has none', () => {
    const { protocolVersion } = promote(
      revision('2025-06-18', 2),
      acme({ protocolVersion: undefined }),
    );
    expect(protocolVersion).toBe('2025-06-18');
  });

  it('needs a maintainer when one reporter declared it', () => {
    const { protocolVersion, lines } = promote(revision('2026-07-28', 1));
    expect(protocolVersion).toBeUndefined();
    expect(linesAbout(lines, 'protocolVersion')).toEqual([
      '[review needed] acme / protocolVersion: observed 2026-07-28 (1 reporter, 1 request), ' +
        "existing 2025-11-25. It needs two reporters in one shape or a maintainer's approval.",
    ]);
    const approved = promote(revision('2026-07-28', 1), acme(), [
      'acme:protocolVersion=2026-07-28',
    ]);
    expect(approved.protocolVersion).toBe('2026-07-28');
    expect(linesAbout(approved.lines, 'protocolVersion')).toEqual([]);
  });

  it('never moves back, and flags the older revision', () => {
    for (const approved of [[], ['acme:protocolVersion=2025-06-18']]) {
      const { protocolVersion, lines } = promote(revision('2025-06-18', 5), acme(), approved);
      expect(protocolVersion).toBeUndefined();
      expect(linesAbout(lines, 'protocolVersion')).toEqual([
        expect.stringMatching(/observed 2025-06-18 .*existing 2025-11-25\. .*older/),
      ]);
    }
  });

  it('says nothing about an older revision when the client also sent the recorded one, unless it was approved', () => {
    const report = reportOf(
      { protocol_revision: '2025-06-18', ...count(2) },
      { protocol_revision: '2025-11-25', ...count(1) },
    );
    const { protocolVersion, lines } = promote(report);
    expect(protocolVersion).toBeUndefined();
    expect(linesAbout(lines, 'protocolVersion')).toEqual([]);
    const approved = promote(report, acme(), ['acme:protocolVersion=2025-06-18']);
    expect(approved.protocolVersion).toBeUndefined();
    expect(linesAbout(approved.lines, 'protocolVersion')).toHaveLength(1);
  });

  it('takes the corroborated revision and flags a newer one that is not', () => {
    const report = reportOf(
      { protocol_revision: '2025-11-25', ...count(2) },
      { protocol_revision: '2026-07-28', ...count(1) },
    );
    const { protocolVersion, lines } = promote(report, acme({ protocolVersion: '2025-06-18' }));
    expect(protocolVersion).toBe('2025-11-25');
    expect(linesAbout(lines, 'protocolVersion')).toEqual([
      expect.stringContaining('observed 2026-07-28'),
    ]);
  });

  it('does not trust a revision newer than the one canimcp tracks, whatever its count', () => {
    const { protocolVersion, lines } = promote(revision('2099-01-01', 9));
    expect(protocolVersion).toBeUndefined();
    expect(linesAbout(lines, 'protocolVersion')).toEqual([
      expect.stringMatching(/observed 2099-01-01 .*newer than 2026-07-28/),
    ]);
  });

  it('approves the revision it names, not a newer one that someone made up', () => {
    const report = reportOf(
      { protocol_revision: '2026-07-28' },
      { protocol_revision: '2099-01-01' },
    );
    expect(linesAbout(promote(report).lines, 'protocolVersion')).toEqual([
      expect.stringContaining('observed 2026-07-28'),
      expect.stringContaining('observed 2099-01-01'),
    ]);
    const { protocolVersion, lines } = promote(report, acme(), ['acme:protocolVersion=2026-07-28']);
    expect(protocolVersion).toBe('2026-07-28');
    expect(linesAbout(lines, 'protocolVersion')).toEqual([
      expect.stringContaining('observed 2099-01-01'),
    ]);
  });

  it.each(['acme:protocolVersion', 'acme:protocolVersion=2026-07-28'])(
    'fails when the approval %s does not name an observed revision',
    (approval) => {
      expect(() => promote(revision('2025-11-25', 1), acme(), [approval])).toThrow(approval);
    },
  );

  it("ignores a connection that was mcp-remote's", () => {
    const { cells, protocolVersion, lines } = promote(
      reportOf({
        clientInfo_name: 'acme (via mcp-remote 0.18.3)',
        protocol_revision: '2026-07-28',
        capabilities: { roots: {} },
        ...count(2),
      }),
    );
    expect(Object.keys(cells)).toEqual(['roots.list']);
    expect(protocolVersion).toBeUndefined();
    expect(lines).toEqual([]);
  });
});

describe('editClientFile', () => {
  const cell: SupportCell = { status: 'yes', provenance: 'observed', source: URL };

  it('changes only what was promoted, and keeps comments and line breaks', () => {
    const before = fs.readFileSync('data/clients/zed.yaml', 'utf8');
    const after = editClientFile(before, {
      cells: { 'core.stateless': cell },
      protocolVersion: '2026-07-28',
    });
    expect(after.startsWith('# Seed-imported from apify')).toBe(true);
    const removed = before.split('\n').filter((line) => !after.split('\n').includes(line));
    expect(removed).toEqual(['protocolVersion: 2025-03-26']);
    expect(YAML.parse(after).support['core.stateless']).toEqual(cell);
  });

  it('adds cells to a record that has none', () => {
    const before = fs.readFileSync('data/clients/mcp-inspector.yaml', 'utf8');
    const after = editClientFile(before, { cells: { 'tools.call': cell } });
    expect(YAML.parse(after)).toEqual({ ...YAML.parse(before), support: { 'tools.call': cell } });
  });

  it('puts a new protocolVersion after clientInfo_name', () => {
    const before = fs.readFileSync('data/clients/mcp-inspector.yaml', 'utf8');
    const change = { cells: { 'tools.call': cell }, protocolVersion: '2025-11-25' };
    const name = 'clientInfo_name: mcp-inspector\n';
    expect(editClientFile(before, change)).toContain(
      `${name}protocolVersion: 2025-11-25\naliases:\n`,
    );
    // Without a clientInfo_name, it goes after the identity fields that every record has.
    expect(Object.keys(YAML.parse(editClientFile(before.replace(name, ''), change)))).toEqual([
      'id',
      'title',
      'url',
      'protocolVersion',
      'aliases',
      'support',
    ]);
  });

  it('leaves every client file as it is when there is nothing to change', () => {
    for (const file of fs.readdirSync('data/clients').filter((f) => f.endsWith('.yaml'))) {
      const text = fs.readFileSync(path.join('data/clients', file), 'utf8');
      expect(editClientFile(text, { cells: {} }), file).toBe(text);
    }
  });
});

describe('the command', () => {
  const root = process.cwd();
  const FILE = 'data/clients/mcp-inspector.yaml';
  let dir: string;
  let warn: MockInstance<typeof console.warn>;

  const report = reportOf({
    clientInfo_name: 'inspector-client',
    capabilities: { roots: {} },
    methods: { 'tools/call': count(1) },
    ...count(2),
  });
  const run = (...args: string[]) => {
    fs.writeFileSync('report.json', JSON.stringify(report));
    main(['report.json', URL, ...args]);
  };
  const clientFiles = () =>
    Object.fromEntries(
      fs.readdirSync('data/clients').map((f) => [f, fs.readFileSync(`data/clients/${f}`, 'utf8')]),
    );

  beforeEach(() => {
    dir = fs.mkdtempSync(path.join(os.tmpdir(), 'canimcp-'));
    for (const name of ['data', 'schema']) {
      fs.cpSync(path.join(root, name), path.join(dir, name), { recursive: true });
    }
    // The tests must not depend on which report was ingested last.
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

  it('writes promoted cells to the client file, and nothing on a second run', () => {
    const before = clientFiles();
    run();
    const after = clientFiles();
    expect(Object.keys(after).filter((f) => after[f] !== before[f])).toEqual(['mcp-inspector.yaml']);
    const record: ClientRecord = YAML.parse(fs.readFileSync(FILE, 'utf8'));
    expect(Object.keys(record.support!)).toEqual(['transport.streamable_http', 'roots.list']);
    expect(record.protocolVersion).toBe('2025-11-25');
    expect(warn.mock.calls.flat()).toEqual([
      expect.stringMatching(/^\[review needed\] mcp-inspector \/ tools\.call:/),
    ]);

    run();
    expect(clientFiles()).toEqual(after);
  });

  it('takes any number of approvals', () => {
    run('--promote', 'mcp-inspector:tools.call', '--promote', 'mcp-inspector:roots.list');
    expect(YAML.parse(fs.readFileSync(FILE, 'utf8')).support).toHaveProperty(['tools.call']);
    expect(warn).not.toHaveBeenCalled();
  });

  it('writes nothing at all when an approval names something that was not observed', () => {
    const before = clientFiles();
    expect(() => run('--promote', 'mcp-inspector:tools.list')).toThrow(/tools\.list/);
    expect(clientFiles()).toEqual(before);
    expect(fs.existsSync('data/observations')).toBe(false);
  });

  it('writes nothing when an argument is left over, such as an approval without --promote', () => {
    const before = clientFiles();
    expect(() => run('--promote', 'mcp-inspector:tools.call', 'mcp-inspector:roots.list')).toThrow(
      /Usage/,
    );
    expect(clientFiles()).toEqual(before);
  });

  it('finds a client file that is not named after its id', () => {
    fs.renameSync(FILE, 'data/clients/renamed.yml');
    run();
    expect(YAML.parse(fs.readFileSync('data/clients/renamed.yml', 'utf8'))).toHaveProperty('support');
    expect(fs.existsSync(FILE)).toBe(false);
  });
});
