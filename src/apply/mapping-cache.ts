import { createHash } from 'node:crypto';
import { eq, inArray } from 'drizzle-orm';
import type { Db } from '../db/client';
import { applyMappings } from '../db/schema';
import type { FormField } from '../shared/apply';
import { CATALOG_VERSION } from './catalog';

/**
 * The apply agent's mappings, cached per question (AG4, brief 05 decision 5): a question the agent already mapped
 * is resolved from the cache, with no model call. Only non-sensitive, non-attestation fields are stored (the caller
 * checks), only real sources (never "needs you", so it can be asked again later), and a catalog version change
 * drops every row. The cache holds sources only, never values: code resolves the value each time.
 */

export type CachedMapping = { source: 'profile' | 'saved' | 'option'; profileKey: string | null; savedId: number | null; option: string | null; why: string };

/** The question, its field type and its options: another option list is another question for the agent. */
export function mappingKey(v1norm: string, f: Pick<FormField, 'type' | 'options'>): string {
  return createHash('sha256')
    .update([v1norm, f.type, ...f.options.map((o) => o.label.trim())].join('\n'))
    .digest('hex')
    .slice(0, 24);
}

export function readMappings(db: Db, keys: string[]): Map<string, CachedMapping> {
  if (keys.length === 0) return new Map();
  const rows = db.select().from(applyMappings).where(inArray(applyMappings.mappingKey, keys)).all();
  return new Map(rows.filter((r) => r.catalogVersion === CATALOG_VERSION).map((r) => [r.mappingKey, r.mapping]));
}

export function storeMapping(db: Db, key: string, label: string, m: CachedMapping) {
  const values = { mappingKey: key, label, mapping: m, catalogVersion: CATALOG_VERSION };
  db.insert(applyMappings).values(values).onConflictDoUpdate({ target: applyMappings.mappingKey, set: { ...values, updatedAt: Date.now() } }).run();
}

export function clearMapping(db: Db, key: string) {
  db.delete(applyMappings).where(eq(applyMappings.mappingKey, key)).run();
}
