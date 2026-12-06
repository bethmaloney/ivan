/* The `test` every spec imports: nothing leaves the page's own origin. CI runs
   against a build holding the real PostHog key (web/README.md). */

import { test as Base } from '@playwright/test';
import { gunzipSync } from 'node:zlib';

export interface Outbound {
  url: string;
  body: Buffer | null;
}

/* posthog-js gzips a batch unless it is going out by beacon, where it is
   base64 in a form field. Either way what is inside is an event, a list or a { batch }. */

export interface Sent {
  event: string;
  properties: Record<string, unknown>;
}

export function Events(Seen: Outbound[]): Sent[] {
  const Found: Sent[] = [];

  for(const Each of Seen) {
    if(!Each.body || !/\/(e|i\/v0\/e|batch)\/?(\?|$)/.test(Each.url))
      continue;

    const Zipped = Each.body[0] === 0x1f && Each.body[1] === 0x8b;
    let Text = (Zipped ? gunzipSync(Each.body) : Each.body).toString('utf8');

    if(Text.startsWith('data='))
      Text = Buffer.from(decodeURIComponent(Text.slice(5)), 'base64').toString('utf8');

    const Parsed = JSON.parse(Text) as Sent | Sent[] | { batch: Sent[] };
    const List = Array.isArray(Parsed) ? Parsed : 'batch' in Parsed ? Parsed.batch : [Parsed];

    Found.push(...List);
  }

  return Found;
}

export const test = Base.extend<{ outside: Outbound[]; browserMainMenu: boolean }>({
  browserMainMenu: [false, { option: true }],
  outside: [async ({ context, baseURL, browserMainMenu }, Use) => {
    const Seen: Outbound[] = [];
    const Own = new URL(baseURL ?? 'http://127.0.0.1').origin;

    // Existing input and replay specs drive the software menu, including its frame and key trace.
    if(!browserMainMenu)
      await context.addInitScript(() => {
        if(location.pathname !== '/play/')
          return;
        Object.defineProperty(globalThis, 'ivanModal', {
          configurable: true,
          set(Modal: IvanModal) {
            Object.defineProperty(globalThis, 'ivanModal', {
              configurable: true,
              writable: true,
              value: {
                ...Modal,
                open: (Screen: Parameters<IvanModal['open']>[0], Snapshot: string) =>
                  Screen !== 'main-menu' && Modal.open(Screen, Snapshot)
              }
            });
          }
        });
      });

    await context.route((Url) => /^https?:$/.test(Url.protocol) && Url.origin !== Own,
                        async (Route) => {
      Seen.push({ url: Route.request().url(), body: Route.request().postDataBuffer() });
      await Route.fulfill({ status: 200, contentType: 'application/json', body: '{}' });
    });

    await Use(Seen);
  }, { auto: true }]
});

export { expect } from '@playwright/test';
