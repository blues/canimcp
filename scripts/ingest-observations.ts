/**
 * Observation-report ingester.
 *
 * Reads a report from the canimcp probe (schema/observation-report.v1.json),
 * maps the protocol facts in it to canimcp feature ids, and writes the result
 * to data/observations/<client-id>.yaml. What two reporters agree on, or a
 * maintainer approves, it also writes to data/clients. See
 * docs/observation-format.md.
 *
 * The core is two pure functions, `stageObservations` here and
 * `promoteObservations` in lib/promote-observations.ts. `main()` does the file
 * IO and writes nothing until everything has been validated.
 *
 * Usage:
 *   npx tsx scripts/ingest-observations.ts <report.json> <report-url> \
 *     [--promote <client-id>:<feature-id>]...
 */
import fs from 'node:fs';
import path from 'node:path';
import { parseArgs } from 'node:util';
import YAML from 'yaml';
import Ajv from 'ajv';
import addFormats from 'ajv-formats';
import { loadClients } from '../lib/build';
import { allFeatureIds, loadFeatures, type FeatureTaxonomy } from '../lib/features';
import { createClientFinder } from '../lib/match-client';
import {
  validateClientObservations,
  type ClientObservations,
  type Evidence,
  type ObservedRevision,
  type StagedObservation,
  type Staging,
} from '../lib/observations';
import { MCP_REMOTE_SUFFIX } from '../lib/observed-text';
import { describeReview, editClientFile, promoteObservations } from '../lib/promote-observations';
import { describeReportUrl, parseReportUrl, type ReportUrl } from '../lib/report-url';
import { validateClient, type ClientRecord } from '../lib/validate';

// ---------------------------------------------------------------------------
// Report types (the parts of schema/observation-report.v1.json that are read)
// ---------------------------------------------------------------------------

export type ObservationShape = {
  shape_id: string;
  clientInfo_name: string | null;
  clientInfo_suppressed: boolean;
  /** An object stands in for a version that is withheld or was too long. */
  clientInfo_version: string | null | { _withheld: true } | { _truncated: true };
  protocol_revision: string;
  era: 'legacy' | 'modern';
  capabilities: Record<string, unknown> | null;
  methods: Record<string, { requests: number; reporters: number }>;
  requests: number;
  reporters: number;
  first_seen: string;
  last_seen: string;
};

export type ObservationReport = {
  report_version: 1;
  generated_at: string;
  shapes: ObservationShape[];
  clients: { clientInfo_name: string; reporters: number; shape_ids: string[] }[];
};

export type UnmatchedShape = {
  shape_id: string;
  clientInfo_name: string | null;
  reason: 'no client has this name' | 'the name is withheld' | 'the client sent no name';
};

export type StageResult = Staging & {
  /** Shapes that lead to no staging entry because no client matched. */
  unmatched: UnmatchedShape[];
};

// ---------------------------------------------------------------------------
// Mapping: protocol facts to feature ids
// ---------------------------------------------------------------------------

type MappingRow = {
  feature_id: string;
  evidence: Evidence;
  seenIn: (shape: ObservationShape) => boolean;
  /**
   * True for a fact about the connection. When a client connects through
   * mcp-remote, that connection is mcp-remote's, so it says nothing about the
   * client.
   */
  aboutConnection?: true;
};

const isObject = (value: unknown): value is Record<string, unknown> =>
  typeof value === 'object' && value !== null && !Array.isArray(value);

/**
 * A declared top-level capability. Capabilities over 8 KiB are a list of key
 * names in the report, `{ _truncated, keys, keys_complete }`, so they give none.
 */
function capability(shape: ObservationShape, name: string): Record<string, unknown> | undefined {
  const value = shape.capabilities?.[name];
  return isObject(value) ? value : undefined;
}

/** A sub-capability is declared as an object (`"url": {}`); `true` is accepted too. */
function declares(shape: ObservationShape, name: string, nested: string): boolean {
  const value = capability(shape, name)?.[nested];
  return value === true || isObject(value);
}

