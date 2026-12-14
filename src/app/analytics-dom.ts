import { eventFields } from './analytics';
import type { Capture } from './analytics';

const host = 'dots.noriagentic.com';
const consoleKey = 'nori.analytics.console';

/** The company console switch only controls logging, independently of delivery. */
function consoleControls() {
  let enabled = ['localhost', '127.0.0.1', '[::1]'].includes(location.hostname);
  try {
    const stored = localStorage.getItem(consoleKey);
    if (stored !== null) enabled = stored === 'true';
  } catch { /* Storage is optional. */ }
  function set(value: boolean) {
    enabled = value;
    try { localStorage.setItem(consoleKey, String(value)); } catch { /* Keep the in-memory choice. */ }
    return enabled;
  }
  return { enable: () => set(true), disable: () => set(false), status: () => enabled };
}

async function loadPostHog(key: string): Promise<Capture> {
  const { posthog } = await import('posthog-js/dist/module.no-external');
  posthog.init(key, {
    api_host: 'https://us.i.posthog.com',
    persistence: 'memory',
    cross_subdomain_cookie: false,
    person_profiles: 'never',
    respect_dnt: true,
    save_referrer: false,
    save_campaign_params: false,
    disable_capture_url_hashes: true,
    disable_session_recording: true,
    advanced_disable_flags: true,
    disable_external_dependency_loading: true,
    disable_surveys: true,
    capture_exceptions: false,
    capture_heatmaps: false,
    capture_performance: false,
    capture_pageview: false,
    capture_pageleave: false,
    rageclick: false,
    autocapture: {
      dom_event_allowlist: ['click'],
      css_selector_allowlist: ['button.menu-entry[data-entry]'],
      capture_copied_text: false,
    },
    mask_all_text: true,
    mask_all_element_attributes: true,
    on_request_error: () => {},
    before_send({ uuid, event, timestamp, properties }) {
      if (!Object.hasOwn(eventFields, event)) return null;
      // Rebuild the envelope too. SDK defaults can include initial URLs in $set_once,
      // button text, element chains, referrers, room links and typed map numbers.
      const safe: Record<string, unknown> = {
        token: key, distinct_id: properties.distinct_id, $process_person_profile: false,
        // An absent $ip is filled from the request during ingestion.
        $ip: '0.0.0.0', $geoip_disable: true,
        $host: host, $pathname: '/', $current_url: 'https://' + host + '/',
      };
      for (const field of eventFields[event as keyof typeof eventFields]) {
        if (properties[field] !== undefined) safe[field] = properties[field];
      }
      return { uuid, event, timestamp, properties: safe };
    },
  });
  return (event, properties) => { posthog.capture(event, properties); };
}

export function startAnalytics(params: URLSearchParams): Capture {
  const controls = consoleControls();
  Object.assign(window, { noriAnalytics: controls });
  const key = import.meta.env.VITE_POSTHOG_KEY;
  const send = key && import.meta.env.PROD && import.meta.env.MODE !== 'test' && location.hostname === host
    && !navigator.webdriver && !['1', 'yes'].includes(navigator.doNotTrack ?? '')
    && !('__DOTS_NO_ANALYTICS__' in window) && !location.pathname.startsWith('/design/trailer/')
    && !params.has('trailer') && !params.has('replay');

  let pending: Parameters<Capture>[] = [];
  let sink: Capture | undefined;
  let loading = Boolean(send);
  if (send) {
    const load = async () => {
      try {
        sink = await loadPostHog(key);
        for (const args of pending) sink(...args);
      } catch { /* Offline or blocked SDK. */ }
      finally { pending = []; loading = false; }
    };
    if ('requestIdleCallback' in window) requestIdleCallback(load, { timeout: 3000 });
    else setTimeout(load, 500);
  }
  // Resolution callbacks run inside an animation frame. Leave SDK work to another task.
  const capture: Capture = (event, properties) => {
    if (!loading && !sink && !controls.status()) return;
    setTimeout(() => {
      if (controls.status()) console.info('[analytics]', event, properties);
      if (loading && pending.length < 32) pending.push([event, properties]);
      else {
        try { sink?.(event, properties); } catch { /* Analytics is best effort. */ }
      }
    }, 0);
  };
  capture('$pageview', {});
  return capture;
}
