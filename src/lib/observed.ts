/**
 * canimcp — staged evidence on `unknown` cells.
 *
 * The probe's observations wait in data/observations/ until a second reporter
 * or a maintainer confirms them (CONTRIBUTING.md, "Observed cells"). Until
 * then the cell stays `unknown`, and the site marks it with what is here.
 *
 * Pure data and helpers with no node built-ins, so Preact islands can import it.
 */
import type { ObservedEvidence, ObservedMap, SupportCell } from './matrix';

/** Ends the accessible name of a marked cell. */
export const OBSERVED_LABEL = 'observed, not corroborated';

/** The same words where they start a line: the legend and the headings. */
export const OBSERVED_TITLE = 'Observed, not corroborated';

/** The one-sentence explanation in the legend and with the evidence. */
export const OBSERVED_DESCRIPTION =
  'The canimcp probe saw signs of support, but they are not confirmed yet.';

/**
 * The marker. The dashes set it apart without color, and both colors have at
 * least 3:1 contrast against the `unknown` background.
 */
export const OBSERVED_MARKER_CLASS =
  'border-2 border-dashed border-slate-500 dark:border-slate-400';

/** The evidence kind in words, and whether it is a claim or behavior. */
export const EVIDENCE_KIND_LABEL: Record<
  ObservedEvidence['observations'][number]['evidence']['kind'],
  string
> = {
  declared_capability: 'Declared capability (a claim)',
  called_method: 'Method the client called (behavior)',
  request_format: 'Format of the client’s requests (behavior)',
};

/** The staged evidence to show for a cell: none once its status is known. */
export function uncorroborated(
  observed: ObservedMap,
  clientId: string,
  featureId: string,
  cell: SupportCell,
): ObservedEvidence | undefined {
  return cell.status === 'unknown' ? observed[clientId]?.[featureId] : undefined;
}
