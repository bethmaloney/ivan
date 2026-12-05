/* What build.mjs resolves ./client.ts to when there is no IVAN_POSTHOG_KEY. */

import type { Client } from './analytics.ts';

export function Make(_Key: string, _Host: string): Client | null {
  return null;
}
