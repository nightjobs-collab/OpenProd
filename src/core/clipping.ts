import type { ClipMark } from "./project.ts";

// Samples at or above this level count as clipped (99% of full scale).
export const CLIP_LEVEL = 0.99;

// Finds runs of samples at or near full scale in `channels`, between source seconds `from` and `to`.
// Each run joins hits no more than `gap` seconds apart. Times stay in source seconds.
export function findClipping(channels: Float32Array[], sampleRate: number, from = 0, to = Infinity, level = CLIP_LEVEL, gap = 0.12): ClipMark[] {
  if (!(sampleRate > 0) || !channels.length) return [];
  const length = Math.min(...channels.map((c) => c.length));
  const first = Math.max(0, Math.floor(from * sampleRate));
  const last = Math.min(length, Math.ceil((Number.isFinite(to) ? to : length / sampleRate) * sampleRate));
  if (last <= first) return [];
  const maxGap = Math.max(0, Math.round(gap * sampleRate));
  const out: ClipMark[] = [];
  let start = -1, prev = -1, n = 0;
  const push = () => {
    if (start >= 0) out.push({ a: start / sampleRate, b: (prev + 1) / sampleRate, n });
    start = prev = -1; n = 0;
  };
  for (let i = first; i < last; i++) {
    let hit = 0;
    for (const c of channels) if (Math.abs(c[i]) >= level) hit++;
    if (!hit) continue;
    if (start >= 0 && i - prev > maxGap) push();
    if (start < 0) start = i;
    n += hit;
    prev = i;
  }
  push();
  return out;
}

// Moves source-time marks to seconds from the start of the clip or take.
export function clipSpans(marks: ClipMark[] | undefined, off: number): { a: number; b: number }[] {
  if (!marks?.length) return [];
  const out: { a: number; b: number }[] = [];
  for (const m of marks) {
    const a = Math.max(0, m.a - off), b = Math.max(0, m.b - off);
    if (b > a) out.push({ a, b });
  }
  return out;
}

const clock = (sec: number) => `${Math.floor(sec / 60)}:${(sec % 60).toFixed(2).padStart(5, "0")}`;

// Short text for a warning or tooltip: the first ranges, then a count of the rest.
export function clipRangeText(marks: ClipMark[] | undefined, off: number, max = 2): string {
  const spans = clipSpans(marks, off);
  if (!spans.length) return "";
  const shown = spans.slice(0, max).map((s) => `${clock(s.a)} to ${clock(s.b)}`).join(", ");
  return spans.length > max ? `${shown}, and ${spans.length - max} more` : shown;
}
