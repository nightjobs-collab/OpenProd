import { app, type View } from "./app.ts";
import { ERROR_GUIDES, UserError, type ErrorGuidance } from "../io/error-guidance.ts";
import { button, h, icon, select, setErrorText, toast, toastError } from "./dom.ts";
import { VIEW_INFO } from "./views.ts";
import { SITE } from "../brand.ts";
import { timeMap } from "../core/time.ts";
import { canSendEdit, Guest, Host, type Desk, type Edit, type Op, type Role } from "../core/together.ts";
import { codeIn, invite, join, type Line } from "../io/peer.ts";
import { parseProject } from "../io/songs.ts";
import { library } from "../dj/library.ts";
import type { Project } from "../core/project.ts";
import { saveSetting } from "../io/local-times.ts";

// Several people in one song, each on their own computer, joined directly to the one who invites.
type Person = { id: string; name: string; hue: number; track: string; view: string; role: Role; ready: boolean; code?: string };
type EndReason = "removed" | "denied" | "host";
type Msg = Edit | { t: "hi"; name: string } | { t: "you"; id: string; role: Role } | { t: "end"; reason: EndReason }
  | { t: "here"; name: string; track: string; view: string } | { t: "people"; list: Person[] }
  | { t: "want"; ids: string[] } | { t: "play"; beat: number; at: number } | { t: "stop" } | { t: "time"; at: number; host?: number };

const NAME = "openprod-my-name", FAR = "openprod-join-far", BIG = 500e6;
const ROLE_OPTIONS: [Role, string][] = [["edit", "Can edit"], ["view", "Can view"]];
const lines = new Map<string, Line>(); // for a guest, just the host
const asked = new Set<string>(), waiting = new Map<string, Set<string>>(); // recordings on their way, and who else waits for them
let host: Host | null = null, guest: Guest | null = null, me = "", people: Person[] = [], timer = 0, ticks = 0, opened = 0, known = "", dialog: HTMLDialogElement | null = null;
let held: (() => void)[] = [], pressing = false, playAlong = false, quiet = false, clock = 0, best = Infinity;
let waitingHost = false, joined = false, myRole: Role = "edit", myCode = "";

const myName = () => localStorage.getItem(NAME) || "Someone";
const short = (v: unknown, n = 40) => (typeof v === "string" ? v.slice(0, n) : "");
export const sharing = () => !!host || !!guest || waitingHost;
export const others = () => people.filter((p) => p.id !== me && p.ready);
// Marks of the people who are on a track right now.
export const whoIsOn = (track: string) => others().filter((p) => p.track === track).map((p) => h("span", { class: "who", style: `--hue:${p.hue}`, title: `${p.name} is here` }, p.name.slice(0, 1).toUpperCase()));

// ---------- the open song ----------

const typing = () => /^(TEXTAREA|INPUT)$/.test(document.activeElement?.tagName ?? "") && !!document.activeElement?.closest("#app");
let late = false;
// Redrawing would take the text cursor away, so it waits until you are done typing.
const redraw = () => { if (typing()) late = true; else { late = false; app.render(); } };
const desk: Desk = {
  get: () => app.project,
  put(ops: Op[]) { if (!ops.length) return; app.absorb(ops); redraw(); void fetchMissing(); },
  open(p: Project) {
    app.holdProjectCode(p);
    app.setProject(p);
    app.share(true);
    opened = app.opened;
    app.view = "arrange"; app.engine.mode = "arrange";
    app.render();
    void fetchMissing();
  },
  check(p) { parseProject(JSON.stringify(p)); },
};

async function fetchMissing() {
  await app.ensureSamples();
  if (!sharing()) return;
  const ids = [...app.sampleIds()].filter((id) => !app.samples.has(id) && !asked.has(id));
  if (!ids.length) return;
  for (const id of ids) asked.add(id);
  tell({ t: "want", ids });
}

async function give(to: string, ids: string[]) {
  const used = app.sampleIds();
  for (const id of ids.slice(0, 5000)) {
    if (typeof id !== "string" || !used.has(id)) continue;
    const blob = await library.audio("sample:" + id).catch(() => undefined);
    if (blob) void lines.get(to)?.file(id, blob);
    else if (host) { if (!waiting.has(id)) waiting.set(id, new Set()); waiting.get(id)!.add(to); }
  }
}

