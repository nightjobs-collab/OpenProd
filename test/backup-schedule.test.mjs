import test from "node:test";
import assert from "node:assert/strict";
import {
  SCHEDULE_KEEP, SCHEDULE_REMINDER_DAYS, SCHEDULE_STORAGE_KEY, backupFileName, changesSince, describeChanges,
  isScheduledBackupName, lastBackupLabel, markBackupDone, markBackupFailed, nextDueAt, parseScheduleState,
  pruneScheduledNames, readScheduleState, reminderText, scheduleDue, scheduleIntervalMs, writeScheduleState,
} from "../src/io/backup-schedule.ts";

const DAY = 24 * 60 * 60 * 1000;

function memoryStorage(initial = {}) {
  const map = new Map(Object.entries(initial));
  return {
    map,
    getItem(key) { return map.has(key) ? map.get(key) : null; },
    setItem(key, value) { map.set(key, String(value)); },
  };
}

function project(name = "Song") {
  return JSON.stringify({ name, tracks: [] });
}

function device(extra = {}) {
  return {
    songs: [], active: "", versions: [], deleted: [], tracks: [], playlists: [], generated: [],
    audioKeys: [], settings: {}, ...extra,
  };
}

test("schedule state is stored locally and bad values fall back safely", () => {
  const storage = memoryStorage();
  const initial = readScheduleState(storage);
  assert.equal(initial.schedule, "off");
  assert.equal(initial.includeAudio, true);
  assert.equal(initial.keep, SCHEDULE_KEEP);
  assert.equal(initial.lastBackupAt, null);
  assert.equal(lastBackupLabel(initial), "no backup yet");

  const saved = markBackupDone({ ...initial, schedule: "weekly", includeAudio: false }, 5000, 900, "openprod-scheduled-test.openprod-backup");
  saved.schedule = "weekly";
  writeScheduleState(saved, storage);
  assert.ok(storage.map.has(SCHEDULE_STORAGE_KEY));
  const loaded = readScheduleState(storage);
  assert.equal(loaded.schedule, "weekly");
  assert.equal(loaded.includeAudio, false);
  assert.equal(loaded.lastBackupAt, 5000);
  assert.equal(loaded.lastName, "openprod-scheduled-test.openprod-backup");
  assert.equal(loaded.lastSize, 900);
  assert.equal(lastBackupLabel(loaded), `last ${new Date(5000).toLocaleDateString()}`);

  storage.setItem(SCHEDULE_STORAGE_KEY, "{bad");
  assert.equal(readScheduleState(storage).schedule, "off");

  const bad = parseScheduleState({
    schedule: "hourly", includeAudio: "yes", keep: 99, lastBackupAt: -1, lastName: 5, lastSize: -4, lastError: "x".repeat(600),
  });
  assert.equal(bad.schedule, "off");
  assert.equal(bad.includeAudio, true);
  assert.equal(bad.keep, SCHEDULE_KEEP);
  assert.equal(bad.lastBackupAt, null);
  assert.equal(bad.lastName, "");
  assert.equal(bad.lastSize, 0);
  assert.equal(bad.lastError, undefined);
  assert.equal(parseScheduleState({ keep: 5 }).keep, 5);
  assert.equal(parseScheduleState({ keep: 0 }).keep, SCHEDULE_KEEP);
  assert.equal(parseScheduleState(null).schedule, "off");
});

test("schedule due checks use the chosen interval", () => {
  assert.equal(scheduleIntervalMs("daily"), DAY);
  assert.equal(scheduleIntervalMs("weekly"), 7 * DAY);
  assert.equal(scheduleIntervalMs("monthly"), 30 * DAY);
  const now = 10 * DAY;
  assert.equal(scheduleDue({ schedule: "off", lastBackupAt: null }, now), false);
  assert.equal(nextDueAt({ schedule: "off", lastBackupAt: null }), null);
  assert.equal(scheduleDue({ schedule: "daily", lastBackupAt: null }, now), true);
  assert.equal(nextDueAt({ schedule: "daily", lastBackupAt: null }), 0);
  assert.equal(scheduleDue({ schedule: "daily", lastBackupAt: now - DAY + 1 }, now), false);
  assert.equal(scheduleDue({ schedule: "daily", lastBackupAt: now - DAY }, now), true);
  assert.equal(scheduleDue({ schedule: "weekly", lastBackupAt: now - 6 * DAY }, now), false);
  assert.equal(scheduleDue({ schedule: "weekly", lastBackupAt: now - 7 * DAY }, now), true);
  assert.equal(scheduleDue({ schedule: "monthly", lastBackupAt: now - 29 * DAY }, now), false);
  assert.equal(scheduleDue({ schedule: "monthly", lastBackupAt: now - 30 * DAY }, now), true);
  assert.equal(nextDueAt({ schedule: "weekly", lastBackupAt: now }), now + 7 * DAY);
});

