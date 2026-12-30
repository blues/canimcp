/**
 * The staging files in data/observations/: what the canimcp probe saw a client
 * do, before any of it is promoted to the client's record. See
 * docs/observation-format.md.
 */
import fs from 'node:fs';
import path from 'node:path';
import Ajv from 'ajv';
import addFormats from 'ajv-formats';
import { allFeatureIds, loadFeatures, type FeatureTaxonomy } from './features';

/**
 * Why an observation supports a feature. A declared capability is the client's
 * claim. A called method and the format of its requests are what it did.
 */
export type Evidence = {
  kind: 'declared_capability' | 'called_method' | 'request_format';
  name: string;
};

/** One feature, as one shape in the report supports it. */
export type StagedObservation = {
  feature_id: string;
  evidence: Evidence;
  shape_id: string;
  /** The name as the client sent it, which can be an alias or name a proxy. */
  clientInfo_name: string;
  /** null when the client sent no version or the report withholds it. */
  version: string | null;
  protocol_revision: string;
  /** Distinct reporter labels behind this evidence: the method's own count for a called method. */
  reporters: number;
  /** Requests behind this evidence: the method's own count for a called method. */
  requests: number;
  first_seen: string;
  last_seen: string;
};

export type ClientObservations = {
  client_id: string;
  /** Permalink to the report the observations come from. */
  report_url: string;
  observations: StagedObservation[];
};

/** What the site shows for one cell: the entries for its feature and the report they come from. */
export type ObservedEvidence = Pick<ClientObservations, 'report_url' | 'observations'>;

/** A protocol revision that one shape declared over the client's own connection. */
export type ObservedRevision = { protocol_revision: string; reporters: number; requests: number };

/** Everything a report says about the clients it matched. */
export type Staging = {
  /** Staging files, keyed by client id. */
  staged: Record<string, ClientObservations>;
  /** Protocol revisions, keyed by client id. */
  revisions: Record<string, ObservedRevision[]>;
  /** Ids of the clients whose every observation came from the same one reporter. */
  oneReporter: Set<string>;
};

const schema = JSON.parse(
  fs.readFileSync(path.join(process.cwd(), 'schema/client-observations.schema.json'), 'utf8'),
);

const ajv = new Ajv({ allErrors: true, strict: false });
addFormats(ajv);
const validateSchema = ajv.compile<ClientObservations>(schema);

/** Validate a staging file, then check its feature ids. Throws on a problem. */
export function validateClientObservations(
  data: unknown,
  taxonomy: FeatureTaxonomy = loadFeatures(),
): ClientObservations {
  if (!validateSchema(data)) {
    throw new Error(`Staging file failed schema validation: ${ajv.errorsText(validateSchema.errors)}`);
  }
  const known = new Set(allFeatureIds(taxonomy));
  for (const { feature_id } of data.observations) {
    if (!known.has(feature_id)) {
      throw new Error(`Observations of "${data.client_id}" reference unknown feature id: "${feature_id}"`);
    }
  }
  return data;
}