/** Form mode is declared as `form`, or by an empty `elicitation` object. */
function declaresForm(shape: ObservationShape): boolean {
  const elicitation = capability(shape, 'elicitation');
  if (!elicitation) return false;
  // `_withheld` marks an object whose other keys the probe did not publish, so
  // an object that holds only that key was not empty.
  return Object.keys(elicitation).length === 0 || declares(shape, 'elicitation', 'form');
}

const calledMethod = (feature_id: string, name: string): MappingRow => ({
  feature_id,
  evidence: { kind: 'called_method', name },
  seenIn: (shape) => Object.hasOwn(shape.methods, name),
});

const declaredCapability = (
  feature_id: string,
  name: string,
  seenIn: MappingRow['seenIn'],
): MappingRow => ({ feature_id, evidence: { kind: 'declared_capability', name }, seenIn });

/**
 * The mapping agreed in https://github.com/blues/canimcp/issues/32. These have
 * no row on purpose:
 *   - logging.message, subscriptions.listen: the probe sends no log messages
 *     and no notifications, so it cannot see whether a client handles them.
 *   - tasks.*, skills.*: declaring the extension does not say which of its
 *     features a client supports.
 *   - transport.sse: a GET shows an attempt, not support.
 */
export const MAPPING: readonly MappingRow[] = [
  {
    feature_id: 'core.stateless',
    evidence: { kind: 'request_format', name: 'modern era' },
    seenIn: (shape) => shape.era === 'modern',
    aboutConnection: true,
  },
  { ...calledMethod('core.discovery', 'server/discover'), aboutConnection: true },
  {
    feature_id: 'transport.streamable_http',
    evidence: { kind: 'request_format', name: 'HTTP POST' },
    // The probe only builds a shape from a client that sent it a POST.
    seenIn: () => true,
    aboutConnection: true,
  },
  calledMethod('tools.call', 'tools/call'),
  calledMethod('tools.list', 'tools/list'),
  declaredCapability('sampling.createMessage', 'sampling', (s) => !!capability(s, 'sampling')),
  declaredCapability('sampling.tools', 'sampling.tools', (s) => declares(s, 'sampling', 'tools')),
  declaredCapability('roots.list', 'roots', (s) => !!capability(s, 'roots')),
  declaredCapability('elicitation.create', 'elicitation (form)', declaresForm),
  declaredCapability('elicitation.url', 'elicitation.url', (s) => declares(s, 'elicitation', 'url')),
];

// ---------------------------------------------------------------------------
// Pure core
// ---------------------------------------------------------------------------

/** mcp-remote's connectivity check, which is not a client. */
const MCP_REMOTE_CHECK = 'mcp-remote-fallback-test';

