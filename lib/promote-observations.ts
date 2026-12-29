/**
 * Promotion: decides which staged observations may change a client's record.
 * The rules are in CONTRIBUTING.md, "Observed cells". Nothing here reads or
 * writes a file.
 */
import { isDeepStrictEqual } from 'node:util';
import YAML from 'yaml';
import { loadFeatures } from './features';
import type { Evidence, Staging, StagedObservation } from './observations';
import type { ClientRecord, SupportCell } from './validate';

/** What to write to one client's record. */
export type ClientChange = {
  cells: Record<string, SupportCell>;
  protocolVersion?: string;
};

/** A line for a maintainer: something was observed and not written. */
export type Review = {
  client_id: string;
  /** A feature id, or `protocolVersion`. */
  target: string;
  observed: string;
  /** The evidence with the most reporters. */
  reporters: number;
  requests: number;
  otherShapes: number;
  existing: string;
  reason: string;
};

export type PromotionResult = {
  /** Keyed by client id. Only clients with something to write are here. */
  changes: Record<string, ClientChange>;
  reviews: Review[];
};

/** Distinct reporter labels that one shape needs. Counts of two shapes never add up. */
const REPORTERS_NEEDED = 2;

const PROTOCOL_VERSION = 'protocolVersion';

/**
 * Versions a client sends in every release, by client id. They say nothing
 * about which release was seen, so they are not written to `version_tested`.
 */
const FIXED_VERSIONS: ReadonlyMap<string, string> = new Map([['cursor-vscode', '1.0.0']]);

/** The form a real version has. The probe reports any text that two reporters sent. */
const PLAIN_VERSION = /^[A-Za-z0-9.+_-]{1,64}$/;

const HUMAN_OR_TESTED: ReadonlySet<SupportCell['provenance']> = new Set([
  'manual',
  'submission',
  'conformance',
]);

const EVIDENCE_LABEL: Record<Evidence['kind'], string> = {
  declared_capability: 'Declared capability',
  called_method: 'Called method',
  request_format: 'Request format',
};

type Counts = { reporters: number; requests: number };

const isCorroborated = ({ reporters }: Counts) => reporters >= REPORTERS_NEEDED;

/** The entry with the most reporters, then the most requests. */
const strongest = <T extends Counts>(entries: T[]): T =>
  [...entries].sort((a, b) => b.reporters - a.reporters || b.requests - a.requests)[0];

const plural = (n: number, word: string) => `${n} ${word}${n === 1 ? '' : 's'}`;

const alsoIn = (otherShapes: number) =>
  otherShapes === 0 ? '' : `; also in ${plural(otherShapes, 'other shape')}`;

function buildCell(
  clientId: string,
  entries: StagedObservation[],
  source: string,
  approved: boolean,
): SupportCell {
  const best = strongest(entries);
  const versions = new Set(
    entries
      .map((e) => e.version)
      .filter((v) => v !== null)
      .filter((v) => PLAIN_VERSION.test(v)),
  );
  versions.delete(FIXED_VERSIONS.get(clientId) ?? '');
  const lastSeen = entries.map((e) => e.last_seen).sort();
  return {
    status: 'yes',
    provenance: 'observed',
    source,
    last_verified: lastSeen[lastSeen.length - 1],
    ...(versions.size > 0 && {
      version_tested: [...versions]
        .sort((a, b) => a.localeCompare(b, 'en', { numeric: true }))
        .join(', '),
    }),
    // No request count: it would rewrite the cell each time the client is used.
    notes:
      `${EVIDENCE_LABEL[best.evidence.kind]}: ${best.evidence.name}. ` +
      `${plural(best.reporters, 'reporter')}${alsoIn(entries.length - 1)}.` +
      (approved ? ' Approved by a maintainer.' : ''),
  };
}

/** Whether two cells differ in more than which report they link to. */
const saysTheSame = (a: SupportCell, b: SupportCell) =>
  isDeepStrictEqual({ ...a, source: '' }, { ...b, source: '' });

/**
 * Apply the corroboration gate and the merge policy.
 *
 * @param approved What a maintainer approved, as `<client-id>:<feature-id>` or
 *   `<client-id>:protocolVersion=<revision>`. An approval stands in for the second
 *   reporter. It does not override the merge policy.
 */
