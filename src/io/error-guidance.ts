import { errorMessage } from "./error-log.ts";

// Every user-facing error uses one pattern: what failed, the likely cause and one action.
// The matching troubleshooting page gives more help. Technical details go to the error log.

export type TroubleshootingSection =
  | "no-sound"
  | "audio-stopped-after-sleep-or-a-device-change"
  | "no-sound-from-the-microphone"
  | "takes-are-early-or-late"
  | "midi-device-not-found"
  | "no-sound-in-the-dj-headphones"
  | "offline-use-or-a-new-version"
  | "library-instruments-do-not-load"
  | "the-usb-export-downloads-a-zip-instead-of-writing-to-the-drive"
  | "a-take-is-marked-clipped"
  | "save-failed-or-storage-is-almost-full"
  | "a-project-or-stem-export-is-too-large-or-was-cancelled"
  | "an-unexpected-error-appeared"
  | "a-file-will-not-open-or-play"
  | "audio-will-not-start"
  | "work-together-will-not-connect"
  | "a-plugin-will-not-load"
  | "a-dj-track-will-not-import-or-play"
  | "a-backup-will-not-open-or-restore";

export type ErrorGuidance = {
  failed: string;
  cause: string;
  action: string;
  section?: TroubleshootingSection;
};

export type ErrorInfo = {
  text: string;
  detail?: string;
  section?: TroubleshootingSection;
};

const end = (text: string) => text.trim().replace(/[.!?]+$/, "");

export function errorText(guidance: ErrorGuidance): string {
  return `${end(guidance.failed)}. ${end(guidance.cause)}. ${end(guidance.action)}.`;
}

export function troubleshootingHref(section: TroubleshootingSection): string {
  return `./docs/troubleshooting.html#${section}`;
}

export function technicalDetail(reason: unknown): string {
  return errorMessage(reason);
}

export class UserError extends Error {
  readonly guidance: ErrorGuidance;
  readonly detail?: string;

  constructor(guidance: ErrorGuidance, detail?: unknown) {
    super(errorText(guidance));
    this.name = "UserError";
    this.guidance = guidance;
    if (detail !== undefined && detail !== null && detail !== "") this.detail = technicalDetail(detail);
  }
}

export function guidanceFor(reason: unknown, fallback: ErrorGuidance): ErrorInfo {
  if (reason instanceof UserError) {
    return { text: errorText(reason.guidance), detail: reason.detail, section: reason.guidance.section };
  }
  const hasDetail = reason !== undefined && reason !== null && reason !== "";
  return { text: errorText(fallback), detail: hasDetail ? technicalDetail(reason) : undefined, section: fallback.section };
}

const samplesLoad = (count: number): ErrorGuidance => ({
  failed: `${count} sample${count === 1 ? "" : "s"} could not be loaded`,
  cause: "The download may have stopped or the connection may be offline",
  action: "Check your connection and choose the sound again",
  section: "library-instruments-do-not-load",
});

