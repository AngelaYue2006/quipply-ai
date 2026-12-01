import { createHash } from 'node:crypto';
import type { FormOption } from '../shared/apply';

/** One contextual answer per question wording and its exact options: the same question with other options is another. */
export function contextKey(v1norm: string, options: FormOption[]): string {
  return createHash('sha256')
    .update([v1norm, ...options.map((o) => o.label.trim())].join('\n'))
    .digest('hex')
    .slice(0, 24);
}
