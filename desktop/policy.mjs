// Network policy helpers for the desktop shell.
// A request may leave the app only when it is local, the sample library host, or a trusted plugin origin.
export const SAMPLE_HOSTS = new Set(["raw.githubusercontent.com"]);
export const LOCAL_HOSTS = new Set(["localhost", "127.0.0.1", "::1", "[::1]"]);
const NETWORK_SCHEMES = new Set(["http:", "https:", "ws:", "wss:"]);

function parse(url) {
  try {
    return new URL(url);
  } catch {
    return null;
  }
}

// The origin of a trusted plugin address. Only web addresses can be trusted plugins.
export function pluginOrigin(url) {
  const parsed = parse(url);
  if (!parsed || (parsed.protocol !== "http:" && parsed.protocol !== "https:")) return "";
  return parsed.origin;
}

export function trustedOriginsOf(urls) {
  const origins = new Set();
  if (!Array.isArray(urls)) return origins;
  for (const url of urls) {
    if (typeof url !== "string") continue;
    const origin = pluginOrigin(url);
    if (origin) origins.add(origin);
  }
  return origins;
}

export function isLocalHost(hostname) {
  return LOCAL_HOSTS.has(String(hostname).toLowerCase());
}

export function requestAllowed(url, trustedOrigins = new Set(), sampleHosts = SAMPLE_HOSTS) {
  const parsed = parse(url);
  if (!parsed) return false;
  if (!NETWORK_SCHEMES.has(parsed.protocol)) return true;
  if (isLocalHost(parsed.hostname)) return true;
  if (sampleHosts.has(parsed.hostname.toLowerCase())) return true;
  return trustedOrigins.has(parsed.origin);
}
