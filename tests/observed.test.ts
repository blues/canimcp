import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { h } from 'preact';
import { render } from 'preact-render-to-string';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import YAML from 'yaml';
import { buildMatrix, loadObservations } from '../lib/build';
import { loadFeatures } from '../lib/features';
import type { ClientObservations, StagedObservation } from '../lib/observations';
import type { ClientRecord } from '../lib/validate';
import CellDetail from '../src/components/CellDetail';
import Legend from '../src/components/Legend';
import MatrixTable from '../src/components/MatrixTable';
import type { MatrixBundle } from '../src/lib/matrix';
import { OBSERVED_DESCRIPTION, OBSERVED_MARKER_CLASS, OBSERVED_TITLE } from '../src/lib/observed';

const taxonomy = loadFeatures();

const REPORT_URL = `https://github.com/schalkneethling/canimcp-probe/blob/${'a'.repeat(40)}/reports/2026-12-28.json`;

const observation = (over: Partial<StagedObservation> = {}): StagedObservation => ({
  feature_id: 'roots.list',
  evidence: { kind: 'declared_capability', name: 'roots' },
  shape_id: '0cb0ee099c0fde78',
  clientInfo_name: 'client-a',
  version: '2.1.333',
  protocol_revision: '2025-11-25',
  reporters: 1,
  requests: 7,
  first_seen: '2026-12-14',
  last_seen: '2026-12-16',
  ...over,
});

const CLIENTS: ClientRecord[] = [
  {
    id: 'a',
    title: 'Client A',
    url: 'https://a.example',
    support: { 'tools.call': { status: 'yes' }, 'tools.list': { status: 'no' } },
  },
  { id: 'b', title: 'Client B', url: 'https://b.example' },
];

const STAGED: ClientObservations = {
  client_id: 'a',
  report_url: REPORT_URL,
  observations: [
    observation(),
    observation({ shape_id: '1cb0ee099c0fde78', version: null, requests: 3 }),
    observation({ feature_id: 'tools.call', evidence: { kind: 'called_method', name: 'tools/call' } }),
    observation({ feature_id: 'tools.list', evidence: { kind: 'called_method', name: 'tools/list' } }),
  ],
};

const build = (observations: ClientObservations[] = [STAGED]) =>
  buildMatrix(CLIENTS, taxonomy, observations);

describe('the observed map in the bundle', () => {
  it('holds the staged evidence and leaves the status unknown', () => {
    const bundle = build();
    expect(bundle.matrix['a']['roots.list']).toEqual({ status: 'unknown' });
    expect(bundle.observed['a']?.['roots.list']).toEqual({
      report_url: REPORT_URL,
      observations: STAGED.observations.slice(0, 2),
    });
    expect(bundle.observed['a']['tools.call'].observations).toEqual([STAGED.observations[2]]);
  });

  it('has nothing for a client without a staging file, and changes no cell', () => {
    const bundle = build();
    expect(Object.keys(bundle.observed)).toEqual(['a']);
    expect(bundle.matrix).toEqual(build([]).matrix);
    expect(build([]).observed).toEqual({});
  });
});

describe('loadObservations', () => {
  let dir: string;
  beforeEach(() => {
    dir = fs.mkdtempSync(path.join(os.tmpdir(), 'canimcp-observed-'));
  });
  afterEach(() => fs.rmSync(dir, { recursive: true }));

  const write = (name: string, data: unknown) =>
    fs.writeFileSync(path.join(dir, name), YAML.stringify(data));
  const load = (from = dir) => loadObservations(from, CLIENTS, taxonomy);

  it('reads every staging file', () => {
    write('a.yaml', STAGED);
    write('b.yaml', { ...STAGED, client_id: 'b' });
    fs.writeFileSync(path.join(dir, 'README.md'), 'not a staging file');
    expect(load()).toEqual([STAGED, { ...STAGED, client_id: 'b' }]);
  });

  it('returns nothing when no report has been ingested yet', () => {
    expect(load(path.join(dir, 'missing'))).toEqual([]);
  });

  it('names the file that is not valid', () => {
    write('a.yaml', { ...STAGED, observations: [] });
    expect(() => load()).toThrow(/a\.yaml.*must NOT have fewer than 1 items/s);
  });

  it('rejects a file for a client that has no record', () => {
    write('gone.yaml', { ...STAGED, client_id: 'gone' });
    expect(() => load()).toThrow(/gone\.yaml.*no client/s);
  });

  it('rejects a file whose name is not its client id', () => {
    write('b.yaml', STAGED);
    expect(() => load()).toThrow(/b\.yaml.*"a"/s);
  });

  it.each([
    'javascript:alert(1)',
    REPORT_URL.replace('a'.repeat(40), 'main'),
    REPORT_URL.replace('github.com', 'github.com.example'),
    `javascript:alert(1)//${REPORT_URL}`,
    `${REPORT_URL}/../elsewhere`,
  ])('rejects a report link that is not pinned to a commit: %s', (report_url) => {
    write('a.yaml', { ...STAGED, report_url });
    expect(() => load()).toThrow(/report_url must match pattern/);
  });
});

