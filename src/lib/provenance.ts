/**
 * canimcp — provenance values and every label map that names them.
 *
 * The UI shows provenance in four places, each with its own wording: the
 * cell detail badge, the matrix filter, the client page and the feature page.
 * The maps live here, typed `Record<Provenance, string>`, so adding a value
 * without a label fails type checking, and tests/provenance.test.ts checks
 * the same at run time and names the map that is missing one.
 *
 * Pure data with no node built-ins, so Preact islands can import it.
 */

/** Every provenance value, in the order the filter lists them. */
export const PROVENANCE_VALUES = [
  'manual',
  'conformance',
  'apify',
  'submission',
  'observed',
] as const;

/** How a given support cell's data was sourced. */
export type Provenance = (typeof PROVENANCE_VALUES)[number];

/** Short label: the cell detail badge and the matrix filter. */
export const PROVENANCE_SHORT_LABEL: Record<Provenance, string> = {
  manual: 'Manual',
  conformance: 'Conformance',
  apify: 'Apify import',
  submission: 'Submission',
  observed: 'Observed (probe)',
};

/** Label on the client page's provenance tag. */
export const PROVENANCE_CLIENT_PAGE_LABEL: Record<Provenance, string> = {
  manual: 'Manual',
  conformance: 'Conformance test',
  apify: 'Automated crawl',
  submission: 'Community submission',
  observed: 'Observed (probe)',
};

/** Label after "Source type:" on the feature page. */
export const PROVENANCE_FEATURE_PAGE_LABEL: Record<Provenance, string> = {
  manual: 'Manually verified',
  conformance: 'Conformance test',
  apify: 'Automated (Apify)',
  submission: 'Community submission',
  observed: 'Observed (probe)',
};

/**
 * Tailwind colour classes for the cell detail badge. `observed` is slate,
 * which no status colour and no other badge uses.
 */
export const PROVENANCE_BADGE_CLASS: Record<Provenance, string> = {
  manual: 'bg-blue-100 text-blue-800 dark:bg-blue-900/40 dark:text-blue-200',
  conformance:
    'bg-emerald-100 text-emerald-800 dark:bg-emerald-900/40 dark:text-emerald-200',
  apify: 'bg-purple-100 text-purple-800 dark:bg-purple-900/40 dark:text-purple-200',
  submission:
    'bg-orange-100 text-orange-800 dark:bg-orange-900/40 dark:text-orange-200',
  observed: 'bg-slate-200 text-slate-800 dark:bg-slate-700/60 dark:text-slate-100',
};

/** Every map above by name, so a test can check each one is complete. */
export const PROVENANCE_MAPS = {
  PROVENANCE_SHORT_LABEL,
  PROVENANCE_CLIENT_PAGE_LABEL,
  PROVENANCE_FEATURE_PAGE_LABEL,
  PROVENANCE_BADGE_CLASS,
} as const;
