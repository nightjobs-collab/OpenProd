// Recent errors for the error log and copyable report. This module has no DOM or audio dependencies, so tests can call it directly.

export type ErrorSource = "toast" | "error" | "rejection";
export type ErrorContext = { view: string; browser: string; version: string; audio: string };
export type ErrorEntry = ErrorContext & { at: number; message: string; source: ErrorSource; detail?: string };
export type ErrorLog = {
  add: (message: string, source: ErrorSource, context: ErrorContext, detail?: string) => ErrorEntry;
  entries: () => ErrorEntry[];
  size: () => number;
  clear: () => void;
  report: (current?: ErrorContext, now?: number) => string;
};

export const ERROR_LOG_LIMIT = 20;

const UNKNOWN_CONTEXT: ErrorContext = { view: "unknown", browser: "Unknown browser", version: "unknown", audio: "unknown" };

export function browserName(ua: string): string {
  const version = (pattern: RegExp) => ua.match(pattern)?.[1] ?? "";
  let v = version(/\bEdg(?:A|iOS)?\/(\d+)/);
  if (v) return `Edge ${v}`;
  v = version(/\bOPR\/(\d+)/);
  if (v) return `Opera ${v}`;
  v = version(/\bFirefox\/(\d+)/);
  if (v) return `Firefox ${v}`;
  v = version(/\bFxiOS\/(\d+)/);
  if (v) return `Firefox ${v}`;
  v = version(/\bCriOS\/(\d+)/);
  if (v) return `Chrome ${v}`;
  v = version(/Chrome\/(\d+)/);
  if (v) return `Chrome ${v}`;
  v = version(/\bVersion\/(\d+).*Safari\//);
  if (v) return `Safari ${v}`;
  return "Unknown browser";
}

// Keep diagnostic text, but remove file paths, local data links and very long values.
export function scrubMessage(input: unknown): string {
  let text = typeof input === "string" ? input : String(input ?? "");
  text = text
    .replace(/data:[^\s"'<>]+/gi, "<data>")
    .replace(/blob:[^\s"'<>]+/gi, "<blob>")
    .replace(/file:\/\/[^\s"'<>]+/gi, "<path>")
    .replace(/[A-Za-z]:\\[^\s"'<>]+/g, "<path>")
    .replace(/(^|[\s("'=])(\/(?:Users|home|tmp|var|private|Volumes|mnt|opt|etc|usr|workspace|root)\/[^\s"'<>)]*)/g, "$1<path>");
  text = text.replace(/\s+/g, " ").trim();
  if (!text) return "Unknown error";
  if (text.length > 600) text = `${text.slice(0, 597)}...`;
  return text;
}

export function errorMessage(reason: unknown): string {
  if (reason instanceof Error) {
    const name = reason.name && reason.name !== "Error" ? `${reason.name}: ` : "";
    return scrubMessage(name + (reason.message || reason.name || "Unknown error"));
  }
  if (typeof reason === "string") return scrubMessage(reason || "Unknown error");
  if (reason && typeof reason === "object") {
    const value = reason as { name?: unknown; message?: unknown };
    const name = typeof value.name === "string" && value.name && value.name !== "Error" ? `${value.name}: ` : "";
    const message = typeof value.message === "string" && value.message ? value.message : typeof value.name === "string" ? value.name : "";
    if (message) return scrubMessage(name + message);
  }
  return scrubMessage(reason === null || reason === undefined ? "Unknown error" : String(reason));
}

export function shortMessage(message: string, max = 120): string {
  const one = message.replace(/\s+/g, " ").trim();
  return one.length > max ? `${one.slice(0, Math.max(0, max - 3))}...` : one;
}

export function formatErrorReport(entries: ErrorEntry[], current?: ErrorContext, now = Date.now()): string {
  const latest = entries[entries.length - 1];
  const context = current ?? (latest ? { view: latest.view, browser: latest.browser, version: latest.version, audio: latest.audio } : undefined);
  const lines = ["OpenProd error report", `Generated: ${new Date(now).toISOString()}`, `Errors: ${entries.length}`];
  if (context) {
    lines.push(`App version: ${context.version}`, `Browser: ${context.browser}`, `View: ${context.view}`, `Audio: ${context.audio}`);
  }
  if (!entries.length) {
    lines.push("", "No errors recorded.");
    return lines.join("\n");
  }
  entries.forEach((entry, index) => {
    lines.push(
      "",
      `${index + 1}. ${new Date(entry.at).toISOString()} [${entry.source}]`,
      `Message: ${entry.message}`,
      ...(entry.detail ? [`Detail: ${entry.detail}`] : []),
      `App version: ${entry.version}`,
      `Browser: ${entry.browser}`,
      `View: ${entry.view}`,
      `Audio: ${entry.audio}`,
    );
  });
  return lines.join("\n");
}

export function createErrorLog(options: { limit?: number; now?: () => number } = {}): ErrorLog {
  const limit = Math.max(1, options.limit ?? ERROR_LOG_LIMIT);
  const now = options.now ?? (() => Date.now());
  const entries: ErrorEntry[] = [];
  return {
    add(message, source, context, detail) {
      const entry: ErrorEntry = {
        at: now(),
        message: scrubMessage(message),
        source,
        ...(detail ? { detail: scrubMessage(detail) } : {}),
        view: context.view,
        browser: context.browser,
        version: context.version,
        audio: context.audio,
      };
      entries.push(entry);
      if (entries.length > limit) entries.splice(0, entries.length - limit);
      return entry;
    },
    entries: () => entries.slice(),
    size: () => entries.length,
    clear: () => { entries.length = 0; },
    report(current, at = now()) {
      return formatErrorReport(entries.slice(), current, at);
    },
  };
}

export const errorLog = createErrorLog();

let contextProvider: () => ErrorContext = () => UNKNOWN_CONTEXT;

export function setErrorContextProvider(provider: () => ErrorContext): void {
  contextProvider = provider;
}

export function currentErrorContext(): ErrorContext {
  try {
    return contextProvider();
  } catch {
    return UNKNOWN_CONTEXT;
  }
}

export function recordError(message: string, source: ErrorSource = "toast", detail?: string): ErrorEntry {
  return errorLog.add(message, source, currentErrorContext(), detail);
}
