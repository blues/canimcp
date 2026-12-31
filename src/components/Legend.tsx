import type { Status } from '../lib/matrix';
import { statusLabel, statusSymbol } from '../lib/matrix';
import { OBSERVED_DESCRIPTION, OBSERVED_MARKER_CLASS, OBSERVED_TITLE } from '../lib/observed';

/**
 * Legend explaining the four support states and the marker for
 * `unknown` cells that the probe has evidence for. Purely presentational — rendered
 * server-side (no hydration needed).
 */
const STATES: Status[] = ['yes', 'partial', 'no', 'unknown'];

const DESCRIPTIONS: Record<Status, string> = {
  yes: 'Feature is supported.',
  partial: 'Partially supported — see the cell note for caveats.',
  no: 'Not supported.',
  unknown: 'Not yet verified — help us by contributing a sourced report.',
};

export default function Legend() {
  return (
    <dl class="flex flex-wrap gap-x-6 gap-y-2 text-sm" aria-label="Support state legend">
      {STATES.map((s) => (
        <div class="flex items-center gap-2" key={s}>
          <dt class="flex items-center gap-1 font-medium">
            <span aria-hidden="true">{statusSymbol(s)}</span>
            <span>{statusLabel(s)}</span>
          </dt>
          <dd class="text-gray-600 dark:text-gray-400">{DESCRIPTIONS[s]}</dd>
        </div>
      ))}
      <div class="flex items-center gap-2">
        <dt class="flex items-center gap-1 font-medium">
          <span class={`h-4 w-4 shrink-0 rounded ${OBSERVED_MARKER_CLASS}`} aria-hidden="true" />
          <span>{OBSERVED_TITLE}</span>
        </dt>
        <dd class="text-gray-600 dark:text-gray-400">{OBSERVED_DESCRIPTION}</dd>
      </div>
    </dl>
  );
}