async function took(id: string, blob: Blob) {
  asked.delete(id);
  try { await app.addSample(blob, id); } catch (e) { toastError(e, ERROR_GUIDES.togetherSample); return; }
  app.engine.resync();
  redraw();
  for (const to of waiting.get(id) ?? []) void lines.get(to)?.file(id, blob);
  waiting.delete(id);
}

// ---------- messages ----------

const tell = (m: Msg, only?: string, not?: string) => { for (const [id, l] of lines) if ((!only || id === only) && id !== not) l.send(m); };
const visiblePeople = (): Person[] => people.filter((p) => p.ready).map((p) => ({ ...p, code: undefined }));
const tellPeople = () => { if (host) tell({ t: "people", list: visiblePeople() }); };
const show = () => { app.render(); paint?.(); };

function joinedNow() {
  if (joined) return;
  joined = true; waitingHost = false;
  if (dialog) dialog.close();
  toast(myRole === "view" ? "You joined in view only mode." : "You joined. You can edit the song.");
  show();
}

function approve(id: string) {
  if (!host) return;
  const p = people.find((x) => x.id === id);
  if (!p || p.ready) return;
  p.ready = true;
  tell({ t: "you", id, role: p.role }, id);
  tellPeople();
  host.welcome(id);
  toast(`${p.name} joined`);
  show();
}

function closeLater(id: string, line: Line) {
  setTimeout(() => { if (lines.get(id) === line) { lines.delete(id); line.close(); } }, 200);
}

function deny(id: string) {
  if (!host) return;
  const p = people.find((x) => x.id === id);
  if (!p || p.ready) return;
  people = people.filter((x) => x.id !== id);
  tell({ t: "end", reason: "denied" }, id);
  const line = lines.get(id);
  if (line) closeLater(id, line);
  toast(`${p.name} was not approved`);
  show();
}

function removePerson(id: string) {
  if (!host) return;
  const p = people.find((x) => x.id === id);
  if (!p || !p.ready) return;
  people = people.filter((x) => x.id !== id);
  tell({ t: "end", reason: "removed" }, id);
  tellPeople();
  const line = lines.get(id);
  if (line) closeLater(id, line);
  toast(`${p.name} was removed`);
  show();
}

function changeRole(id: string, role: Role) {
  if (!host) return;
  const p = people.find((x) => x.id === id);
  if (!p || !p.ready || p.role === role) return;
  p.role = role;
  tell({ t: "you", id, role }, id);
  tellPeople();
  if (role === "view") host.welcome(id);
  paint?.();
}

