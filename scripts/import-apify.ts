/**
 * Import seed data from apify/mcp-client-capabilities (Apache-2.0).
 *
 * The Apify dataset is coarse (presence-of-capability, no sub-feature
 * granularity, no sourcing). We map CONSERVATIVELY: presence of a capability
 * implies the base call/list features are supported; explicit nested
 * `listChanged: true` maps to the corresponding listChanged feature. Anything
 * we cannot infer is LEFT OUT (defaults to `unknown` at build time). Every
 * imported cell carries `provenance: apify` + a `source` + `last_verified`.
 *
 * Re-running is safe: a new upstream client gets a new seed file, an existing
 * seed file only gains cells it does not have, and a manually-curated file (no
 * seed header) is skipped. Existing cells are never rewritten.
 *
 * Run: tsx scripts/import-apify.ts
 * A manual review pass (git diff) is required after running — see Task 1.5.
 */
import fs from 'node:fs';
import path from 'node:path';
import YAML from 'yaml';

const APIFY_RAW =
  'https://raw.githubusercontent.com/apify/mcp-client-capabilities/master/src/mcp_client_capabilities/mcp-clients.json';
const APIFY_SOURCE = 'https://github.com/apify/mcp-client-capabilities';
// Last commit date of mcp-clients.json at import time.
const LAST_VERIFIED = '2026-09-02';

interface ApifyCap {
  [key: string]: unknown;
}
interface ApifyClient {
  protocolVersion?: string;
  title?: string;
  url?: string;
  [cap: string]: unknown;
}

function slugify(key: string): string {
  return key
    .toLowerCase()
    .replace(/^@/, '')
    .replace(/[^a-z0-9._-]+/g, '-')
    .replace(/^-+|-+$/g, '')
    .replace(/-{2,}/g, '-');
}

function cell(status = 'yes') {
  return { status, provenance: 'apify', source: APIFY_SOURCE, last_verified: LAST_VERIFIED };
}

/** Conservative capability-key → feature-id mapping. */
export function mapSupport(client: ApifyClient): Record<string, ReturnType<typeof cell>> {
  const support: Record<string, ReturnType<typeof cell>> = {};
  const has = (k: string) => Object.prototype.hasOwnProperty.call(client, k);
  const nested = (k: string, n: string) =>
    has(k) && typeof client[k] === 'object' && client[k] !== null &&
    (client[k] as ApifyCap)[n] === true;
  // Sub-capabilities the wire format declares as objects (`"url": {}`), where
  // presence is the signal. `false` and `null` still mean "not declared".
  const declared = (k: string, n: string) => {
    if (!has(k) || typeof client[k] !== 'object' || client[k] === null) return false;
    const v = (client[k] as ApifyCap)[n];
    return v !== undefined && v !== null && v !== false;
  };

  if (has('tools')) {
    support['tools.call'] = cell();
    support['tools.list'] = cell();
    if (nested('tools', 'listChanged')) support['tools.listChanged'] = cell();
  }
  if (has('resources')) {
    support['resources.read'] = cell();
    support['resources.list'] = cell();
    if (nested('resources', 'listChanged')) support['resources.listChanged'] = cell();
    if (nested('resources', 'subscribe')) support['resources.subscribe'] = cell();
  }
  if (has('prompts')) {
    support['prompts.get'] = cell();
    support['prompts.list'] = cell();
  }
  if (has('sampling')) {
    support['sampling.createMessage'] = cell();
  }
  if (has('roots')) {
    support['roots.list'] = cell();
  }
  if (has('elicitation')) {
    support['elicitation.create'] = cell();
    // Explicit `elicitation.url` sub-key ⇒ URL-mode elicitation (2025-11-25).
    // A bare `elicitation: {}` is form-mode only (spec backcompat) and says
    // nothing about URL mode, so we only map when the key is explicitly present.
    if (declared('elicitation', 'url')) support['elicitation.url'] = cell();
  }
  // NOTE: Apify has no mappable data for transports, auth, completions,
  // logging, subscriptions, caching, prompts.arguments/listChanged,
  // resources.templates, tool annotations, sampling.tools, or the 2026-07-28
  // core features — left `unknown`. Its `tasks` key describes the retired core
  // task capability, not support for the redesigned io.modelcontextprotocol/tasks
  // extension, so tasks are intentionally not imported.
  return support;
}

