import { describe, it, expect } from 'vitest';
import YAML from 'yaml';
import { mapSupport, mergeNewCells } from '../scripts/import-apify';

describe('import-apify mapSupport: elicitation', () => {
  it('maps a bare `elicitation: {}` to form mode only', () => {
    const support = mapSupport({ elicitation: {} });
    expect(support['elicitation.create']?.status).toBe('yes');
    expect(support['elicitation.url']).toBeUndefined();
  });

  it('maps `url: {}` (the wire format) to elicitation.url', () => {
    const support = mapSupport({ elicitation: { form: {}, url: {} } });
    expect(support['elicitation.create']?.status).toBe('yes');
    expect(support['elicitation.url']?.status).toBe('yes');
    expect(support['elicitation.url']?.provenance).toBe('apify');
  });

  it('still maps `url: true`', () => {
    expect(mapSupport({ elicitation: { url: true } })['elicitation.url']).toBeDefined();
  });

  it('does not map `url: false` or `url: null`', () => {
    expect(mapSupport({ elicitation: { url: false } })['elicitation.url']).toBeUndefined();
    expect(mapSupport({ elicitation: { url: null } })['elicitation.url']).toBeUndefined();
  });

  it('keeps listChanged strict: only `true` maps', () => {
    expect(mapSupport({ tools: { listChanged: true } })['tools.listChanged']).toBeDefined();
    expect(mapSupport({ tools: { listChanged: false } })['tools.listChanged']).toBeUndefined();
    expect(mapSupport({ tools: {} })['tools.listChanged']).toBeUndefined();
  });
});

describe('import-apify mergeNewCells: re-import is add-only', () => {
  const seed = [
    '# Seed-imported from apify/mcp-client-capabilities (Apache-2.0).',
    '# Hand-written note that must survive a re-import.',
    'id: example',
    'usage_rank: 8',
    'support:',
    '  tools.call:',
    '    status: partial',
    '    provenance: manual',
    '    source: https://example.com/docs',
    '  tools.list:',
    '    status: yes',
    '    provenance: apify',
    '    source: https://github.com/apify/mcp-client-capabilities',
    '    last_verified: 2026-02-02',
    '',
  ].join('\n');
  const apifyCell = (last_verified: string) => ({
    status: 'yes',
    provenance: 'apify',
    source: 'https://github.com/apify/mcp-client-capabilities',
    last_verified,
  });

  it('returns the text untouched when there is nothing to add', () => {
    const out = mergeNewCells(seed, {
      'tools.call': apifyCell('2026-09-02'),
      'tools.list': apifyCell('2026-09-02'),
    });
    expect(out.added).toEqual([]);
    expect(out.text).toBe(seed);
  });

  it('adds a missing cell and leaves existing cells, fields and comments alone', () => {
    const out = mergeNewCells(seed, {
      'tools.call': apifyCell('2026-09-02'),
      'elicitation.url': apifyCell('2026-09-02'),
    });
    expect(out.added).toEqual(['elicitation.url']);
    expect(out.text).toContain('# Hand-written note that must survive a re-import.');

    const parsed = YAML.parse(out.text);
    expect(parsed.usage_rank).toBe(8);
    expect(parsed.support['tools.call']).toMatchObject({ status: 'partial', provenance: 'manual' });
    expect(parsed.support['tools.list'].last_verified).toBe('2026-02-02');
    expect(parsed.support['elicitation.url']).toMatchObject({
      status: 'yes',
      provenance: 'apify',
      last_verified: '2026-09-02',
    });
  });
});