function hear(from: string, raw: unknown) {
  const m = raw as Msg, now = performance.now(); // the audio clock stands still while this runs
  if (!m || typeof m !== "object") return;
  // Edits wait while you hold the mouse, so nothing moves under your hand.
  if (["song", "edits", "edit", "state", "again"].includes(m.t)) {
    if (host) {
      const p = people.find((x) => x.id === from);
      if (!p || !p.ready) return;
      if (m.t === "edit" && !canSendEdit(p)) return;
    }
    const go = () => {
      if (host) host.receive(from, m as Edit);
      else {
        guest?.receive(m as Edit);
        if ((m as Edit).t === "song") joinedNow();
      }
    };
    if (pressing) held.push(go); else go();
    return;
  }
  if (host) {
    const p = people.find((x) => x.id === from);
    if (m.t === "hi") {
      if (p) return;
      const person: Person = { id: from, name: short(m.name) || "Someone", hue: [200, 330, 90, 40, 270, 160][lines.size % 6], track: "", view: "", role: "edit", ready: false, code: "" };
      people.push(person);
      const line = lines.get(from);
      if (line) {
        void line.safety().then((code) => {
          person.code = code || "Unavailable";
          if (host && dialog) show();
        }, () => {
          person.code = "Unavailable";
          if (host && dialog) show();
        });
      }
      toast(`${person.name} wants to join`);
      show();
      return;
    }
    if (!p || !p.ready) return;
    if (m.t === "here") { Object.assign(p, { name: short(m.name) || p.name, track: short(m.track, 80), view: short(m.view, 20) }); tellPeople(); redraw(); paint?.(); }
    else if (m.t === "time") tell({ t: "time", at: Number(m.at), host: performance.now() }, from);
    else if (m.t === "play" || m.t === "stop") tell(m, undefined, from);
  } else {
    if (m.t === "end") {
      const why = m.reason === "removed" ? "The host removed you. You keep a copy of the song."
        : m.reason === "denied" ? "The host did not approve this join. You keep your own song."
        : "The host ended the session. You keep a copy of the song.";
      leave(why);
      return;
    }
    if (m.t === "you" && typeof m.id === "string") {
      const role: Role = m.role === "view" ? "view" : "edit";
      const changed = !!guest && role !== myRole;
      myRole = role; me = short(m.id) || me;
      if (!guest) guest = new Guest(me, desk, (e) => tell(e), role);
      else guest.setRole(role);
      if (changed) toast(role === "view" ? "The host changed your role to Can view." : "The host changed your role to Can edit.");
      if (dialog && sharing()) paint?.();
    } else if (m.t === "people" && Array.isArray(m.list)) {
      people = m.list.slice(0, 50).map((x) => ({ id: short(x.id), name: short(x.name) || "Someone", hue: Number(x.hue) || 0, track: short(x.track, 80), view: short(x.view, 20), role: x.role === "view" ? "view" : "edit", ready: true }));
      redraw(); paint?.();
    } else if (m.t === "time" && m.host !== undefined) {
      // The quickest answer tells the difference between the two clocks best.
      const trip = now - m.at;
      if (trip < best) { best = trip; clock = m.host + trip / 2 - now; }
    }
  }
  if (m.t === "want" && Array.isArray(m.ids) && (!host || people.find((x) => x.id === from)?.ready)) void give(from, m.ids);
  if (m.t === "play" && playAlong && Number.isFinite(m.beat) && Number.isFinite(m.at)) {
    quiet = true;
    if (app.engine.playing) app.stop();
    const time = timeMap(app.project), lead = 0.12, b = time.beat(time.sec(m.beat) + (now + clock - m.at) / 1000 + lead);
    app.engine.mode = "arrange";
    app.engine.play(b, app.ctx.currentTime + lead);
    quiet = false;
    app.render();
  }
  if (m.t === "stop" && playAlong && app.engine.playing) { quiet = true; app.stop(); quiet = false; }
}

app.onTransport = (playing, now) => {
  if (!sharing() || !playAlong || quiet || (playing && app.engine.mode !== "arrange")) return;
  const until = (app.engine.startTime - app.ctx.currentTime) * 1000; // the engine starts a moment after the click
  tell(playing ? { t: "play", beat: app.engine.startBeat, at: now + clock + until } : { t: "stop" });
};

function tick() {
  if (app.opened !== opened) { leave("You opened another song, so you left the shared one."); return; }
  ticks++;
  if (host) { host.flush(); if (ticks % 40 === 0) host.tell(); } else guest?.flush();
  if (guest && ticks % 25 === 1) tell({ t: "time", at: performance.now() });
  const mine = JSON.stringify([app.selTrack, app.view, myName()]);
  if (mine !== known && me) {
    known = mine;
    if (host) { Object.assign(people[0], { name: myName(), track: app.selTrack, view: app.view }); tellPeople(); paint?.(); }
    else tell({ t: "here", name: myName(), track: app.selTrack, view: app.view });
  }
}

const release = () => { pressing = false; const l = held; held = []; for (const f of l) try { f(); } catch (e) { toastError(e, ERROR_GUIDES.togetherReadMessage); leave(); return; } };
const press = () => { pressing = true; };
const blurred = () => setTimeout(() => { if (late && !typing()) redraw(); });

const gone = () => { for (const l of lines.values()) l.close(); };

function begin() {
  addEventListener("pagehide", gone);
  known = ""; ticks = 0; best = Infinity; clock = 0; opened = app.opened;
  addEventListener("pointerdown", press, true);
  for (const e of ["pointerup", "pointercancel", "blur"]) addEventListener(e, release);
  addEventListener("focusout", blurred);
  clearInterval(timer);
  timer = window.setInterval(tick, 120);
}