/**
 * Add cells from `support` that the YAML document does not already have.
 * Existing cells, other fields, comments and formatting are left alone.
 */
export function mergeNewCells(
  text: string,
  support: Record<string, unknown>,
): { text: string; added: string[] } {
  const doc = YAML.parseDocument(text);
  const added: string[] = [];
  for (const [featureId, value] of Object.entries(support)) {
    if (doc.hasIn(['support', featureId])) continue;
    doc.setIn(['support', featureId], value);
    added.push(featureId);
  }
  return { text: added.length ? doc.toString() : text, added };
}

async function main() {
  const res = await fetch(APIFY_RAW);
  if (!res.ok) throw new Error(`Failed to fetch Apify dataset: ${res.status}`);
  const data = (await res.json()) as Record<string, ApifyClient>;

  const outDir = path.join(process.cwd(), 'data/clients');
  fs.mkdirSync(outDir, { recursive: true });

  // Accumulate by slug so colliding Apify keys (e.g. "Visual Studio Code" and
  // "Visual-Studio-Code" — the same product) MERGE deterministically instead
  // of silently overwriting each other and losing capability data.
  const bySlug = new Map<string, Record<string, unknown>>();
  for (const [apifyKey, client] of Object.entries(data)) {
    const id = slugify(apifyKey);
    if (!id) continue;
    const support = mapSupport(client);
    const existing = bySlug.get(id);
    if (existing) {
      console.log(`merge (slug collision): "${apifyKey}" -> ${id}.yaml`);
      const mergedSupport = {
        ...((existing.support as Record<string, unknown>) ?? {}),
        ...support,
      };
      if (Object.keys(mergedSupport).length) existing.support = mergedSupport;
      continue;
    }
    const record: Record<string, unknown> = {
      id,
      title: client.title ?? apifyKey,
      url: client.url ?? APIFY_SOURCE,
      clientInfo_name: apifyKey,
    };
    if (client.protocolVersion) record.protocolVersion = client.protocolVersion;
    record.usage_rank = null;
    if (Object.keys(support).length) record.support = support;
    bySlug.set(id, record);
  }

  let written = 0;
  let updated = 0;
  for (const [id, record] of bySlug) {
    const file = path.join(outDir, `${id}.yaml`);
    const header =
      `# Seed-imported from apify/mcp-client-capabilities (Apache-2.0).\n` +
      `# Coarse data — sub-features left \`unknown\`. Review & source before promoting.\n`;
    if (!fs.existsSync(file)) {
      fs.writeFileSync(file, header + YAML.stringify(record), 'utf8');
      console.log(`new: ${id}.yaml`);
      written++;
      continue;
    }
    const existing = fs.readFileSync(file, 'utf8');
    // Do not touch a manually-curated file: only files that still carry the
    // seed header are eligible for a re-import.
    if (!existing.startsWith('# Seed-imported from apify')) {
      console.log(`skip (manually curated): ${id}.yaml`);
      continue;
    }
    // Seed files get hand-edited too (manual cells, usage_rank, comments), so a
    // re-import only ADDS cells the file does not have. It never rewrites an
    // existing cell or any other field, and it keeps comments and formatting.
    const merged = mergeNewCells(existing, (record.support ?? {}) as Record<string, unknown>);
    if (merged.added.length) {
      fs.writeFileSync(file, merged.text, 'utf8');
      console.log(`update: ${id}.yaml (+${merged.added.join(', ')})`);
      updated++;
    }
  }
  console.log(`Imported ${written} new client stubs, added cells to ${updated} existing seed files.`);
}

// Only run main() when invoked directly (not when imported by tests).
const invokedDirectly =
  process.argv[1] && path.resolve(process.argv[1]) === path.resolve(import.meta.filename);
if (invokedDirectly) {
  main().catch((e) => {
    console.error(e);
    process.exit(1);
  });
}