/** Map every shape in a report to staging entries, one per feature and shape. */
export function stageObservations(
  report: ObservationReport,
  clients: ClientRecord[],
  reportUrl: string,
  taxonomy: FeatureTaxonomy = loadFeatures(),
): StageResult {
  const findClient = createClientFinder(clients);
  const byClient = new Map<string, StagedObservation[]>();
  const revisions = new Map<string, ObservedRevision[]>();
  const namesOf = new Map<string, Set<string>>();
  const unmatched: UnmatchedShape[] = [];

  for (const shape of report.shapes) {
    const { shape_id, clientInfo_name } = shape;
    if (clientInfo_name === null) {
      const reason = shape.clientInfo_suppressed ? 'the name is withheld' : 'the client sent no name';
      unmatched.push({ shape_id, clientInfo_name, reason });
      continue;
    }
    if (clientInfo_name === MCP_REMOTE_CHECK) continue;

    const endClientName = clientInfo_name.replace(MCP_REMOTE_SUFFIX, '');
    const proxied = endClientName !== clientInfo_name;
    const client = findClient(endClientName);
    if (!client) {
      unmatched.push({ shape_id, clientInfo_name, reason: 'no client has this name' });
      continue;
    }

    const entries = byClient.get(client.id) ?? [];
    byClient.set(client.id, entries);
    namesOf.set(client.id, (namesOf.get(client.id) ?? new Set()).add(clientInfo_name));
    if (!proxied) {
      const { protocol_revision, reporters, requests } = shape;
      const seen = revisions.get(client.id) ?? [];
      revisions.set(client.id, [...seen, { protocol_revision, reporters, requests }]);
    }
    for (const { feature_id, evidence, seenIn, aboutConnection } of MAPPING) {
      if (!seenIn(shape) || (proxied && aboutConnection)) continue;
      const counts = evidence.kind === 'called_method' ? shape.methods[evidence.name] : shape;
      const version = shape.clientInfo_version;
      entries.push({
        feature_id,
        evidence: { ...evidence },
        shape_id,
        clientInfo_name,
        version: typeof version === 'string' && version !== '' ? version : null,
        protocol_revision: shape.protocol_revision,
        reporters: counts.reporters,
        requests: counts.requests,
        first_seen: shape.first_seen,
        last_seen: shape.last_seen,
      });
    }
  }

  // A fixed order, so that the files change only when an observation does.
  const featureIds = allFeatureIds(taxonomy);
  const staged: StageResult['staged'] = {};
  for (const id of [...byClient.keys()].sort()) {
    const observations = byClient.get(id)!;
    if (observations.length === 0) continue;
    observations.sort(
      (a, b) =>
        featureIds.indexOf(a.feature_id) - featureIds.indexOf(b.feature_id) ||
        (a.shape_id < b.shape_id ? -1 : 1),
    );
    staged[id] = { client_id: id, report_url: reportUrl, observations };
  }

  // The report counts reporters per name, and cannot say whether two names
  // share one, so this is known only for a client that used a single name.
  const reportersOf = new Map(report.clients.map((c) => [c.clientInfo_name, c.reporters]));
  const oneReporter = new Set(
    [...namesOf]
      .filter(([, names]) => names.size === 1 && reportersOf.get([...names][0]) === 1)
      .map(([id]) => id),
  );
  return { staged, revisions: Object.fromEntries(revisions), oneReporter, unmatched };
}

// ---------------------------------------------------------------------------
// File IO (main)
// ---------------------------------------------------------------------------

const SUPPORTED_VERSION = 1;

/** Validate a parsed report against its JSON Schema; throw on failure. */
export function validateObservationReport(data: unknown): ObservationReport {
  // Checked first: another version would fail the schema with errors that hide the reason.
  if (isObject(data) && 'report_version' in data && data.report_version !== SUPPORTED_VERSION) {
    throw new Error(
      `The report has report_version ${JSON.stringify(data.report_version)}. ` +
        `This ingester supports only version ${SUPPORTED_VERSION}.`,
    );
  }
  const schemaPath = path.join(process.cwd(), 'schema/observation-report.v1.json');
  const ajv = new Ajv({ allErrors: true, strict: false });
  addFormats(ajv);
  const validate = ajv.compile<ObservationReport>(JSON.parse(fs.readFileSync(schemaPath, 'utf8')));
  if (!validate(data)) {
    throw new Error(`Observation report failed schema validation: ${ajv.errorsText(validate.errors)}`);
  }
  return data;
}

/**
 * A promoted cell takes its `source` from this URL, so it has to keep
 * resolving to the same file: pinned to a commit, and the report of that day.
 */
function checkReportUrl(url: string, report: ObservationReport): ReportUrl {
  const day = report.generated_at.slice(0, 10);
  const parsed = parseReportUrl(url);
  if (parsed?.day !== day) {
    throw new Error(`The report URL must be ${describeReportUrl(day)}, but is ${JSON.stringify(url)}.`);
  }
  return parsed;
}

/**
 * An older report would bring back evidence that a newer one replaced, so the
 * newest report that any staging file names is the oldest one accepted.
 */
function checkNotOlder({ day }: ReportUrl, dir: string, existing: string[]): void {
  const days = existing.map((name) => {
    const { report_url } = YAML.parse(fs.readFileSync(path.join(dir, name), 'utf8')) as ClientObservations;
    return parseReportUrl(report_url)?.day ?? '';
  });
  const newest = days.sort().at(-1) ?? '';
  if (day < newest) {
    throw new Error(`The report of ${day} is older than the one already ingested, of ${newest}.`);
  }
}

const HEADER =
  '# Generated by scripts/ingest-observations.ts from a canimcp probe report.\n' +
  '# Do not edit: the next report replaces it. See docs/observation-format.md.\n';

