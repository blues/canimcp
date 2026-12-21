import fs from 'node:fs';
import path from 'node:path';
import { describe, it, expect } from 'vitest';
import { validateClient, type SupportCell } from '../lib/validate';
import {
  PROVENANCE_BADGE_CLASS,
  PROVENANCE_CLIENT_PAGE_LABEL,
  PROVENANCE_FEATURE_PAGE_LABEL,
  PROVENANCE_MAPS,
  PROVENANCE_SHORT_LABEL,
  PROVENANCE_VALUES,
  type Provenance,
} from '../src/lib/provenance';
import { statusColorClass, type Status } from '../src/lib/matrix';

// lib/validate.ts keeps its own union, because lib/ does not import from src/.
// `npx astro check` fails here if the two unions drift apart.
type Same<A, B> = [A] extends [B] ? ([B] extends [A] ? true : false) : false;
const validatorUnionMatches: Same<NonNullable<SupportCell['provenance']>, Provenance> = true;

const schema = JSON.parse(
  fs.readFileSync(path.join(process.cwd(), 'schema/client.schema.json'), 'utf8'),
);

function cellWith(provenance: string) {
  return {
    id: 'x',
    title: 'X',
    url: 'https://x.example',
    support: { 'tools.call': { status: 'yes', source: 'https://x.example/run', provenance } },
  };
}

/** The colour family of a class list's first `bg-` utility, such as "emerald". */
function colourFamily(classes: string): string | undefined {
  return /(?:^|\s)bg-([a-z]+)-\d/.exec(classes)?.[1];
}

describe('provenance values', () => {
  it('match the schema enum and the validator union', () => {
    expect(validatorUnionMatches).toBe(true);
    expect(schema.definitions.cell.properties.provenance.enum).toEqual([
      ...PROVENANCE_VALUES,
    ]);
  });

  it('include observed, which the validator accepts', () => {
    expect(PROVENANCE_VALUES).toContain('observed');
    expect(() => validateClient(cellWith('observed'))).not.toThrow();
  });

  it('reject a misspelled value', () => {
    expect(() => validateClient(cellWith('observd'))).toThrow(/provenance/);
  });
});

describe('provenance label maps', () => {
  it.each(Object.entries(PROVENANCE_MAPS))('%s has an entry for every value', (name, map) => {
    for (const value of PROVENANCE_VALUES) {
      expect(
        (map as Record<string, string>)[value],
        `${name} has no entry for "${value}"`,
      ).toBeTruthy();
    }
  });

  it('label observed as "Observed (probe)" everywhere', () => {
    for (const map of [
      PROVENANCE_SHORT_LABEL,
      PROVENANCE_CLIENT_PAGE_LABEL,
      PROVENANCE_FEATURE_PAGE_LABEL,
    ]) {
      expect((map as Record<string, string>)['observed']).toBe('Observed (probe)');
    }
  });

  it('keep the wording each page used before the maps were shared', () => {
    const existing = ['manual', 'conformance', 'apify', 'submission'] as const;
    const pick = (map: Record<Provenance, string>) => existing.map((value) => map[value]);
    expect(pick(PROVENANCE_SHORT_LABEL)).toEqual([
      'Manual',
      'Conformance',
      'Apify import',
      'Submission',
    ]);
    expect(pick(PROVENANCE_CLIENT_PAGE_LABEL)).toEqual([
      'Manual',
      'Conformance test',
      'Automated crawl',
      'Community submission',
    ]);
    expect(pick(PROVENANCE_FEATURE_PAGE_LABEL)).toEqual([
      'Manually verified',
      'Conformance test',
      'Automated (Apify)',
      'Community submission',
    ]);
  });

  it('give observed a badge colour outside the status palette and unlike conformance', () => {
    const statuses: Status[] = ['yes', 'partial', 'no', 'unknown'];
    const statusFamilies = statuses.map((status) => colourFamily(statusColorClass(status)));
    const observed = colourFamily((PROVENANCE_BADGE_CLASS as Record<string, string>)['observed'] ?? '');
    expect(observed).toBe('slate');
    expect(statusFamilies).not.toContain(observed);
    expect(observed).not.toBe(colourFamily(PROVENANCE_BADGE_CLASS.conformance));
  });
});