export function promoteObservations(
  clients: ClientRecord[],
  staging: Staging,
  approved: string[] = [],
  trackedRevision: string = loadFeatures().spec_version,
): PromotionResult {
  const changes: PromotionResult['changes'] = {};
  const reviews: Review[] = [];
  const unusedApprovals = new Set(approved);

  for (const [client_id, { report_url, observations }] of Object.entries(staging.staged)) {
    const client = clients.find((c) => c.id === client_id)!;
    const change: ClientChange = { cells: {} };
    const needsApproval =
      "It needs two reporters in one shape or a maintainer's approval." +
      (staging.oneReporter.has(client_id)
        ? ' Every observation of this client is from one reporter.'
        : '');
    const review = (
      target: string,
      observed: string,
      entries: Counts[],
      existing: string,
      reason: string,
    ) => {
      const { reporters, requests } = strongest(entries);
      const otherShapes = entries.length - 1;
      reviews.push({ client_id, target, observed, reporters, requests, otherShapes, existing, reason });
    };

    for (const feature_id of new Set(observations.map((o) => o.feature_id))) {
      const isApproved = unusedApprovals.delete(`${client_id}:${feature_id}`);
      const entries = observations.filter((o) => o.feature_id === feature_id);
      const corroborated = entries.filter(isCorroborated);
      const existing: SupportCell = client.support?.[feature_id] ?? { status: 'unknown' };
      const { status, provenance } = existing;
      const described = provenance ? `${status} (${provenance})` : status;

      const reviewLeftAlone = () =>
        review(feature_id, 'yes', entries, described, 'The existing cell was left as it is.');

      const isProtected = HUMAN_OR_TESTED.has(provenance);
      if (status !== 'yes' && (status !== 'unknown' || isProtected)) {
        reviewLeftAlone();
        continue;
      }
      // Agrees already. Without a provenance, a person wrote it.
      if (status === 'yes' && (isProtected || !provenance)) {
        if (isApproved) reviewLeftAlone();
        continue;
      }

      if (corroborated.length === 0 && !isApproved) {
        if (status === 'yes') continue; // agrees already
        review(feature_id, 'yes', entries, described, needsApproval);
        continue;
      }
      const cell =
        corroborated.length > 0
          ? buildCell(client_id, corroborated, report_url, false)
          : buildCell(client_id, entries, report_url, true);
      if (provenance === 'observed' && (existing.last_verified ?? '') > cell.last_verified!) {
        if (isApproved) reviewLeftAlone(); // the evidence in this report is older
        continue;
      }
      if (!saysTheSame(cell, existing)) change.cells[feature_id] = cell;
    }

    const revisions = staging.revisions[client_id] ?? [];
    const seen = [...new Set(revisions.map((r) => r.protocol_revision))].sort();
    const approvedRevisions = new Set(
      seen.filter((r) => unusedApprovals.delete(`${client_id}:${PROTOCOL_VERSION}=${r}`)),
    );
    // The probe takes any date as a revision, so one that canimcp does not know
    // yet needs a person, whatever its count.
    const passed = new Set(
      revisions
        .filter((r) => isCorroborated(r) && r.protocol_revision <= trackedRevision)
        .map((r) => r.protocol_revision),
    );
    const current = client.protocolVersion ?? '';
    const promoted = seen.filter((r) => approvedRevisions.has(r) || passed.has(r)).at(-1) ?? '';
    if (promoted > current) change.protocolVersion = promoted;

    const recorded = change.protocolVersion ?? current;
    for (const revision of seen) {
      // An older revision is normal next to a newer one, unless it was approved.
      const isOlder = revision < recorded;
      const isNewest = revision === seen.at(-1);
      if (revision === recorded || (isOlder && !isNewest && !approvedRevisions.has(revision))) {
        continue;
      }
      const reason = isOlder
        ? 'The observed revision is older, so the record was left as it is.'
        : revision > trackedRevision
          ? `It is newer than ${trackedRevision}, the revision canimcp tracks, so it needs a maintainer's approval.`
          : needsApproval;
      const entries = revisions.filter((r) => r.protocol_revision === revision);
      review(PROTOCOL_VERSION, revision, entries, recorded || 'none', reason);
    }

    if (Object.keys(change.cells).length > 0 || change.protocolVersion) changes[client_id] = change;
  }

  if (unusedApprovals.size > 0) {
    const names = [...unusedApprovals].map((name) => JSON.stringify(name)).join(', ');
    throw new Error(
      `Nothing was observed for ${names}. Use <client-id>:<feature-id> or <client-id>:${PROTOCOL_VERSION}=<revision>.`,
    );
  }
  return { changes, reviews };
}

/** The line a review prints. The workflow that opens the pull request looks for its prefix. */
export function describeReview(review: Review): string {
  const { client_id, target, observed, existing, reason } = review;
  const counts = `${plural(review.reporters, 'reporter')}, ${plural(review.requests, 'request')}`;
  return (
    `[review needed] ${client_id} / ${target}: observed ${observed} ` +
    `(${counts}${alsoIn(review.otherShapes)}), existing ${existing}. ${reason}`
  );
}

/**
 * Apply a change to a client file's text. Everything else stays as it was,
 * comments included. Some files wrap long lines and some do not, so this uses
 * the line width that reproduces the file, or the default if neither does.
 */
export function editClientFile(text: string, { cells, protocolVersion }: ClientChange): string {
  const doc = YAML.parseDocument(text);
  const lineWidth = [80, 0].find((width) => doc.toString({ lineWidth: width }) === text) ?? 80;
  for (const [feature_id, cell] of Object.entries(cells)) {
    doc.setIn(['support', feature_id], doc.createNode(cell));
  }
  if (protocolVersion && doc.has(PROTOCOL_VERSION)) {
    doc.set(PROTOCOL_VERSION, protocolVersion);
  } else if (protocolVersion && YAML.isMap(doc.contents)) {
    // `set` would put a new field at the end, after `support`.
    const { items } = doc.contents;
    const after = doc.has('clientInfo_name') ? 'clientInfo_name' : 'url';
    const index = items.findIndex(({ key }) => YAML.isScalar(key) && key.value === after);
    items.splice(index + 1, 0, doc.createPair(PROTOCOL_VERSION, protocolVersion));
  }
  return doc.toString({ lineWidth });
}
