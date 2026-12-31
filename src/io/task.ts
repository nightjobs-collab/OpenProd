// Shared progress and cancel helpers for long tasks.
export type ProgressInfo = { done: number; total: number; label?: string };
export type TaskOptions = { signal?: AbortSignal; onProgress?: (info: ProgressInfo) => void };

export function cancelledError(): Error {
  const error = new Error("Cancelled");
  error.name = "AbortError";
  return error;
}

export function isCancelled(error: unknown): boolean {
  return error instanceof Error && error.name === "AbortError";
}

export function throwIfCancelled(signal?: AbortSignal): void {
  if (signal?.aborted) throw cancelledError();
}

export function yieldToPage(): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, 0));
}
