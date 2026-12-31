// Modification times for saved settings. The backup preview uses them to keep newer local work.
export const SETTING_TIMES_KEY = "openprod-setting-times";

function cleanTimes(value: unknown): Record<string, number> {
  const out: Record<string, number> = {};
  if (!value || typeof value !== "object" || Array.isArray(value)) return out;
  for (const [key, time] of Object.entries(value as Record<string, unknown>)) {
    if (typeof time === "number" && Number.isFinite(time) && time > 0) out[key] = time;
  }
  return out;
}

export function readSettingTimes(): Record<string, number> {
  try { return cleanTimes(JSON.parse(localStorage.getItem(SETTING_TIMES_KEY) ?? "{}")); } catch { return {}; }
}

// Throws when the browser refuses storage, like localStorage.setItem.
export function writeSettingTimes(times: Record<string, number>): void {
  localStorage.setItem(SETTING_TIMES_KEY, JSON.stringify(cleanTimes(times)));
}

export function saveSetting(key: string, value: string, now = Date.now()): void {
  const old = localStorage.getItem(key);
  localStorage.setItem(key, value);
  if (old === value) return;
  const times = readSettingTimes();
  times[key] = now;
  try { writeSettingTimes(times); } catch { /* the value is saved even if its time is not */ }
}

export function removeSetting(key: string): void {
  localStorage.removeItem(key);
  const times = readSettingTimes();
  if (!(key in times)) return;
  delete times[key];
  try { writeSettingTimes(times); } catch { /* the value is removed even if its time is not */ }
}
