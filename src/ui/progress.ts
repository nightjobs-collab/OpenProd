import { button, h } from "./dom.ts";

export type ProgressHandle = {
  signal: AbortSignal;
  update: (done: number, total: number, text?: string) => void;
  close: () => void;
};

// A modal progress dialog with one Cancel action. Cancel aborts the signal; the caller closes the dialog.
export function progressDialog(title: string, detail = ""): ProgressHandle {
  const controller = new AbortController();
  const bar = h("progress", { class: "progress-bar", max: 1, value: 0 });
  const percent = h("span", { class: "progress-percent" }, "0%");
  const line = h("div", { class: "progress-line" }, h("span", { class: "muted sm" }, "Progress"), percent);
  const status = h("p", { class: "progress-detail", role: "status" }, detail);
  let finished = false;

  function cancel() {
    if (finished || controller.signal.aborted) return;
    controller.abort();
    cancelButton.disabled = true;
    cancelButton.textContent = "Cancelling...";
    status.textContent = "Cancelling...";
  }

  const cancelButton = button("Cancel", cancel);
  const dialog = h("dialog", { class: "song-dialog progress-dialog", "aria-label": title },
    h("div", { class: "song-line" }, h("h2", null, title)),
    line,
    bar,
    status,
    h("div", { class: "song-line progress-actions" }, cancelButton));

  dialog.addEventListener("cancel", (e) => { e.preventDefault(); cancel(); });
  function close() {
    if (finished) return;
    finished = true;
    if (dialog.open) dialog.close(); else dialog.remove();
  }
  dialog.onclose = () => { if (!finished) cancel(); dialog.remove(); };
  document.body.append(dialog);
  dialog.showModal();

  function update(done: number, total: number, text?: string) {
    if (finished || controller.signal.aborted) return;
    const ratio = total > 0 ? Math.min(1, Math.max(0, done / total)) : 0;
    const pct = `${Math.round(ratio * 100)}%`;
    bar.value = ratio;
    bar.setAttribute("aria-valuetext", pct);
    percent.textContent = pct;
    if (text !== undefined) status.textContent = text;
  }
  update(0, 1, detail);
  return { signal: controller.signal, update, close };
}
