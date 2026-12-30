import type { Project } from "../core/project.ts";

// Earlier versions of every song, kept in IndexedDB on this device. Autosave overwrites the song,
// so this is the way back after a bad edit or a closed tab.
export type Version = { id?: number; song: string; at: number; name: string; manual: boolean; json: string };
export type HistoryHealth = { ok: boolean; error: string; lastAt: number | null };
const KEEP = 40, EVERY = 3 * 60_000;
const last = new Map<string, number>();
let db: Promise<IDBDatabase> | null = null;
let health: HistoryHealth = { ok: true, error: "", lastAt: null };

export const historyHealth = (): HistoryHealth => ({ ...health });

function explain(e: unknown) {
  const name = e && typeof e === "object" && "name" in e ? String(e.name) : "";
  if (name === "QuotaExceededError") return "Device storage is full, so earlier versions are not being saved.";
  return "Earlier versions are not being saved on this device.";
}
function setHealth(ok: boolean, error = "", at?: number) {
  health = { ok, error, lastAt: at === undefined ? health.lastAt : Math.max(health.lastAt ?? 0, at) };
  return historyHealth();
}

function open() {
  return (db ??= new Promise((res, rej) => {
    if (typeof indexedDB === "undefined") { db = null; rej(new Error("History storage is not available")); return; }
    let r: IDBOpenDBRequest;
    const stuck = setTimeout(() => { db = null; rej(new Error("Earlier versions did not open in time")); }, 5000);
    try {
      r = indexedDB.open("openprod-history", 1);
    } catch (e) { clearTimeout(stuck); db = null; rej(e); return; }
    r.onupgradeneeded = () => r.result.createObjectStore("versions", { keyPath: "id", autoIncrement: true }).createIndex("song", "song");
    r.onsuccess = () => { clearTimeout(stuck); const d = r.result; d.onclose = () => { if (db) db = null; }; res(d); };
    r.onerror = () => { clearTimeout(stuck); db = null; rej(r.error ?? new Error("Earlier versions did not open")); };
  }));
}

const done = <T>(r: IDBRequest<T>) => new Promise<T>((res, rej) => { r.onsuccess = () => res(r.result); r.onerror = () => rej(r.error); });
const completed = (t: IDBTransaction) => new Promise<void>((res, rej) => {
  t.oncomplete = () => res();
  t.onabort = t.onerror = () => rej(t.error ?? new Error("Earlier versions did not save"));
});

// Autosaves keep one version every few minutes. A manual save always keeps one.
export async function keepVersion(song: string, p: Project, manual: boolean): Promise<boolean> {
  if (typeof indexedDB === "undefined") { setHealth(false, "Earlier versions are not saved in this browser."); return false; }
  const now = Date.now();
  if (!manual && now - (last.get(song) ?? 0) < EVERY) return true;
  try {
    const json = JSON.stringify(p);
    // Ask the browser not to clear this site's storage when the disk fills up.
    void navigator.storage?.persist?.();
    const all = await versions(song);
    if (all[0]?.json === json) { last.set(song, now); setHealth(true, "", all[0].at); return true; }
    const t = (await open()).transaction("versions", "readwrite"), st = t.objectStore("versions");
    st.add({ song, at: now, name: p.name, manual, json } satisfies Version);
    for (const v of all.slice(KEEP - 1)) st.delete(v.id!);
    await completed(t);
    last.set(song, now);
    setHealth(true, "", now);
    return true;
  } catch (e) {
    // History is a safety net; saving the song can still work. The caller shows this failure.
    setHealth(false, explain(e));
    return false;
  }
}

export async function versions(song: string): Promise<Version[]> {
  const st = (await open()).transaction("versions").objectStore("versions");
  return ((await done(st.index("song").getAll(song))) as Version[]).sort((a, b) => b.at - a.at);
}

export async function latestVersion(song?: string): Promise<Version | null> {
  const st = (await open()).transaction("versions").objectStore("versions");
  const all = (song ? await done(st.index("song").getAll(song)) : await done(st.getAll())) as Version[];
  return all.sort((a, b) => b.at - a.at)[0] ?? null;
}

// Checks that history can be opened and read, for the save-health banner at startup.
export async function checkHistory(): Promise<HistoryHealth> {
  try {
    const t = (await open()).transaction("versions"), finished = completed(t);
    await done(t.objectStore("versions").count());
    await finished;
    return setHealth(true);
  } catch (e) {
    return setHealth(false, explain(e));
  }
}

export async function forget(song: string) {
  const all = await versions(song), t = (await open()).transaction("versions", "readwrite"), st = t.objectStore("versions");
  for (const v of all) st.delete(v.id!);
  await completed(t);
}

// Puts earlier versions back for a restored song, skipping copies that are already there.
export async function restoreVersions(song: string, list: Array<Pick<Version, "at" | "name" | "manual" | "json">>): Promise<void> {
  if (!list.length) return;
  const existing = await versions(song);
  const add = list.filter((v) => !existing.some((e) => e.at === v.at && e.json === v.json));
  if (!add.length) return;
  const t = (await open()).transaction("versions", "readwrite"), st = t.objectStore("versions");
  for (const v of add) st.add({ song, at: v.at, name: v.name, manual: v.manual, json: v.json });
  const all: Array<{ id?: number; at: number }> = [...existing, ...add];
  all.sort((a, b) => a.at - b.at);
  for (const old of all.slice(0, Math.max(0, all.length - KEEP))) if (old.id !== undefined) st.delete(old.id);
  await completed(t);
  setHealth(true, "", Math.max(...add.map((v) => v.at)));
}
