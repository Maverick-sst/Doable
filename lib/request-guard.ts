/**
 * Local mode has no login, so the browser is the only thing between another
 * page and this API. Any website, and any app deployed on another port, can
 * make the user's browser send requests to 127.0.0.1.
 */

const SAFE_METHODS = new Set(["GET", "HEAD", "OPTIONS"]);
const LOOPBACK = /^(localhost|127\.0\.0\.1|\[::1\])$/i;

function parseHost(host: string): URL | null {
  try {
    return new URL(`http://${host}`);
  } catch {
    return null;
  }
}

/** Null when the request may proceed, otherwise why it may not. */
export function requestBlocker(input: {
  method: string;
  host: string | null;
  origin: string | null;
  fetchSite: string | null;
  localMode: boolean;
  appUrl?: string;
}): string | null {
  const host = input.host ? parseHost(input.host) : null;
  if (!host) return "Missing host";

  // A name that merely resolves to loopback is DNS rebinding: to the browser
  // it is a foreign site that shares our origin.
  if (input.localMode && !LOOPBACK.test(host.hostname)) {
    const configured = input.appUrl ? URL.parse(input.appUrl)?.host : undefined;
    if (host.host !== configured) return "Unknown host";
  }

  if (SAFE_METHODS.has(input.method)) return null;
  // Neither header exists outside a browser, so scripts are not affected.
  if (input.fetchSite && !["same-origin", "none"].includes(input.fetchSite)) {
    return "Cross-site request";
  }
  if (input.origin && URL.parse(input.origin)?.host !== host.host) {
    return "Cross-site request";
  }
  return null;
}
