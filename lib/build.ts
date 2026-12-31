import fs from 'node:fs';
import path from 'node:path';
import YAML from 'yaml';
import { loadFeatures, allFeatureIds, type FeatureTaxonomy } from './features';
import { assertUniqueAliases } from './match-client';
import {
  validateClientObservations,
  type ClientObservations,
  type ObservedEvidence,
} from './observations';
import { validateClient, type ClientRecord, type SupportCell } from './validate';

export interface MatrixBundle {
  spec_version: string;
  generated_at: string;
  features: FeatureTaxonomy['categories'];
  clients: Array<Omit<ClientRecord, 'support'>>;
  /** matrix[clientId][featureId] = cell, every cell explicitly filled. */
  matrix: Record<string, Record<string, SupportCell>>;
  /** observed[clientId][featureId] = staged evidence. Only what the probe saw is here. */
  observed: Record<string, Record<string, ObservedEvidence>>;
}

const UNKNOWN: SupportCell = { status: 'unknown' };

/** Load all client YAML files from a directory, validating each. */
export function loadClients(
  dir: string,
  taxonomy: FeatureTaxonomy = loadFeatures(),
): ClientRecord[] {
  const files = fs
    .readdirSync(dir)
    .filter((f) => f.endsWith('.yaml') || f.endsWith('.yml'));
  const clients: ClientRecord[] = [];
  const seen = new Set<string>();
  for (const f of files) {
    const raw = YAML.parse(fs.readFileSync(path.join(dir, f), 'utf8'));
    const client = validateClient(raw, taxonomy); // throws on invalid
    if (seen.has(client.id)) {
      throw new Error(`Duplicate client id "${client.id}" (file ${f})`);
    }
    seen.add(client.id);
    clients.push(client);
  }
  assertUniqueAliases(clients);
  return clients;
}

/**
 * Load the staging files in data/observations, validating each. A directory
 * that does not exist means that no report has been ingested yet.
 */
export function loadObservations(
  dir: string,
  clients: ClientRecord[],
  taxonomy: FeatureTaxonomy = loadFeatures(),
): ClientObservations[] {
  if (!fs.existsSync(dir)) return [];
  const known = new Set(clients.map((client) => client.id));
  return fs
    .readdirSync(dir)
    .filter((f) => f.endsWith('.yaml'))
    .sort()
    .map((f) => {
      try {
        const raw = YAML.parse(fs.readFileSync(path.join(dir, f), 'utf8'));
        const staged = validateClientObservations(raw, taxonomy);
        if (f !== `${staged.client_id}.yaml`) {
          throw new Error(`The file is for client "${staged.client_id}", so its name is wrong.`);
        }
        if (!known.has(staged.client_id)) {
          throw new Error('There is no client with this id in data/clients. Delete the file.');
        }
        return staged;
      } catch (error) {
        throw new Error(`${path.join(dir, f)}: ${(error as Error).message}`, { cause: error });
      }
    });
}

/** Compile taxonomy + client records + staged observations into the denormalized bundle. */
export function buildMatrix(
  clients: ClientRecord[],
  taxonomy: FeatureTaxonomy = loadFeatures(),
  observations: ClientObservations[] = [],
): MatrixBundle {
  const featureIds = allFeatureIds(taxonomy);
  const matrix: MatrixBundle['matrix'] = {};

  const sorted = [...clients].sort((a, b) => {
    const ar = a.usage_rank ?? Number.POSITIVE_INFINITY;
    const br = b.usage_rank ?? Number.POSITIVE_INFINITY;
    if (ar !== br) return ar - br;
    return a.title.localeCompare(b.title);
  });

  for (const client of sorted) {
    const row: Record<string, SupportCell> = {};
    for (const fid of featureIds) {
      row[fid] = client.support?.[fid] ?? { ...UNKNOWN };
    }
    matrix[client.id] = row;
  }

  // Kept apart from the matrix, so that staged evidence cannot change a status.
  const observed: MatrixBundle['observed'] = {};
  for (const { client_id, report_url, observations: entries } of observations) {
    const row: Record<string, ObservedEvidence> = {};
    for (const entry of entries) {
      row[entry.feature_id] ??= { report_url, observations: [] };
      row[entry.feature_id].observations.push(entry);
    }
    observed[client_id] = row;
  }

  return {
    spec_version: taxonomy.spec_version,
    generated_at: new Date().toISOString(),
    features: taxonomy.categories,
    clients: sorted.map(({ support: _support, ...rest }) => rest),
    matrix,
    observed,
  };
}
