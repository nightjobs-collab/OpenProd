import { compile, type Compiled } from "./live.ts";

// Live code can run as soon as it is compiled. Code from an imported or shared project waits here
// until the user reads it and presses Run in the Code view.
export const UNREAD_CODE_KEY = "openprod-unread-code";
export const HELD_NOTICE = "This code came from another person or an imported file. Read it, then press Run if you trust it.";
const KEEP = 200;

export type CodeStorage = Pick<Storage, "getItem" | "setItem">;
export type GateResult = Compiled | { held: true; error: string; pattern?: undefined };

function defaultStorage(): CodeStorage | null {
  try { return globalThis.localStorage ?? null; } catch { return null; }
}

export class CodeGate {
  private held: Set<string>;
  private storage: CodeStorage | null;

  constructor(storage: CodeStorage | null = defaultStorage()) {
    this.storage = storage;
    this.held = new Set(this.load());
  }

  private load(): string[] {
    if (!this.storage) return [];
    try {
      const value: unknown = JSON.parse(this.storage.getItem(UNREAD_CODE_KEY) ?? "[]");
      return Array.isArray(value) ? value.filter((x): x is string => typeof x === "string") : [];
    } catch {
      return [];
    }
  }

  private save() {
    if (!this.storage) return;
    try { this.storage.setItem(UNREAD_CODE_KEY, JSON.stringify([...this.held].slice(-KEEP))); } catch { /* the hold still lasts until the page closes */ }
  }

  isHeld(code: string) { return this.held.has(code); }

  hold(code: string, hold = true) {
    if (hold) this.held.add(code); else this.held.delete(code);
    this.save();
  }

  release(code: string) { this.hold(code, false); }

  // Every code track in a project that came from outside this browser.
  holdProject(project: { tracks: readonly { code?: string }[] }) {
    let changed = false;
    for (const t of project.tracks) if (typeof t.code === "string" && !this.held.has(t.code)) { this.held.add(t.code); changed = true; }
    if (changed) this.save();
  }

  compile(code: string): GateResult {
    if (this.isHeld(code)) return { held: true, error: HELD_NOTICE };
    return compile(code);
  }
}