test("scheduled backup names sort in time order and pruning keeps the newest copies", () => {
  const first = backupFileName(1_700_000_000_000);
  const second = backupFileName(1_700_000_001_000);
  assert.match(first, /^openprod-scheduled-\d{4}-\d{2}-\d{2}-\d{6}-\d{3}\.openprod-backup$/);
  assert.ok(first < second, "later names sort after earlier names");
  assert.equal(isScheduledBackupName(first), true);
  assert.equal(isScheduledBackupName("openprod-device-2027-01-01.openprod-backup"), false);
  assert.equal(isScheduledBackupName("notes.txt"), false);
  assert.equal(isScheduledBackupName("openprod-scheduled-2027-01-01-120000-000.openprod-backup"), true);

  const names = [
    backupFileName(1_700_000_000_000),
    backupFileName(1_700_000_010_000),
    backupFileName(1_700_000_020_000),
    backupFileName(1_700_000_030_000),
    "openprod-device-2027-01-01.openprod-backup",
    "readme.txt",
  ];
  const removed = pruneScheduledNames(names, 3);
  assert.deepEqual(removed, [backupFileName(1_700_000_000_000)]);
  assert.deepEqual(pruneScheduledNames(names.slice(0, 4), 1), [
    backupFileName(1_700_000_000_000),
    backupFileName(1_700_000_010_000),
    backupFileName(1_700_000_020_000),
  ]);
  assert.deepEqual(pruneScheduledNames(names.slice(0, 3), 5), []);
  assert.deepEqual(pruneScheduledNames(["a.txt"], 3), []);
});

test("changes since the last backup count every section", () => {
  const at = 1000;
  const deviceState = device({
    songs: [
      { id: "s1", name: "New", updated: 2000, manual: true, json: project("New") },
      { id: "s2", name: "Same", updated: 500, manual: true, json: project("Same") },
    ],
    versions: [{ song: "s1", at: 1500, json: project("Old") }, { song: "s2", at: 400, json: project("Old") }],
    deleted: [{ id: "d1", name: "Gone", updated: 2000, manual: true, json: project("Gone"), deletedAt: 2500, versions: [] }],
    tracks: [{ id: "t1", added: 100, updated: 3000 }, { id: "t2", added: 2000 }],
    playlists: [{ id: "p1", name: "New list", tracks: [], updated: 4000 }, { id: "p2", name: "Old list", tracks: [] }],
    generated: [{ id: "g1", name: "Loop", updated: 5000 }],
    settings: { "openprod-theme": "x", "openprod-a11y": "y", "openprod-layout": "z" },
    settingTimes: { "openprod-theme": 6000, "openprod-a11y": 100 },
  });
  const changes = changesSince(deviceState, at);
  assert.deepEqual(changes, {
    songs: 1, versions: 1, deleted: 1, tracks: 2, playlists: 1, generated: 1, settings: 1, total: 8,
  });
  assert.equal(describeChanges(changes),
    "1 song, 1 earlier version, 1 recently deleted song, 2 DJ tracks, 1 playlist, 1 generated sample, 1 setting changed since the last backup.");
  assert.equal(describeChanges(changesSince(device({ settings: { "openprod-theme": "x" }, settingTimes: { "openprod-theme": 1 } }), 10)),
    "No work changed since the last backup.");
});

test("the reminder shows the last backup date, changed work and a due schedule", () => {
  const now = 20 * DAY;
  const empty = reminderText({ schedule: "off", lastBackupAt: null, lastError: undefined }, now, null);
  assert.match(empty.text, /^No backup yet\./);
  assert.equal(empty.warn, true);

  const recent = now - 60 * 60 * 1000;
  const noChanges = { songs: 0, versions: 0, deleted: 0, tracks: 0, playlists: 0, generated: 0, settings: 0, total: 0 };
  const tomorrow = reminderText({ schedule: "daily", lastBackupAt: recent }, now, noChanges);
  assert.ok(tomorrow.text.includes(`Last backup ${new Date(recent).toLocaleString()}.`));
  assert.match(tomorrow.text, /No work changed since the last backup\./);
  assert.match(tomorrow.text, /Next scheduled backup /);
  assert.equal(tomorrow.warn, false);

  const due = reminderText({ schedule: "daily", lastBackupAt: now - 2 * DAY }, now, { ...noChanges, songs: 2, settings: 1, total: 3 });
  assert.match(due.text, /2 songs, 1 setting changed since the last backup\./);
  assert.match(due.text, /The scheduled backup is due\./);
  assert.equal(due.warn, true);

  const old = reminderText({ schedule: "off", lastBackupAt: now - (SCHEDULE_REMINDER_DAYS + 1) * DAY }, now, null);
  assert.match(old.text, new RegExp(`It is older than ${SCHEDULE_REMINDER_DAYS} days\\.`));
  assert.equal(old.warn, true);
  const fresh = reminderText({ schedule: "off", lastBackupAt: now - DAY }, now, noChanges);
  assert.equal(fresh.warn, false);

  const failed = markBackupFailed({ schedule: "daily", lastBackupAt: recent, lastError: undefined }, "disk full");
  assert.equal(failed.lastError, "disk full");
  assert.equal(reminderText(failed, now, noChanges).warn, true);
  const fixed = markBackupDone(failed, now, 123, "openprod-scheduled-x.openprod-backup");
  assert.equal(fixed.lastError, undefined);
  assert.equal(fixed.lastBackupAt, now);
  assert.equal(fixed.lastName, "openprod-scheduled-x.openprod-backup");
});