/** Every matrix cell, by client and feature. */
function renderCells(bundle: MatrixBundle) {
  const html = render(
    h(MatrixTable, {
      categories: bundle.features,
      clients: bundle.clients,
      matrix: bundle.matrix,
      observed: bundle.observed,
    }),
  );
  const cells = new Map<string, { html: string; name: string }>();
  for (const [cell, client, feature] of html.matchAll(
    /<td data-client-id="([^"]+)" data-feature-id="([^"]+)".*?<\/td>/gs,
  )) {
    cells.set(`${client}/${feature}`, {
      html: cell,
      name: /aria-label="([^"]*)"/.exec(cell)?.[1] ?? '',
    });
  }
  return { html, cells };
}

describe('the matrix', () => {
  it('marks an unknown cell that has staged evidence', () => {
    const cell = renderCells(build()).cells.get('a/roots.list')!;
    expect(cell.html).toContain('data-status="unknown"');
    expect(cell.html).toContain(OBSERVED_MARKER_CLASS);
    expect(cell.name).toMatch(/^Client A — .*: Unknown\. .*observed, not corroborated$/);
  });

  it('leaves every other cell as it is, known cells with evidence included', () => {
    const marked = renderCells(build()).cells;
    const plain = renderCells(build([])).cells;
    expect(marked.size).toBe(plain.size);
    const changed = [...marked.keys()].filter((key) => marked.get(key)!.html !== plain.get(key)!.html);
    expect(changed).toEqual(['a/roots.list']);
  });

  it('has the marker in the legend above the table', () => {
    const { html } = renderCells(build([]));
    const legend = html.slice(0, html.indexOf('<table'));
    expect(legend).toContain(OBSERVED_TITLE);
    expect(legend).toContain(OBSERVED_MARKER_CLASS);
  });
});

describe('the cell detail', () => {
  const detail = (featureId: string, over?: MatrixBundle['observed'][string][string]) => {
    const bundle = build();
    return render(
      h(CellDetail, {
        client: bundle.clients[0],
        feature: { id: featureId, title: featureId },
        cell: bundle.matrix['a'][featureId],
        evidence: over ?? bundle.observed['a']?.[featureId],
        onClose: () => {},
      }),
    );
  };

  it('shows the evidence of each shape and links to the pinned report', () => {
    const html = detail('roots.list');
    expect(html).toContain(OBSERVED_TITLE);
    expect(html).toContain(OBSERVED_DESCRIPTION);
    expect(html).toContain('Declared capability (a claim)');
    expect(html).toContain('7 requests, 1 reporter<');
    expect(html).toContain('3 requests, 1 reporter<');
    expect(html).toContain('2.1.333');
    expect(html).toContain('Not published');
    expect(html).toContain('2025-11-25');
    expect(html).toContain('client-a');
    expect(html).toContain(`href="${REPORT_URL}"`);
    expect(html).not.toContain('No additional detail');
  });

  it.each([
    ['called_method', 'Method the client called (behavior)'],
    ['request_format', 'Format of the client’s requests (behavior)'],
  ] as const)('says in words that %s is behavior', (kind, words) => {
    const html = detail('roots.list', {
      report_url: REPORT_URL,
      observations: [observation({ evidence: { kind, name: 'the-name' } })],
    });
    expect(html).toContain(words);
    expect(html).toContain('the-name');
    expect(html).not.toContain('a claim');
  });

  const detailOf = (over: Partial<StagedObservation>) =>
    detail('roots.list', { report_url: REPORT_URL, observations: [observation(over)] });

  it('does not repeat text that is not a version', () => {
    const html = detailOf({ version: 'Visit example.com for a prize' });
    expect(html).not.toContain('example.com');
    expect(html).toContain('Not a version number');
  });

  it('says when the protocol revision belongs to the connection of mcp-remote', () => {
    expect(detailOf({ clientInfo_name: 'client-a (via mcp-remote 0.1.38)' })).toContain(
      'Protocol revision (of mcp-remote)',
    );
    expect(detailOf({})).toContain('Protocol revision:');
  });

  it('says nothing about observations for a cell without evidence', () => {
    const html = detail('auth.oauth');
    expect(html).not.toContain(OBSERVED_TITLE);
    expect(html).toContain('No additional detail');
  });
});

describe('the legend', () => {
  it('explains the marker in one sentence', () => {
    const html = render(h(Legend, {}));
    expect(html).toContain(OBSERVED_TITLE);
    expect(html).toContain(OBSERVED_DESCRIPTION);
    expect(html).toContain(OBSERVED_MARKER_CLASS);
  });
});