function wire(id: string, line: Line) {
  line.onMessage = (m) => {
    if (lines.get(id) !== line) return;
    try { hear(id, m); } catch (e) { if (lines.get(id) !== line) return; if (host) line.close(); else { toastError(e, ERROR_GUIDES.togetherReadMessage); leave(); } }
  };
  line.wants = (file, size) => asked.has(file) && size < BIG;
  line.onFile = (file, blob) => void took(file, blob);
  line.onClose = () => {
    if (lines.get(id) !== line) return;
    lines.delete(id);
    if (host) {
      const p = people.find((x) => x.id === id);
      people = people.filter((x) => x.id !== id);
      if (p) toast(p.ready ? `${p.name} left` : `${p.name} did not join`);
      tellPeople();
      show();
    } else leave("The connection ended. The other person closed the page. You keep a copy of the song.");
  };
}

export function leave(why = "") {
  if (!sharing() && !lines.size) return;
  clearInterval(timer);
  removeEventListener("pagehide", gone);
  removeEventListener("pointerdown", press, true);
  for (const e of ["pointerup", "pointercancel", "blur"]) removeEventListener(e, release);
  removeEventListener("focusout", blurred);
  const all = [...lines.values()];
  const ending = !!host;
  if (host) tell({ t: "end", reason: "host" });
  lines.clear(); asked.clear(); waiting.clear();
  host = guest = null; people = []; held = []; pressing = false; me = "";
  waitingHost = false; joined = false; myRole = "edit"; myCode = "";
  for (const l of all) if (ending) setTimeout(() => l.close(), 200); else l.close();
  if (app.shared) app.share(false);
  if (why) toast(why);
  show();
}

function startHost() {
  if (host) return;
  // Clips that were copied by hand may share their notes. Here every clip needs its own.
  app.project = JSON.parse(JSON.stringify(app.project));
  app.changed({ rebuild: true });
  app.share(true);
  me = "host";
  waitingHost = false; joined = true; myRole = "edit"; myCode = "";
  people = [{ id: me, name: myName(), hue: 170, track: app.selTrack, view: app.view, role: "edit", ready: true }];
  host = new Host(desk, (m, only) => tell(m, only));
  begin();
}

// ---------- screen ----------

let paint: (() => void) | null = null, count = 0;

