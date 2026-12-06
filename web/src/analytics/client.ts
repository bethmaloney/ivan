/* The only import of posthog-js; build.mjs resolves this file to absent.ts when
   there is no key. Slim, no-external build: web/README.md says what that omits. */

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

    /* The harness already owns the four failure paths and calls Crashed()
       from them; a second set of listeners would report every crash twice. */

    capture_exceptions: false,

    /* The slim build's captureException() silently sends nothing without this.
       Forwarding only: exceptionObserver is the autocapture this does not want. */

    __extensionClasses: { exceptions: ErrorTrackingExtensions.exceptions }
  }, 'ivan');

  if(!Instance)
    return null;

  return {
    capture: (Event, Props, Beacon) => {
      Instance.capture(Event, Props, Beacon ? { transport: 'sendBeacon', send_instantly: true } : undefined);
    },
    exception: (Cause, Props) => { Instance.captureException(Cause, Props); }
  };
}
