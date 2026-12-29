// Keeps the screen awake while the studio is playing or recording, when the browser allows it.
export type WakeSentinel = {
  readonly released?: boolean;
  release?: () => Promise<void> | void;
  addEventListener?: (type: string, listener: () => void) => void;
  removeEventListener?: (type: string, listener: () => void) => void;
};
export type WakeLockApi = { request(type: "screen"): Promise<WakeSentinel> };
export type WakePage = {
  readonly visibilityState?: string;
  addEventListener?: (type: string, listener: EventListener) => void;
  removeEventListener?: (type: string, listener: EventListener) => void;
};
export type ScreenWakeState = "unavailable" | "off" | "held" | "denied";
export type ScreenWakeOptions = {
  wakeLock?: WakeLockApi | null;
  page?: WakePage | null;
  active: () => boolean;
  onChange?: (state: ScreenWakeState) => void;
};
export type ScreenWake = {
  readonly supported: boolean;
  state: () => ScreenWakeState;
  refresh: () => Promise<ScreenWakeState>;
  retry: () => Promise<ScreenWakeState>;
  stop: () => void;
};

export function watchScreenWake(options: ScreenWakeOptions): ScreenWake {
  const { page, active, onChange } = options;
  const wakeLock = options.wakeLock ?? null;
  const supported = !!wakeLock && typeof wakeLock.request === "function";
  let state: ScreenWakeState = supported ? "off" : "unavailable";
  let sentinel: WakeSentinel | null = null;
  let onRelease: (() => void) | null = null;
  let blocked = false;
  let stopped = false;
  let chain: Promise<ScreenWakeState> = Promise.resolve(state);

  const setState = (next: ScreenWakeState) => {
    if (next !== state) {
      state = next;
      onChange?.(state);
    }
  };
  const visible = () => page?.visibilityState !== "hidden";

  async function drop() {
    const s = sentinel;
    const handler = onRelease;
    sentinel = null;
    onRelease = null;
    if (!s) return;
    if (handler) s.removeEventListener?.("release", handler);
    if (!s.released) {
      try { await s.release?.(); } catch { /* already gone */ }
    }
  }

  function attach(s: WakeSentinel) {
    const handler = () => {
      if (sentinel !== s) return;
      sentinel = null;
      onRelease = null;
      s.removeEventListener?.("release", handler);
      blocked = true;
      setState("off");
    };
    sentinel = s;
    onRelease = handler;
    s.addEventListener?.("release", handler);
  }

  async function apply(): Promise<ScreenWakeState> {
    if (stopped) return state;
    if (!supported) {
      setState("unavailable");
      return state;
    }
    if (!active()) {
      blocked = false;
      await drop();
      setState("off");
      return state;
    }
    if (!visible()) {
      await drop();
      setState("off");
      return state;
    }
    if (sentinel) {
      if (!sentinel.released) {
        setState("held");
        return state;
      }
      await drop();
    }
    if (blocked) return state;
    try {
      const s = await wakeLock!.request("screen");
      if (stopped || !active() || !visible()) {
        if (!s.released) {
          try { await s.release?.(); } catch { /* already gone */ }
        }
        if (!stopped) setState("off");
        return state;
      }
      attach(s);
      if (s.released) {
        await drop();
        blocked = true;
        setState("off");
        return state;
      }
      setState("held");
    } catch {
      if (!stopped && active() && visible()) {
        blocked = true;
        setState("denied");
      } else if (!stopped) {
        setState("off");
      }
    }
    return state;
  }

  function refresh(): Promise<ScreenWakeState> {
    if (stopped) return Promise.resolve(state);
    chain = chain.then(apply, apply);
    return chain;
  }

  const onVisibility: EventListener = () => {
    if (stopped) return;
    blocked = false;
    void refresh();
  };
  page?.addEventListener?.("visibilitychange", onVisibility);

  return {
    supported,
    state: () => state,
    refresh,
    retry() {
      if (stopped) return Promise.resolve(state);
      blocked = false;
      return refresh();
    },
    stop() {
      if (stopped) return;
      stopped = true;
      page?.removeEventListener?.("visibilitychange", onVisibility);
      void drop();
      setState(supported ? "off" : "unavailable");
    },
  };
}