export const ERROR_GUIDES = {
  audioStart: {
    failed: "Audio could not start",
    cause: "The browser blocked audio or the audio device did not open",
    action: "Allow audio for this site and choose Start the studio again",
    section: "audio-will-not-start",
  },
  audioResume: {
    failed: "Audio did not resume",
    cause: "The browser kept audio paused after the interruption",
    action: "Reload the page to start sound again",
    section: "audio-stopped-after-sleep-or-a-device-change",
  },
  audioInputLost: {
    failed: "The audio input disconnected",
    cause: "The device was unplugged or turned off",
    action: "Choose another input on the audio track",
    section: "no-sound-from-the-microphone",
  },
  micUnsupported: {
    failed: "This browser cannot use the microphone here",
    cause: "Recording needs https or localhost",
    action: "Open the site on https or localhost and try again",
    section: "no-sound-from-the-microphone",
  },
  micDenied: {
    failed: "Microphone access is off for this site",
    cause: "The browser blocked the microphone",
    action: "Allow the microphone in the address bar and try again",
    section: "no-sound-from-the-microphone",
  },
  micMissing: {
    failed: "No microphone or audio input was found",
    cause: "No device is connected or the browser cannot see it",
    action: "Connect a microphone and press Check the level again",
    section: "no-sound-from-the-microphone",
  },
  micOpen: {
    failed: "The audio input could not be opened",
    cause: "Another app may use it or the device was unplugged",
    action: "Check the input on the audio track and press Check the level again",
    section: "no-sound-from-the-microphone",
  },
  micMeasure: {
    failed: "The clicks were not heard clearly",
    cause: "The microphone may be too far from the speakers or the volume is low",
    action: "Turn the speakers up, hold the microphone near them and try again",
    section: "takes-are-early-or-late",
  },
  outputInsecure: {
    failed: "Could not list audio outputs here",
    cause: "Choosing an output needs https or localhost",
    action: "Open the site on https or localhost and try again",
    section: "no-sound",
  },
  outputDenied: {
    failed: "The browser is hiding output devices",
    cause: "It needs microphone permission before it shows their names",
    action: "Allow the microphone in the address bar and try again",
    section: "no-sound",
  },
  outputNoInput: {
    failed: "The browser is hiding output devices",
    cause: "It found no audio input to ask about",
    action: "Allow the microphone in the site settings or use the desktop app",
    section: "no-sound",
  },
  outputList: {
    failed: "Could not list the audio devices",
    cause: "The browser blocked the device list",
    action: "Reload the page and try again",
    section: "no-sound",
  },
  outputSwitch: {
    failed: "This browser cannot switch outputs",
    cause: "It does not support choosing a sound output",
    action: "Use the system sound settings or the desktop app",
    section: "no-sound",
  },
  outputOpen: {
    failed: "Could not open that output device",
    cause: "It may be disconnected or busy",
    action: "Reconnect it and choose it again in the headphone setup",
    section: "no-sound-in-the-dj-headphones",
  },
  audioDecode: {
    failed: "Could not decode that audio file",
    cause: "It may be damaged or use a format this browser does not support",
    action: "Choose a WAV, MP3, OGG or FLAC file",
    section: "a-file-will-not-open-or-play",
  },
  fileRead: {
    failed: "Could not read that file",
    cause: "The browser could not read it from the device",
    action: "Copy the file to this device and try again",
    section: "a-file-will-not-open-or-play",
  },
  projectOpen: {
    failed: "Could not open that project file",
    cause: "It may be damaged or not be an OpenProd project",
    action: "Choose an .openprod file exported by OpenProd",
    section: "a-file-will-not-open-or-play",
  },
  themeImport: {
    failed: "That file is not a theme",
    cause: "It may be a different kind of file or damaged",
    action: "Choose a theme file exported from OpenProd",
    section: "a-file-will-not-open-or-play",
  },
  workspaceImport: {
    failed: "That file is not a workspace",
    cause: "It may be a different kind of file or damaged",
    action: "Choose a workspace file exported from OpenProd",
    section: "a-file-will-not-open-or-play",
  },
  workspaceName: {
    failed: "That workspace name is taken",
    cause: "Built-in workspaces keep their names",
    action: "Choose another name and save again",
  },
  sfzMissing: {
    failed: "No .sfz file was found in that folder",
    cause: "The folder may contain samples without an instrument file",
    action: "Choose the folder that holds the .sfz file",
    section: "library-instruments-do-not-load",
  },
  sfzRead: {
    failed: "Could not read the samples in that SFZ instrument",
    cause: "The files may be missing or damaged",
    action: "Keep the .sfz file and its sample folder together and try again",
    section: "library-instruments-do-not-load",
  },
  soundLoad: {
    failed: "Could not load that sound",
    cause: "It may not be downloaded yet or the connection is offline",
    action: "Check your connection and choose the sound again",
    section: "library-instruments-do-not-load",
  },
  generatedRead: {
    failed: "Could not read the generated samples",
    cause: "The browser could not open its sample storage",
    action: "Reload the page and try again",
    section: "save-failed-or-storage-is-almost-full",
  },
  exportProject: {
    failed: "Could not export the project",
    cause: "The browser may be low on memory or storage",
    action: "Remove long recordings or unused clips and try again",
    section: "a-project-or-stem-export-is-too-large-or-was-cancelled",
  },
  midi: {
    failed: "Could not connect to MIDI",
    cause: "The browser blocked MIDI access or does not support it",
    action: "Allow MIDI access in the browser and try again",
    section: "midi-device-not-found",
  },
  pluginTrustSave: {
    failed: "Could not save plugin trust on this device",
    cause: "The browser may block site storage or storage may be full",
    action: "Allow site storage or free some space and try again",
    section: "a-plugin-will-not-load",
  },
  pluginLoad: {
    failed: "Could not load this plugin",
    cause: "The address may be unreachable or the file may not be a Web Audio Modules plugin",
    action: "Check the address and choose Try again",
    section: "a-plugin-will-not-load",
  },
  catalogLoad: {
    failed: "Could not load the VCSL catalog",
    cause: "The connection may be offline or the library server may be unavailable",
    action: "Check your connection and reload the sound browser",
    section: "library-instruments-do-not-load",
  },
  pluginTrustRemove: {
    failed: "Could not remove plugin trust on this device",
    cause: "The browser may block site storage",
    action: "Allow site storage and try again",
    section: "a-plugin-will-not-load",
  },
  togetherSample: {
    failed: "Could not read a recording from someone else",
    cause: "The file may be damaged or use a format this browser cannot decode",
    action: "Ask them to send the song again",
    section: "work-together-will-not-connect",
  },
  togetherInviteMake: {
    failed: "Could not make an invite",
    cause: "This browser may block direct connections",
    action: "Use a current Chrome, Edge or Firefox browser and try again",
    section: "work-together-will-not-connect",
  },
  togetherHostConnect: {
    failed: "The connection did not work",
    cause: "A network between you may block direct connections",
    action: "Make a new invite and try again",
    section: "work-together-will-not-connect",
  },
  togetherGuestConnect: {
    failed: "The connection did not work",
    cause: "A network between you may block direct connections",
    action: "Ask the host for a new invite",
    section: "work-together-will-not-connect",
  },
  togetherReply: {
    failed: "That reply does not fit this invite",
    cause: "It may be from another invite or cut off",
    action: "Make a new invite and try again",
    section: "work-together-will-not-connect",
  },
  togetherInviteRead: {
    failed: "That invite could not be read",
    cause: "The link may be damaged or cut off",
    action: "Ask for a new invite and paste the whole link",
    section: "work-together-will-not-connect",
  },
  togetherReadMessage: {
    failed: "Could not read a message from the other person",
    cause: "They may use a different OpenProd version",
    action: "Ask everyone to reload the page and try again",
    section: "work-together-will-not-connect",
  },
  djDecks: {
    failed: "Could not switch to four decks",
    cause: "Decks C and D are still playing",
    action: "Stop decks C and D and try again",
  },
  djFileSize: {
    failed: "Could not import that file",
    cause: "It is empty or larger than 128 MiB",
    action: "Choose an audio file up to 128 MiB",
    section: "a-dj-track-will-not-import-or-play",
  },
  djFileRead: {
    failed: "Could not read that audio file",
    cause: "It may be damaged, use an unsupported format or exceed the analysis limits",
    action: "Convert it to WAV, MP3, OGG or FLAC and import it again",
    section: "a-dj-track-will-not-import-or-play",
  },
  djAnalyze: {
    failed: "Could not analyze this track",
    cause: "The file may be damaged, use an unsupported format or exceed the analysis limits",
    action: "Convert it to WAV, MP3, OGG or FLAC and choose Reanalyze",
    section: "a-dj-track-will-not-import-or-play",
  },
  djPreviewRead: {
    failed: "Could not preview this track",
    cause: "The browser may block file access or run out of space",
    action: "Close other tabs or check permissions and try again",
    section: "a-dj-track-will-not-import-or-play",
  },
  djCollectionRead: {
    failed: "Could not read this collection",
    cause: "A file may be damaged or use an unsupported format",
    action: "Check the folder contents and try the import again",
    section: "a-dj-track-will-not-import-or-play",
  },
  djRekordboxRead: {
    failed: "Could not read that Rekordbox collection",
    cause: "It may be damaged, not XML or larger than 4 MiB",
    action: "Choose a valid Rekordbox XML export up to 4 MiB",
    section: "a-dj-track-will-not-import-or-play",
  },
  djLibraryEmpty: {
    failed: "The DJ library is empty",
    cause: "No tracks are imported yet",
    action: "Import audio before you export to USB",
    section: "the-usb-export-downloads-a-zip-instead-of-writing-to-the-drive",
  },
  djTrackMissing: {
    failed: "The audio for this track is missing",
    cause: "The file was moved or removed from browser storage",
    action: "Import the track again",
    section: "a-dj-track-will-not-import-or-play",
  },
  djAutomixHardware: {
    failed: "Auto mix cannot run with a hardware mixer",
    cause: "It needs OpenProd to move the crossfader",
    action: "Choose Mix on screen in the headphone setup",
    section: "no-sound-in-the-dj-headphones",
  },
  djAutomixDecks: {
    failed: "Auto mix needs two decks ready",
    cause: "One deck must play and another must have a track",
    action: "Load a track on a second deck and start the first",
  },
  djAutomixSides: {
    failed: "Auto mix needs the decks on opposite sides",
    cause: "Both decks are on the same side of the crossfader",
    action: "Move one deck to side A and the other to side B",
  },
  djRecordHardware: {
    failed: "The mix is not recorded here",
    cause: "Your hardware mixer does the mixing",
    action: "Record the mixer output on an audio track",
    section: "no-sound-in-the-dj-headphones",
  },
  djExportFailed: {
    failed: "Could not export to USB",
    cause: "The drive may be full, removed or not writable",
    action: "Reconnect the drive or choose another folder and try again",
    section: "the-usb-export-downloads-a-zip-instead-of-writing-to-the-drive",
  },
  djCorrectionSave: {
    failed: "Could not save the track corrections",
    cause: "The browser may be out of storage space or blocking storage",
    action: "Free some space and choose Save corrections again",
    section: "save-failed-or-storage-is-almost-full",
  },
  masterRun: {
    failed: "Could not finish mastering",
    cause: "The browser may have run out of memory or could not process the audio",
    action: "Close other tabs, use a shorter file and try again",
    section: "a-file-will-not-open-or-play",
  },
  backupRead: {
    failed: "Could not read this backup",
    cause: "The file may be damaged or not be an OpenProd backup",
    action: "Choose a backup file exported from OpenProd",
    section: "a-backup-will-not-open-or-restore",
  },
  backupFolder: {
    failed: "Could not use the backup folder",
    cause: "It was not chosen, was moved, is full, or the browser blocked access to it",
    action: "Free some space, open Scheduled backups and choose the folder again",
    section: "a-backup-will-not-open-or-restore",
  },
  backupBase: {
    failed: "The earlier backup file cannot be used",
    cause: "It is encrypted or does not match the earlier backup this file needs",
    action: "Choose the matching earlier backup file, or make a full backup without audio reuse",
    section: "a-backup-will-not-open-or-restore",
  },
  backupDamaged: {
    failed: "This backup is damaged",
    cause: "A file in the backup does not match the fingerprint stored with it",
    action: "Make a new backup from the device that has the original files and try again",
    section: "a-backup-will-not-open-or-restore",
  },
  backupNoSpace: {
    failed: "Not enough free space to restore this backup",
    cause: "This restore needs more room than the browser reports as free",
    action: "Free some space and try again, because this device is unchanged",
    section: "a-backup-will-not-open-or-restore",
  },
  backupRestore: {
    failed: "Could not restore this backup",
    cause: "The file may be incomplete or browser storage may be full",
    action: "Free some space or choose another backup file and try again",
    section: "a-backup-will-not-open-or-restore",
  },
  backupDevice: {
    failed: "Could not read device storage",
    cause: "The browser may be blocking this site's storage",
    action: "Allow site storage outside a private window and try again",
    section: "a-backup-will-not-open-or-restore",
  },
  backupSave: {
    failed: "Could not back up this device",
    cause: "Browser storage may be full or blocked",
    action: "Free some space or allow site storage and try again",
    section: "a-backup-will-not-open-or-restore",
  },
  backupIncomplete: {
    failed: "Could not restore this backup",
    cause: "An audio file is missing from the backup",
    action: "Make a new backup with audio included and try again",
    section: "a-backup-will-not-open-or-restore",
  },
  backupRestorePoint: {
    failed: "Could not start restoring this backup",
    cause: "There is not enough room to save a restore point before restoring",
    action: "Free some space and try again, because this device is unchanged",
    section: "a-backup-will-not-open-or-restore",
  },
  backupRestoreUnchanged: {
    failed: "Could not restore this backup",
    cause: "The file may be incomplete or browser storage may be full",
    action: "Free some space or choose another backup file and try again, because this device is unchanged",
    section: "a-backup-will-not-open-or-restore",
  },
  backupRestoreIncomplete: {
    failed: "Could not finish restoring this backup",
    cause: "Browser storage may be full or blocked",
    action: "Free some space and reload the page to put this device back",
    section: "a-backup-will-not-open-or-restore",
  },
  backupUndoUnchanged: {
    failed: "Could not undo the last restore",
    cause: "Browser storage may be full or blocked",
    action: "Free some space and try again, because this device is unchanged",
    section: "a-backup-will-not-open-or-restore",
  },
  backupUndoIncomplete: {
    failed: "Could not finish undoing the last restore",
    cause: "Browser storage may be full or blocked",
    action: "Free some space and reload the page to put this device back",
    section: "a-backup-will-not-open-or-restore",
  },
  backupUndoMissing: {
    failed: "There is no restore to undo",
    cause: "No completed restore is saved on this device",
    action: "Restore a backup first, then choose Undo restore",
    section: "a-backup-will-not-open-or-restore",
  },
  saveCurrent: {
    failed: "Save failed",
    cause: "This browser could not store the current song",
    action: "Export this project before restoring a backup",
    section: "save-failed-or-storage-is-almost-full",
  },
  copyReport: {
    failed: "Could not copy the report",
    cause: "The browser blocked clipboard access",
    action: "Select the report text and copy it by hand",
    section: "an-unexpected-error-appeared",
  },
  timeSignature: {
    failed: "That time signature is not valid",
    cause: "It needs beats/note, like 7/8",
    action: "Write the second number as 1, 2, 4, 8 or 16",
  },
  generatorRead: {
    failed: "Could not read the saved genres",
    cause: "Browser storage may be blocked or damaged",
    action: "Reload the page and try again",
    section: "save-failed-or-storage-is-almost-full",
  },
  generatorSave: {
    failed: "Could not save the generated sample",
    cause: "Browser storage may be full or blocked",
    action: "Check device storage or download the WAV file",
    section: "save-failed-or-storage-is-almost-full",
  },
  generatorGenre: {
    failed: "Could not save this genre",
    cause: "Browser storage may be full or blocked",
    action: "Free some space or allow site storage and try again",
    section: "save-failed-or-storage-is-almost-full",
  },
  generatorCreate: {
    failed: "Could not create the project",
    cause: "The generator could not build that song",
    action: "Check the settings and try again",
  },
  patchStorage: {
    failed: "Patch storage is unavailable",
    cause: "The browser may block site storage",
    action: "Allow site storage and reload the page",
    section: "save-failed-or-storage-is-almost-full",
  },
  patchSave: {
    failed: "Could not save the patch",
    cause: "Browser storage may be full or blocked",
    action: "Free some space and save the patch again",
    section: "save-failed-or-storage-is-almost-full",
  },
  songStorage: {
    failed: "Song storage could not be read",
    cause: "The browser may be blocking this site's storage",
    action: "Export your work before leaving",
    section: "save-failed-or-storage-is-almost-full",
  },
  songDelete: {
    failed: "Could not move that song to Recently deleted",
    cause: "The browser may block storage or be out of space",
    action: "Free some space or export the song, then try again",
    section: "save-failed-or-storage-is-almost-full",
  },
  songRestore: {
    failed: "Could not restore that song",
    cause: "The browser may block storage or be out of space",
    action: "Free some space and try again",
    section: "save-failed-or-storage-is-almost-full",
  },
  songDeleteForever: {
    failed: "Could not delete that song forever",
    cause: "The browser may block storage or be unavailable",
    action: "Reload the page and try again",
    section: "save-failed-or-storage-is-almost-full",
  },
  unexpected: {
    failed: "Something unexpected stopped that action",
    cause: "It may be a bug in OpenProd or this browser",
    action: "Reload the page and try again",
    section: "an-unexpected-error-appeared",
  },
  samplesLoad,
} as const satisfies Record<string, ErrorGuidance | ((count: number) => ErrorGuidance)>;