export function openTogether(code = "") {
  dialog?.close();
  const d = dialog = h("dialog", { class: "song-dialog together", "aria-label": "Work together" }), body = h("div", { class: "stack" }), say = h("p", { role: "alert" });
  const far = h("input", { type: "checkbox", checked: localStorage.getItem(FAR) !== "0", onchange: () => saveSetting(FAR, far.checked ? "1" : "0") });
  const name = h("input", { value: localStorage.getItem(NAME) ?? "", maxLength: 40, placeholder: "Your name", "aria-label": "Your name", onchange: () => saveSetting(NAME, name.value.trim()) });
  const box = (label: string, value: string) => h("div", { class: "song-line" }, h("input", { value, readOnly: true, "aria-label": label, onfocus: (e: Event) => (e.target as HTMLInputElement).select() }),
    button("Copy", async (e) => { try { await navigator.clipboard.writeText(value); (e.target as HTMLElement).textContent = "Copied"; } catch { say.textContent = "Could not copy the link. The browser blocked clipboard access. Select the text and copy it by hand."; } }, { class: "primary" }));
  const back = () => button("Back", () => { stopWaiting(); home(); }, { class: "ghost" });
  let open: Line | null = null; // a line nobody answered yet
  const stopWaiting = () => { const l = open; open = null; if (l) { l.onClose = () => {}; l.close(); } };
  const problem = (e: unknown, fallback: ErrorGuidance) => { console.warn(e); setErrorText(say, e instanceof UserError ? e : new UserError(fallback, e), fallback); };

  const settings = () => h("label", { class: "far" }, far, h("span", null, "We are in different places", h("small", { class: "muted" }, "Asks a public Google server for your internet address, so your computers can find each other. Turn it off when you share one network. The song never goes there.")));

  const avatar = (p: Person) => h("span", { class: "who", style: `--hue:${p.hue}` }, p.name.slice(0, 1).toUpperCase());
  const where = (p: Person) => [app.project.tracks.find((t) => t.id === p.track)?.name, VIEW_INFO[p.view as View]?.label].filter(Boolean).join(", ");
  const codeBox = (code: string) => h("div", { class: "safety" },
    h("span", { class: "muted sm" }, "Safety code"),
    h("strong", { class: "safety-code" }, code || "Checking..."),
    h("small", { class: "muted" }, "Read this code to the other person by voice or another channel. It must match on both computers."));
  const roleSelect = (p: Person) => {
    const s = select(p.role, ROLE_OPTIONS, (v) => {
      if (p.ready) changeRole(p.id, v as Role);
      else p.role = v as Role;
    }, "xs");
    s.setAttribute("aria-label", `Role for ${p.name}`);
    return s;
  };
  const hostList = () => people.map((p) => {
    if (p.id === me) return h("div", { class: "person" }, avatar(p), h("strong", null, p.name, " (you)"), h("span", { class: "muted sm" }, where(p)));
    if (!p.ready) return h("div", { class: "person pending" }, avatar(p), h("strong", null, p.name), h("span", { class: "muted sm" }, "Waiting to join"),
      roleSelect(p), h("span", { class: "code", title: "Compare this safety code with them by voice or another channel." }, p.code || "Checking..."),
      button("Approve", () => approve(p.id), { class: "primary sm" }), button("Deny", () => deny(p.id), { class: "ghost sm" }));
    return h("div", { class: "person" }, avatar(p), h("strong", null, p.name), h("span", { class: "muted sm" }, where(p)), roleSelect(p),
      h("span", { class: "code", title: "Compare this safety code with them by voice or another channel." }, p.code || "Checking..."),
      button("Remove", () => removePerson(p.id), { class: "ghost sm" }));
  });
  const playBox = () => h("label", { class: "far" }, h("input", { type: "checkbox", checked: playAlong, onchange: (e: Event) => { playAlong = (e.target as HTMLInputElement).checked; } }), h("span", null, "Play together", h("small", { class: "muted" }, "Play and stop on the timeline start and stop everyone who has this on.")));

  const home = () => {
    say.textContent = "";
    if (host) {
      const who = h("div", { class: "stack" }, ...hostList());
      paint = () => { if (host) who.replaceChildren(...hostList()); else home(); };
      paint();
      body.replaceChildren(who, playBox(),
        h("div", { class: "row gap" }, button("Invite someone else", ask, { class: "primary" }), button("Leave", () => { leave("You stopped sharing"); }, {})),
        h("p", { class: "muted sm" }, "Compare the safety code with each person before you approve them. You can change a role or remove a person at any time."),
        h("p", { class: "muted sm" }, "Everyone is connected to you, so the shared song ends when you close this page. Each person keeps a copy."));
      return;
    }
    if (guest || waitingHost) {
      const guestView = () => {
        const list = people.filter((p) => p.ready).map((p) => h("div", { class: "person" }, avatar(p), h("strong", null, p.name, p.id === me ? " (you)" : ""), h("span", { class: "muted sm" }, p.role === "view" ? "Can view" : "Can edit")));
        const rows = waitingHost
          ? [h("p", null, h("strong", null, "Waiting for the host to approve you")), codeBox(myCode), h("p", { class: "muted sm" }, "The song opens when the host approves you. Your own song stays saved on this device.")]
          : [h("p", null, h("strong", null, myRole === "view" ? "You can view this song" : "You can edit this song")), codeBox(myCode),
              ...(list.length ? [h("div", { class: "stack" }, ...list)] : []),
              h("p", { class: "muted sm" }, myRole === "view" ? "The host limited your role to view only. Your changes do not reach the song." : "Your changes go to everyone right away. Undo takes back only your own.")];
        body.replaceChildren(...rows, ...(waitingHost ? [] : [playBox()]),
          h("div", { class: "row gap" }, button("Leave", () => { leave(waitingHost ? "You left. You keep a copy of your song." : "You left. You keep a copy of the song."); }, {})));
        paint = () => { if (sharing()) guestView(); else home(); };
      };
      guestView();
      return;
    }
    paint = null;
    body.replaceChildren(h("p", { class: "muted" }, "Open one song on several computers and change it at the same time. You are joined directly, without a server or an account."),
      name, settings(),
      h("div", { class: "row gap" }, button("Invite someone", ask, { class: "primary" }), button("I have an invite", () => enter())),
      h("p", { class: "muted sm" }, "Only invite people you trust with the song and its recordings. Some office and school networks block direct connections."));
  };

  async function ask() {
    saveSetting(NAME, name.value.trim());
    say.textContent = "";
    body.replaceChildren(h("p", { class: "muted" }, "Making an invite..."));
    try {
      const it = await invite(far.checked), reply = h("textarea", { rows: 3, placeholder: "Paste the reply here", "aria-label": "The reply" });
      if (dialog !== d) { it.line.close(); return; }
      open = it.line;
      const connect = async () => {
        const c = codeIn(reply.value, "reply");
        if (!c) { say.textContent = "That reply is not complete. It starts with OPR. Paste the whole reply."; return; }
        try { await it.accept(c); say.textContent = "Connecting..."; setTimeout(() => { if (open === it.line && dialog === d) say.textContent = "The computers have not connected yet. A network between you may block direct connections. Check that both windows stay open and try again."; }, 15000); }
        catch (e) { problem(e, ERROR_GUIDES.togetherReply); }
      };
      reply.addEventListener("input", () => { if (codeIn(reply.value, "reply")) void connect(); });
      it.line.onOpen = () => {
        open = null;
        startHost();
        const id = `g${++count}${Math.random().toString(36).slice(2, 6)}`;
        lines.set(id, it.line);
        wire(id, it.line);
        if (dialog === d) home(); else paint = null;
      };
      it.line.onClose = () => { if (open === it.line) { open = null; problem("closed", ERROR_GUIDES.togetherHostConnect); } };
      body.replaceChildren(h("ol", { class: "steps" },
        h("li", null, h("strong", null, "Send them this link"), box("Invite link", `${location.protocol === "app:" ? SITE : location.href.split("#")[0]}#join=${it.code}`)),
        h("li", null, h("strong", null, "They open it and send you a reply"), h("p", { class: "muted sm" }, "Keep this window open. An invite works for one person.")),
        h("li", null, h("strong", null, "Paste their reply"), reply)), h("div", { class: "row gap" }, button("Connect", connect, { class: "primary" }), back()));
    } catch (e) { home(); problem(e, ERROR_GUIDES.togetherInviteMake); }
  }

  function enter(first = "") {
    say.textContent = "";
    const field = h("textarea", { rows: 3, placeholder: "Paste the invite link here", "aria-label": "The invite", value: first });
    body.replaceChildren(name, settings(), field, h("div", { class: "row gap" }, button("Make my reply", async () => {
      saveSetting(NAME, name.value.trim());
      const c = codeIn(field.value, "invite");
      if (!c) { say.textContent = "That invite is not complete. Paste the whole link."; return; }
      if (sharing()) leave();
      say.textContent = "Making your reply...";
      try {
        const it = await join(c, far.checked);
        if (dialog !== d) { it.line.close(); return; }
        say.textContent = "";
        open = it.line;
        it.line.onOpen = () => {
          open = null;
          lines.set("host", it.line);
          wire("host", it.line);
          waitingHost = true; joined = false; myRole = "edit"; myCode = "";
          begin();
          tell({ t: "hi", name: myName() });
          const setCode = (code: string) => {
            if (lines.get("host") !== it.line) return;
            myCode = code || "Unavailable";
            if (dialog === d && sharing()) paint?.();
          };
          void it.line.safety().then(setCode, () => setCode("Unavailable"));
          if (dialog === d) home(); else paint = null;
          toast("Connected. Waiting for the host to approve you.");
        };
        it.line.onClose = () => { if (open === it.line) { open = null; problem("closed", ERROR_GUIDES.togetherGuestConnect); } };
        body.replaceChildren(h("ol", { class: "steps" }, h("li", null, h("strong", null, "Send this reply back"), box("Your reply", it.reply)), h("li", null, h("strong", null, "Wait here"), h("p", { class: "muted sm" }, "The song opens when they paste it. Your own song stays saved on this device."))), back());
      } catch (e) { problem(e, ERROR_GUIDES.togetherInviteRead); }
    }, { class: "primary" }), back()));
  }

  d.append(h("div", { class: "song-line" }, h("h2", null, "Work together"), button(icon("x"), () => d.close(), { class: "ghost", title: "Close" })), say, body);
  d.onclose = () => { stopWaiting(); d.remove(); if (dialog === d) { dialog = null; paint = null; } };
  if (code) enter(code); else home();
  document.body.append(d);
  d.showModal();
}

// A link with an invite in it opens the reply screen once the studio runs.
export function joinFromLink() {
  const code = codeIn(location.hash, "invite");
  if (!code) return;
  history.replaceState(null, "", location.href.split("#")[0]);
  openTogether(code);
}
