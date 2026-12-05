/*
 * The only module that imports posthog-js. build.mjs resolves it to absent.ts
 * when IVAN_POSTHOG_KEY is empty, which is what keeps the library out of a
 * keyless bundle -- esbuild cannot drop it as dead code, because the package
 * does not declare itself free of side effects.
 *
 * The slim, no-external build plus the one extension asked for below: no
 * session recorder, surveys, toolbar or autocapture compiled in, and no code
 * path that fetches them from PostHog's CDN afterwards. Every option below that turns a feature off is therefore
 * belt and braces, kept because the next person to change the import should
 * not get a recorder by accident.
 */

import { posthog } from 'posthog-js/dist/module.slim.no-external.js';
import { ErrorTrackingExtensions } from 'posthog-js/dist/extension-bundles.js';
import type { Client } from './analytics.ts';

export function Make(Key: string, Host: string): Client | null {
  const Instance = posthog.init(Key, {
    api_host: Host,
    defaults: '2025-05-24',

    /* No cookie, no localStorage: the id lives for one page load, so a player
       is counted once per visit and cannot be followed across visits. */

    persistence: 'memory',
    person_profiles: 'never',

    autocapture: false,
    rageclick: false,
    capture_pageview: false,
    capture_pageleave: true,
    capture_heatmaps: false,
    capture_dead_clicks: false,
    capture_performance: false,
    disable_session_recording: true,
    disable_surveys: true,
    disable_external_dependency_loading: true,
    advanced_disable_flags: true,

    /* The harness already owns the three failure paths and calls Crashed()
       from them; a second set of listeners would report every crash twice. */

    capture_exceptions: false,

    /* The slim build has captureException() and nothing behind it: without
       this the call returns undefined and sends nothing, silently. Only the
       forwarding half -- exceptionObserver is the autocapture this does not
       want. 214KB minified with it, against 452KB for the default build. */

    __extensionClasses: { exceptions: ErrorTrackingExtensions.exceptions }
  }, 'ivan');

  if(!Instance)
    return null;

  return {
    capture: (Event, Props) => { Instance.capture(Event, Props); },
    exception: (Cause, Props) => { Instance.captureException(Cause, Props); }
  };
}