const withoutReportUrl = (text: string) => text.replace(/^report_url: .*$/m, '');

/** Throws, so that the command exits with an error, before it writes anything. */
export function main(args: string[]): void {
  const { values, positionals } = parseArgs({
    args,
    allowPositionals: true,
    options: { promote: { type: 'string', multiple: true, default: [] } },
  });
  const [reportArg, reportUrl] = positionals;
  if (!reportArg || !reportUrl || positionals.length > 2) {
    throw new Error(
      'Usage: tsx scripts/ingest-observations.ts <path/to/report.json> <report-url> ' +
        '[--promote <client-id>:<feature-id>]...',
    );
  }
  const report = validateObservationReport(JSON.parse(fs.readFileSync(reportArg, 'utf8')));
  const parsedUrl = checkReportUrl(reportUrl, report);
  if (report.shapes.length === 0) {
    throw new Error('The report has no shapes. Ingesting it would remove every staging file.');
  }
  const dir = path.join(process.cwd(), 'data/observations');
  const existing = fs.existsSync(dir)
    ? fs.readdirSync(dir).filter((f) => f.endsWith('.yaml'))
    : [];
  checkNotOlder(parsedUrl, dir, existing);

  const taxonomy = loadFeatures();
  const clientsDir = path.join(process.cwd(), 'data/clients');
  const clients = loadClients(clientsDir, taxonomy);
  const staging = stageObservations(report, clients, reportUrl, taxonomy);
  const { staged, unmatched } = staging;
  const { changes, reviews } = promoteObservations(
    clients,
    staging,
    values.promote,
    taxonomy.spec_version,
  );

  const files = new Map<string, string>();
  for (const [id, observations] of Object.entries(staged)) {
    validateClientObservations(observations, taxonomy);
    // lineWidth 0 keeps the report URL on one line.
    files.set(`${id}.yaml`, HEADER + YAML.stringify(observations, { lineWidth: 0 }));
  }

  const clientFiles = new Map<string, string>();
  for (const name of fs.readdirSync(clientsDir).filter((f) => /\.ya?ml$/.test(f))) {
    const file = path.join(clientsDir, name);
    const text = fs.readFileSync(file, 'utf8');
    const change = changes[(YAML.parse(text) as ClientRecord).id];
    if (!change) continue;
    const edited = editClientFile(text, change);
    validateClient(YAML.parse(edited), taxonomy);
    clientFiles.set(file, edited);
  }

  // A name is free text from outside. JSON.stringify keeps it on one line, so
  // that it cannot start a GitHub Actions workflow command.
  for (const { shape_id, clientInfo_name, reason } of unmatched) {
    console.warn(
      `[ingest-observations] shape ${shape_id} (${JSON.stringify(clientInfo_name)}) skipped: ${reason}.`,
    );
  }
  for (const review of reviews) console.warn(describeReview(review));

  for (const [file, text] of clientFiles) fs.writeFileSync(file, text, 'utf8');

  fs.mkdirSync(dir, { recursive: true });
  let written = 0;
  for (const [name, text] of files) {
    const file = path.join(dir, name);
    // With the same observations, the earlier permalink is still right.
    if (
      existing.includes(name) &&
      withoutReportUrl(fs.readFileSync(file, 'utf8')) === withoutReportUrl(text)
    ) {
      continue;
    }
    fs.writeFileSync(file, text, 'utf8');
    written++;
  }
  // The files hold what the newest report says, so a client it no longer has loses its file.
  const removed = existing.filter((name) => !files.has(name));
  for (const name of removed) fs.rmSync(path.join(dir, name));

  console.log(
    `[ingest-observations] done: ${written} staging file(s) written, ` +
      `${files.size - written} unchanged, ${removed.length} removed; ` +
      `${clientFiles.size} client file(s) updated; ` +
      `${reviews.length} review(s) needed, ${unmatched.length} shape(s) unmatched.`,
  );
}

// Only run main() when invoked directly (not when imported by tests).
if (process.argv[1] && path.resolve(process.argv[1]) === path.resolve(import.meta.filename)) {
  main(process.argv.slice(2));
}
