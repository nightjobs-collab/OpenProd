// Watches the audio context and device list so the studio can show a clear banner when sound stops.
export type AudioNotice = {
  kind: "stopped" | "reload";
  title: string;
  detail: string;
  action: "resume" | "reload";
};

type AudioTarget = {
  addEventListener?: (type: string, listener: EventListener) => void;
  removeEventListener?: (type: string, listener: EventListener) => void;
};

export type WatchContext = AudioTarget & {
  readonly state: string;
  readonly sampleRate: number;
  resume?: () => Promise<void>;
};
export type WatchPage = AudioTarget & { readonly visibilityState?: string };
export type WatchDevices = AudioTarget;

export type AudioWatchOptions = {
  ctx: WatchContext;
  page?: WatchPage | null;
  devices?: WatchDevices | null;
  checkDevices?: () => void | Promise<void>;
  onChange?: (notice: AudioNotice | null) => void;
};

export type AudioWatch = {
  notice: () => AudioNotice | null;
  refresh: () => AudioNotice | null;
  resume: () => Promise<AudioNotice | null>;
  checkDevices: () => Promise<void>;
  stop: () => void;
};

export function formatRate(rate: number): string {
  if (!Number.isFinite(rate) || rate <= 0) return "unknown rate";
  return `${Number((rate / 1000).toFixed(1))} kHz`;
}

export function audioNotice(state: string, sampleRate: number, initialRate: number): AudioNotice | null {
  if (initialRate > 0 && sampleRate > 0 && sampleRate !== initialRate) {
    return {
      kind: "reload",
      title: "Reload needed for audio",
      detail: `The sample rate changed from ${formatRate(initialRate)} to ${formatRate(sampleRate)}. Reload the page to start audio at the new rate.`,
      action: "reload",
    };
  }
  if (state === "closed") {
    return {
      kind: "reload",
      title: "Audio stopped. Reload to start it again.",
      detail: "The browser closed the audio device. Reload the page to start sound again.",
      action: "reload",
    };
  }
  if (state === "suspended") {
    return {
      kind: "stopped",
      title: "Audio stopped",
      detail: "The browser paused audio. Choose Resume to start sound again.",
      action: "resume",
    };
  }
  if (state === "interrupted") {
    return {
      kind: "stopped",
      title: "Audio stopped",
      detail: "Another app or a device change interrupted audio. Choose Resume to start sound again.",
      action: "resume",
    };
  }
  return null;
}

export function inputLost(selected: string, devices: { id: string }[], ended: boolean): boolean {
  return ended || (!!selected && !devices.some((d) => d.id === selected));
}

export function watchAudio(options: AudioWatchOptions): AudioWatch {
  const { ctx, page, devices, checkDevices: check, onChange } = options;
  const initialRate = ctx.sampleRate;
  let stopped = false;
  let lastKey = "";
  let current: AudioNotice | null = null;

  function refresh(): AudioNotice | null {
    const next = audioNotice(ctx.state, ctx.sampleRate, initialRate);
    const key = next ? `${next.kind}|${next.action}|${next.title}|${next.detail}` : "";
    if (key !== lastKey) {
      lastKey = key;
      current = next;
      onChange?.(next);
    }
    return next;
  }

  async function recheck(): Promise<void> {
    if (stopped) return;
    refresh();
    try { await check?.(); } catch { /* keep watching */ }
    if (!stopped) refresh();
  }

  const onState: EventListener = () => { if (!stopped) refresh(); };
  const onVisibility: EventListener = () => {
    if (stopped) return;
    if (page?.visibilityState === "hidden") refresh();
    else void recheck();
  };
  const onDevice: EventListener = () => { if (!stopped) void recheck(); };

  ctx.addEventListener?.("statechange", onState);
  page?.addEventListener?.("visibilitychange", onVisibility);
  devices?.addEventListener?.("devicechange", onDevice);
  refresh();

  return {
    notice: () => current,
    refresh,
    async resume() {
      if (stopped) return current;
      const before = refresh();
      if (before?.action === "resume") {
        try { await ctx.resume?.(); }
        catch (e) { refresh(); throw e; }
        refresh();
      }
      return current;
    },
    checkDevices: recheck,
    stop() {
      if (stopped) return;
      stopped = true;
      ctx.removeEventListener?.("statechange", onState);
      page?.removeEventListener?.("visibilitychange", onVisibility);
      devices?.removeEventListener?.("devicechange", onDevice);
    },
  };
}
