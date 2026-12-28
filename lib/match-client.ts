/**
 * Matching a clientInfo.name to a client record, shared by the ingesters.
 */
import type { ClientRecord } from './validate';

/** Slugify a clientInfo name the same way client ids tend to be formed. */
export function slugify(name: string): string {
  return name
    .trim()
    .toLowerCase()
    .replace(/[^a-z0-9._-]+/g, '-')
    .replace(/^-+|-+$/g, '');
}

/**
 * Index the clients and return a function that finds one by name: by its
 * clientInfo_name, then its id, then an alias, then slugify(clientInfo_name).
 *
 * An alias comes after the two fields that identify a record, so adding one
 * never changes what an existing name matches. It comes before the slug,
 * because someone listed the alias on purpose and a slug is a guess.
 */
export function createClientFinder(
  clients: ClientRecord[],
): (name: string) => ClientRecord | undefined {
  const byClientInfoName = new Map<string, ClientRecord>();
  const byId = new Map<string, ClientRecord>();
  const byAlias = new Map<string, ClientRecord>();
  const bySlug = new Map<string, ClientRecord>();
  for (const c of clients) {
    if (c.clientInfo_name) byClientInfoName.set(c.clientInfo_name, c);
    byId.set(c.id, c);
    for (const alias of c.aliases ?? []) byAlias.set(alias, c);
    bySlug.set(slugify(c.clientInfo_name ?? c.id), c);
  }
  return (name) =>
    byClientInfoName.get(name) ?? byId.get(name) ?? byAlias.get(name) ?? bySlug.get(slugify(name));
}

/**
 * Throw if an alias would match another client: by its clientInfo_name, id or
 * alias, or by its slug, whose match the alias would take over.
 */
export function assertUniqueAliases(clients: ClientRecord[]): void {
  for (const client of clients) {
    for (const alias of client.aliases ?? []) {
      const other = clients.find(
        (c) =>
          c !== client &&
          (c.clientInfo_name === alias ||
            c.id === alias ||
            c.aliases?.includes(alias) ||
            slugify(c.clientInfo_name ?? c.id) === alias),
      );
      if (other) {
        throw new Error(
          `Client "${client.id}" has the alias "${alias}", which also names client "${other.id}".`,
        );
      }
    }
  }
}
