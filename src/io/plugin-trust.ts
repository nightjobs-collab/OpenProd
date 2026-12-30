// Plugin trust is for one exact plugin address, not its whole site. Another file on the same server
// needs its own yes. Older versions stored a list of trusted sites. That list is not read here.
export const PLUGIN_TRUST_KEY = "openprod-plugin-trust";
export type TrustStorage = Pick<Storage, "getItem" | "setItem">;

function defaultStorage(): TrustStorage | null {
  try { return globalThis.localStorage ?? null; } catch { return null; }
}

type DesktopBridge = { trustChanged?: (urls: string[]) => void };

function desktopBridge(): DesktopBridge | undefined {
  try { return (globalThis as { openprodDesktop?: DesktopBridge }).openprodDesktop; } catch { return undefined; }
}

// The desktop shell keeps its own copy of trusted plugin origins. Tell it before a plugin starts to load.
function tellDesktop(urls: string[]): void {
  try { desktopBridge()?.trustChanged?.(urls); } catch { /* the bridge is optional */ }
}

export function syncPluginTrust(storage: TrustStorage | null = defaultStorage()): void {
  tellDesktop(trustedPlugins(storage));
}

// The address the browser will load. Query and hash stay part of it, so a pinned version is its own source.
export function pluginSource(url: string): string {
  try {
    const u = new URL(url);
    return u.protocol === "https:" || u.protocol === "http:" ? u.href : "";
  } catch {
    return "";
  }
}

export function trustedPlugins(storage: TrustStorage | null = defaultStorage()): string[] {
  if (!storage) return [];
  try {
    const value: unknown = JSON.parse(storage.getItem(PLUGIN_TRUST_KEY) ?? "[]");
    if (!Array.isArray(value)) return [];
    const out: string[] = [];
    for (const item of value) {
      if (typeof item !== "string") continue;
      const source = pluginSource(item);
      if (source && !out.includes(source)) out.push(source);
    }
    return out;
  } catch {
    return [];
  }
}

export function isPluginTrusted(url: string, storage: TrustStorage | null = defaultStorage()): boolean {
  const source = pluginSource(url);
  return !!source && trustedPlugins(storage).includes(source);
}

export function trustPlugin(url: string, storage: TrustStorage | null = defaultStorage()): boolean {
  const source = pluginSource(url);
  if (!source || !storage) return false;
  try {
    const next = trustedPlugins(storage);
    if (!next.includes(source)) next.push(source);
    storage.setItem(PLUGIN_TRUST_KEY, JSON.stringify(next));
    tellDesktop(next);
    return true;
  } catch {
    return false;
  }
}

export function distrustPlugin(url: string, storage: TrustStorage | null = defaultStorage()): boolean {
  const source = pluginSource(url);
  if (!source || !storage) return false;
  try {
    const next = trustedPlugins(storage).filter((item) => item !== source);
    storage.setItem(PLUGIN_TRUST_KEY, JSON.stringify(next));
    tellDesktop(next);
    return true;
  } catch {
    return false;
  }
}
