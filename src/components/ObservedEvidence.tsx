/** @jsxImportSource preact */
/**
 * ObservedEvidence — what the canimcp probe saw for an `unknown` cell, one
 * list item per shape: what one version of a client sent at one protocol
 * revision. The counts are not added up, because two shapes can share a
 * reporter. Used by the cell detail and, server-rendered, by the client and
 * feature pages.
 */
import { MCP_REMOTE_SUFFIX, PLAIN_VERSION } from '../../lib/observed-text';
import type { ObservedEvidence as Evidence } from '../lib/matrix';
import { EVIDENCE_KIND_LABEL, OBSERVED_DESCRIPTION } from '../lib/observed';

const plural = (n: number, word: string) => `${n} ${word}${n === 1 ? '' : 's'}`;

function versionText(version: string | null): string {
  if (version === null) return 'Not published';
  return PLAIN_VERSION.test(version) ? version : 'Not a version number';
}

function Fact({ label, children }: { label: string; children: preact.ComponentChildren }) {
  return (
    <div class="min-w-0">
      <dt class="inline font-medium">{label}:</dt> <dd class="inline wrap-anywhere">{children}</dd>
    </div>
  );
}

export default function ObservedEvidence({ evidence }: { evidence: Evidence }) {
  return (
    <div class="space-y-2 text-sm text-gray-700 dark:text-gray-300">
      <p>{OBSERVED_DESCRIPTION}</p>
      <ul class="space-y-2">
        {evidence.observations.map((seen) => (
          <li
            key={`${seen.shape_id} ${seen.evidence.name}`}
            class="border-l-2 border-gray-300 pl-3 dark:border-gray-700"
          >
            <p>
              {EVIDENCE_KIND_LABEL[seen.evidence.kind]}:{' '}
              <code class="wrap-anywhere font-mono text-xs">{seen.evidence.name}</code>
            </p>
            <dl class="mt-1 flex flex-wrap gap-x-4 gap-y-0.5 text-xs text-gray-600 dark:text-gray-400">
              <Fact label="Seen">
                {`${plural(seen.requests, 'request')}, ${plural(seen.reporters, 'reporter')}`}
              </Fact>
              <Fact label="Client name sent">{seen.clientInfo_name}</Fact>
              <Fact label="Version sent">{versionText(seen.version)}</Fact>
              {/* mcp-remote made that connection, so the revision is not the client's. */}
              <Fact
                label={
                  MCP_REMOTE_SUFFIX.test(seen.clientInfo_name)
                    ? 'Protocol revision (of mcp-remote)'
                    : 'Protocol revision'
                }
              >
                {seen.protocol_revision}
              </Fact>
            </dl>
          </li>
        ))}
      </ul>
      <a
        href={evidence.report_url}
        target="_blank"
        rel="noopener noreferrer"
        class="inline-block text-xs text-indigo-700 hover:underline dark:text-indigo-300"
      >
        Probe report ↗
      </a>
    </div>
  );
}
