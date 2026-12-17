import { describe, it, expect } from 'vitest';
import { mapSupport } from '../scripts/import-apify';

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
