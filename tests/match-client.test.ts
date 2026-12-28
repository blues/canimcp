import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import YAML from 'yaml';
import { describe, it, expect } from 'vitest';
import { assertUniqueAliases, createClientFinder } from '../lib/match-client';
import { loadClients } from '../lib/build';
import { validateClient, type ClientRecord } from '../lib/validate';
import { applyConformanceReport } from '../scripts/ingest-conformance';

function client(id: string, rest: Partial<ClientRecord> = {}): ClientRecord {
  return { id, title: id, url: `https://${id}.example`, ...rest };
}

describe('createClientFinder', () => {
  it('finds a client by an alias', () => {
    const find = createClientFinder([client('acme', { aliases: ['acme-v1', 'acme-v2'] })]);
    expect(find('acme-v1')?.id).toBe('acme');
    expect(find('acme-v2')?.id).toBe('acme');
    expect(find('acme-v3')).toBeUndefined();
  });

  it('tries clientInfo_name, then id, then alias, then slug', () => {
    const byName = client('a', { clientInfo_name: 'same' });
    const byId = client('same');
    const byAlias = client('c', { aliases: ['same', 'My Client'] });
    const bySlug = client('d', { clientInfo_name: 'my-client' });

    expect(createClientFinder([byAlias, byId, byName])('same')?.id).toBe('a');
    expect(createClientFinder([byAlias, byId])('same')?.id).toBe('same');
    expect(createClientFinder([bySlug, byAlias])('My Client')?.id).toBe('c');
    expect(createClientFinder([bySlug])('My Client')?.id).toBe('d');
  });

  it('matches an alias exactly, not by its slug', () => {
    const find = createClientFinder([client('acme', { aliases: ['Acme Desktop'] })]);
    expect(find('acme-desktop')).toBeUndefined();
  });
});

describe('aliases on client records', () => {
  it('accepts a list of names and rejects an empty name, an empty list or a repeat', () => {
    expect(() => validateClient(client('a', { aliases: ['a-v1'] }))).not.toThrow();
    expect(() => validateClient(client('a', { aliases: [''] }))).toThrow(/aliases/);
    expect(() => validateClient(client('a', { aliases: [] }))).toThrow(/aliases/);
    expect(() => validateClient(client('a', { aliases: ['x', 'x'] }))).toThrow(/aliases/);
  });

  it.each([
    ['clientInfo_name', client('b', { clientInfo_name: 'taken' })],
    ['id', client('taken')],
    ['alias', client('b', { aliases: ['taken'] })],
    ["clientInfo_name's slug", client('b', { clientInfo_name: 'Taken' })],
  ])("rejects an alias that is another client's %s", (_field, other) => {
    const claimant = client('a', { aliases: ['taken'] });
    expect(() => assertUniqueAliases([claimant, other])).toThrow(/"taken"/);
    expect(() => assertUniqueAliases([other, claimant])).toThrow(/"taken"/);
  });

  it('fails the build when two client files clash', () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'canimcp-'));
    try {
      for (const record of [client('a', { aliases: ['b'] }), client('b')]) {
        fs.writeFileSync(path.join(dir, `${record.id}.yaml`), YAML.stringify(record));
      }
      expect(() => loadClients(dir)).toThrow(/alias "b"/);
    } finally {
      fs.rmSync(dir, { recursive: true });
    }
  });

  it("allows an alias that repeats the client's own name", () => {
    expect(() =>
      assertUniqueAliases([client('a', { clientInfo_name: 'a-app', aliases: ['a', 'a-app'] })]),
    ).not.toThrow();
  });

  it('gives the conformance ingester aliases too', () => {
    const { patches, unmatched } = applyConformanceReport(
      {
        run_date: '2026-12-27',
        spec_version: '2025-11-25',
        results: [
          { clientInfo_name: 'acme-v1', features: [{ feature_id: 'tools.call', outcome: 'pass' }] },
        ],
      },
      [client('acme', { aliases: ['acme-v1'] })],
    );
    expect(unmatched).toEqual([]);
    expect(patches['acme'].support!['tools.call'].status).toBe('yes');
  });
});

describe('the MCP Inspector record', () => {
  it.each(['inspector-client', 'mcp-inspector'])('is found as %s', (name) => {
    expect(createClientFinder(loadClients('data/clients'))(name)?.id).toBe('mcp-inspector');
  });
});
