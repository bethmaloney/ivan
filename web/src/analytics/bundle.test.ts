/* Off has to mean the library is absent, not idle, and only reading the bundle
   shows that: this builds it both ways. */

import { test } from 'node:test';
import { match, ok } from 'node:assert';
import { execFileSync } from 'node:child_process';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const Web = resolve(dirname(fileURLToPath(import.meta.url)), '..', '..');

function Bundle(Env: Record<string, string>) {
  const Out = mkdtempSync(join(tmpdir(), 'ivan-bundle-'));

  try {
    execFileSync(process.execPath, ['build.mjs', '--outdir', Out], {
      cwd: Web,
      env: { ...process.env, IVAN_POSTHOG_KEY: '', IVAN_POSTHOG_HOST: '', ...Env },
      stdio: 'pipe'
    });

    return {
      Page: readFileSync(join(Out, 'ivan-page.js'), 'utf8'),
      Map: readFileSync(join(Out, 'ivan-map-view.mjs'), 'utf8')
    };
  } finally {
    rmSync(Out, { recursive: true, force: true });
  }
}

/* Strings posthog-js cannot be bundled without: an option it reads and two
   event names it sends. */

const Marks = ['capture_pageview', '$pageleave', '$exception_list'];
const MapMarks = ['map renderer', 'interval_median_ms', 'fallback_reason', 'opt_out', 'context_loss', 'creation_failure'];

test('keyless bundles contain neither posthog-js nor map telemetry', () => {
  const { Page, Map } = Bundle({});

  for(const Mark of [...Marks, ...MapMarks])
    ok(!Page.includes(Mark) && !Map.includes(Mark), Mark + ' is in a keyless bundle');

  ok(Page.length < 40000, 'a keyless bundle of ' + Page.length + ' bytes has grown a library');
});

test('a bundle built with a key contains it, the host and the library', () => {
  const { Page: Text } = Bundle({ IVAN_POSTHOG_KEY: 'phc_bundle_test',
                                IVAN_POSTHOG_HOST: 'https://ph.example' });

  ok(Text.includes('phc_bundle_test'));
  match(Text, /["']https:\/\/ph\.example["']/);

  for(const Mark of [...Marks, ...MapMarks.slice(0, 3)])
    ok(Text.includes(Mark), Mark + ' is missing from a keyed bundle');
});
