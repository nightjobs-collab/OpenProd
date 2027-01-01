# Suggestions for OpenProd

Review date: 2026-12-31. These suggestions come from the current code and docs. No app code was changed.

OpenProd already does many hard things well: projects stay on the device, imports are checked, shared songs validate edits, plugins need trust, and songs keep earlier versions. The items below focus on the remaining gaps that can lose work, run untrusted code, or leave users without a clear next step.

## Priority order

| Priority | Suggestion | Main benefit | Effort | Status |
| --- | --- | --- | --- | --- |
| 1 | Hold live code from imported projects | Stop untrusted code from running on open | Small | Done |
| 2 | Trust plugins by exact source, not whole site | Reduce the reach of a trusted plugin | Medium | Done |
| 3 | Make save health visible and add recovery mode | Prevent quiet data loss | Medium | Done |
| 4 | Add a full device backup and restore | Protect the DJ library and settings too | Large | Done |
| 5 | Catch errors globally and add a report the user can copy | Turn silent failures into useful reports | Medium | Done |
| 6 | Watch audio state and device changes | Recover from sleep, interruptions and unplugged devices | Medium | Done |
| 7 | Fix offline caching and the offline fallback | Avoid broken scripts and stale files offline | Small | Done |
| 8 | Add limits, progress and cancel to large imports and exports | Avoid freezes and out-of-memory failures | Medium | Done |
| 9 | Use the existing recording peak data to warn about clipping | Catch bad takes before they enter the song | Small | Done |
| 10 | Verify people and add simple roles when working together | Reduce impersonation and unwanted edits | Medium | Done |
| 11 | Keep the screen awake during playback and recording | Stop the device from sleeping during a set or take | Small | Done |
| 12 | Add a recovery bin for deleted songs | Make a mistaken delete reversible | Small | Done |
| 13 | Tighten the network policy around plugins | Limit what a bad page or plugin can load | Large | Done |

## 1. Security and privacy

### 1.1 Hold live code from every imported project

**Current gap.** A shared song holds code from other people until the user reads it and presses Run in `src/ui/together.ts`. A project opened through **Open** does not. `openFile` calls `setProject`, which calls `compileAll`, which compiles every code track. Live code runs through `new Function`.

**Suggestion.** Put every code track from an imported `.openprod` file on the same hold list that shared songs use. Show a clear banner on the track in the Code view. Add a **Run** action after the user reviews the code. Keep code in the song, so saving and exporting do not lose it.

**Done when.** Opening a project file never runs its code before the user presses Run. The user can see which tracks wait and why.

### 1.2 Trust plugins by exact source, not whole site

**Current gap.** Plugin trust is stored per origin in `src/ui/plugins.ts`. If a user trusts `cdn.jsdelivr.net` for one example plugin, a project can load any JavaScript address on that origin without a new prompt. The prompt also does not show the full plugin address. **Stop trusting** removes the current plugin and asks for a reload to clear what already ran.

**Suggestion.** Ask for trust for the exact plugin address, or for the origin plus a pinned version or content hash. Show the full address in the prompt and in the device panel. Ask again when the path changes. When trust is removed, unload the running plugin and mark every track that used it, without a reload.

**Done when.** Trust for one plugin does not grant trust to other files on the same host. Revoking trust stops the code at once.

### 1.3 Add a baseline content security policy to the web build

**Current gap.** The desktop shell sends a content security policy. `index.html` has no policy, so the hosted web app runs without one. The desktop policy allows all `https:` sources for scripts and connections because plugins can come from any site.

**Suggestion.** Add the safe parts of the policy to the web build, such as `object-src 'none'`, `base-uri 'none'`, `frame-src 'none'` and `form-action 'none'`. For the desktop shell, block requests to origins that are not on the trust list, while keeping the sample library host and localhost allowed. Keep live coding working. Document the remaining `unsafe-eval` need.

**Done when.** The web build has a policy that blocks embedded objects, base changes, frames and form posts. A plugin from an untrusted origin cannot load in the desktop shell.

**Status.** Done. `index.html` carries a Content Security Policy for the web build that blocks embedded objects, base URL changes, frames and form posts while keeping live coding and plugin loading. It keeps `'unsafe-eval'` because live coding runs code through `new Function`. The desktop shell sends the same policy. A preload bridge passes the exact plugin trust list to the shell, which blocks network requests to origins that are not in that list. The sample library host and localhost stay allowed. Unit tests cover the policy rules, the network allowlist and the desktop bridge sync. A browser test covers the built page's policy violations and live coding. A run of the packaged desktop app still needs a manual check.

## 2. Protect work and recover from failure

### 2.1 Make save health visible and add recovery mode

**Current gap.** Save failure appears as a small status label. Earlier versions fail without a message because `keepVersion` catches every error. The page-close save is best effort. A failed history write can make users think backups exist when they do not. Storage use appears only inside the Songs dialog.

**Suggestion.** Check storage when the studio opens and show a persistent banner if saving or history is unavailable. When free space is low, warn before the next save fails. Make **Save failed** a blocking banner with **Export project** and **Try again** actions. Show a small backup health row in the Songs dialog for the last save, the last version and free space. If history fails, say so. Add a recovery entry on the first screen when the previous start did not finish cleanly: open the last good version, with plugins and code off.

**Done when.** A user can always tell whether the current song and its history are on disk. A failed save gives a direct path to an export.

### 2.2 Add a full device backup and restore

**Current gap.** **Export project** carries a song and its samples. It does not carry the DJ library, its analysis and cues, playlists, saved patches, generated genres, MIDI mappings, workspaces, themes or earlier versions. Clearing site data deletes those.

**Suggestion.** Add **Back up this device** and **Restore from backup**. Let the user choose whether to include DJ audio and recordings, because those files can be large. Restore into a preview that lists what will be replaced or added. Never overwrite newer songs without a choice. Keep the single-project export for sharing one song.

**Done when.** A user can move all local work and settings to another browser and see exactly what the restore will change.

**Status.** Done. **Back up this device** and **Restore from backup** are in the folder menu and the Songs dialog. Backups carry songs, earlier versions, Recently deleted songs and their earlier versions, the DJ library, playlists, patches, genres, MIDI mappings, workspaces, themes and settings, with optional audio. Restore shows a preview and keeps newer local songs unless the user ticks the choice to replace them. Restored deleted songs return to Recently deleted.

### 2.3 Add limits, progress and cancel to large imports and exports

**Current gap.** `unpack` validates the project shape, but the file size, asset count and decoded audio size have no stated limits. Project export builds one large JSON string and converts each sample to base64. Stems render one track at a time with no progress count or cancel action.

**Suggestion.** Add clear limits for project file size, asset count and decoded sample memory. Check the limits before decoding. Show a progress bar with **Cancel** for import, project export and stem export. Keep the current song unchanged if the user cancels. Say what limit was hit and what to do next.

**Done when.** A large or malformed file fails with a useful message instead of freezing the tab. The user can stop a long export.

**Status.** Done. Project files are limited to 128 MB, 64 embedded samples and 256 MB of decoded sample memory. The limits are checked before audio decoding. Project import, project export, stem export and DAWproject with audio show progress with **Cancel**. A limit message names the limit and the next step. A cancelled import leaves the current song unchanged, and a cancelled export downloads nothing.

### 2.4 Warn about clipped recordings and guard the tab while recording

**Current gap.** Recording already collects peak values in `rec.peaks`, but it does not use them to warn about clipping. A closed tab during a take has no close warning.

**Suggestion.** Count samples at or near full scale in each take. After recording, show a short warning with the affected time range and the clip marker. Ask before closing or reloading while a take is recording or while a save has failed. Do not show the prompt in normal use.

**Done when.** A clipped take is visible without listening to the whole file. A recording cannot be lost to an accidental close without a warning.

**Status.** Done. Each recorded take is scanned for samples at or near full scale (99% of full scale). A clipped take shows **clipped** on the timeline and in the take list, with red bands in the waveform editor and a warning with the affected time range after recording. The browser asks before closing or reloading while a take is recording or stopping, during a DJ recording, or after a save fails. Tests cover clipping detection, time range text, take storage, project validation and the close guard. Real recording and the browser close prompt still need a manual check.

### 2.5 Add a recovery bin for deleted songs

**Current gap.** Deleting a song removes it and all earlier versions at once. Undo does not cover this action.

**Suggestion.** Move deleted songs and their versions to **Recently deleted** for 30 days, with a size limit. Offer **Restore** and **Delete forever**. Say when the bin is emptied automatically.

**Done when.** A mistaken delete can be reversed from the Songs dialog.

**Status.** Done. Deleting a song moves it and its earlier versions to **Recently deleted** in the Songs dialog. Each item leaves automatically after 30 days. The bin keeps up to 50 MB and removes the oldest songs first. Each item offers **Restore** and **Delete forever**, and the dialog says when items leave automatically. Device backups carry Recently deleted songs and their earlier versions. Tests cover the 30-day rule, the size limit and the browser flow through delete, reload, restore, earlier versions and delete forever.

## 3. Make failures clear and recoverable

### 3.1 Catch errors globally and add a copyable report

**Current gap.** One toast element shows messages, and a new message replaces the old one. Error toasts hide after six seconds. The toast has no live region, so screen readers may not announce it. There are no global handlers for uncaught errors or rejected promises.

**Suggestion.** Add a small error log that keeps the last errors with time, view, browser name, app version and audio state. Give it **Copy report** and **Clear**. Do not include song content, lyrics, recordings or file paths by default. Add `role="status"` for normal messages and `role="alert"` for errors, or one polite live region. Keep errors until dismissed. Add global handlers for `error` and `unhandledrejection` that write to the same log and show a short message.

**Done when.** An unexpected failure does not vanish. A user can copy a report that helps diagnose it without sharing private work.

**Status.** Done. Error toasts stay until dismissed and use an alert live region. Normal toasts use a status live region. The error log in the folder menu and gear settings keeps the last 20 errors with time, view, browser, app version and audio state. It has **Copy report** and **Clear**. Reports leave out song content, lyrics, recordings and file paths. Uncaught errors and unhandled promise rejections go to the same log and show a short message.

### 3.2 Watch audio state and device changes

**Current gap.** Output refresh listens for device changes, but the app does not listen for `AudioContext` state changes across the studio. Sleep, an operating system interruption, a headphone unplug or a sample rate change can stop audio without a clear message.

**Suggestion.** Listen for `statechange` on the audio context and `visibilitychange` on the page. Show an **Audio stopped** banner with **Resume** when the context is suspended or interrupted. Recheck outputs and inputs after a device change. If the sample rate changes, say that a reload is needed. Test this on iOS Safari and with a Bluetooth device.

**Done when.** A user can see that audio stopped and can try to resume it in one click. The app says when a reload is the only fix.

**Status.** Done. The audio watcher listens for `statechange`, `visibilitychange` and `devicechange`. A banner says **Audio stopped** with **Resume** for suspended or interrupted audio. A sample rate change or closed context says to reload and offers **Reload**. Device changes refresh outputs and check open inputs. A missing input is marked **Not connected**. Tested in Chromium with paused, interrupted and changed-rate states and device refresh. Real iOS Safari and Bluetooth hardware still need a manual check.

### 3.3 Fix offline caching and the offline fallback

**Current gap.** `public/sw.js` caches every same-origin response, including errors. It never removes old caches. When any request fails, it returns the cached home page, even for a script or style request. That can make a missing module load as HTML and fail with a confusing error.

**Suggestion.** Cache only successful responses. Use a versioned cache and delete old versions when the new worker starts. Return the home page only for page navigation. Let other offline misses fail normally. Add an **Update ready** notice that reloads with the new version. Add a short offline notice.

**Done when.** Offline mode loads the cached app or shows a clear offline page, and a missing asset still fails as an asset.

**Status.** Done. `public/sw.js` uses versioned cache `openprod-v3`, caches only successful same-origin GET responses, removes older `openprod-` caches on activation, and falls back to cached pages only for navigation. Other offline misses reject as normal network errors. A cached offline page covers cold navigation without a shell. The app shows an **Offline** notice while `navigator.onLine` is false and an **Update ready** notice with **Reload** when a new worker is waiting. Reload sends `SKIP_WAITING` and reloads on `controllerchange`. Worker tests, notice UI tests and a Chromium offline reload check cover caching, pruning, navigation fallback, offline asset failure and offline load. A real browser update-ready click and phone offline checks still need a manual check.

## 4. Smoother everyday use

### 4.1 Verify people and add simple roles when working together

**Current gap.** Anyone with an invite link can join and edit every part of the song. The host sees a name typed by the guest. There is no short code to compare, no join approval, no read-only role and no remove control.

**Suggestion.** Show a short safety code on both computers, made from the connection fingerprints, so users can compare it by voice or another channel. Let the host approve each join and remove a person. Add **Can edit** and **Can view** roles. Tell the guest when the host ends the session and keep the local copy.

**Done when.** A host can check who joined, limit what they can do and remove them. Both users can confirm the same connection code.

**Status.** Done. Each connection shows a nine-digit safety code made from the two connection fingerprints, in the same order on both computers. A new guest waits in **Work together** until the host approves the join. The host can choose **Can edit** or **Can view** before or after approval, change the role later, deny a join, or remove a person. View-only guests do not send edits and go back to the host copy if they change something locally. When the host ends the session, guests get a message and keep a local copy. Tests cover the safety code, the role gate and view-only sync. The browser together test now goes through approval and code comparison, but it could not run here because the cloud browser was unavailable.

### 4.2 Keep the screen awake during playback and recording

**Current gap.** The app does not request a screen wake lock. A phone or tablet can sleep during a DJ set, a recording or a long listen.

**Suggestion.** Request a wake lock while playing or recording, where the browser supports it. Release it on stop. Request it again when the page becomes visible. If it is denied, show nothing unless the user asks.

**Done when.** The screen stays on while the transport runs and normal sleep returns after stop.

**Status.** Done. A wake lock controller requests the screen lock when the studio transport runs or a recording is on, including DJ decks and DJ mix recording. It releases the lock when work stops, releases it when the page is hidden, and requests it again when the page becomes visible while work is still active. A denied request shows no banner or toast. The gear settings has a **Screen** section with the state and **Try again**. Tests cover the lock request, release on stop, visibility changes, denial, retry and late requests. Real phone screen sleep and the browser UI need a manual check.

### 4.3 Make error messages name the next step

**Current gap.** Many messages say what failed but not what to do, such as **Could not decode that file** and **The connection did not work**. The new error log will help, but the first message still needs to be useful.

**Suggestion.** Use one pattern for user-facing errors: what failed, the likely cause, and one action. Link to the matching troubleshooting section when one exists. Keep the technical detail in the error log, not in the first line.

**Done when.** A new user can act on an error without opening the guide or reading the console.

**Status.** Done. All user-facing error toasts and the main inline errors use one pattern: what failed, the likely cause and one action. Errors with a matching help section include a **Troubleshooting** link. The error log records the friendly message plus a separate technical detail line, scrubbed of file paths and local data links. Tests cover the pattern, error log details, user-facing errors from lower layers and the troubleshooting anchors. A browser test covers the error toast troubleshooting link and the error log detail, including path and data scrubbing.

## 5. Device backup and restore follow-ups

Ranked by value. Items marked Done are in the app. The rest are still ideas.

### 5.1 Make restore all-or-nothing with an automatic restore point

**Current gap.** A restore writes settings, songs, history, Recently deleted and the DJ library in separate steps. A full disk or a closed tab in the middle can leave a mix of old and new data. Replacing newer songs also has no undo.

**Suggestion.** Save a local copy before a restore, or make the restore finish fully or change nothing. Add **Undo restore**.

**Why it matters.** A restore must not be the step that loses work.

**Done when.** A failed restore leaves the device as it was. The user can undo a completed restore.

**Status.** Done. A restore saves a local restore point before it writes anything and uses a pending record to undo every change if a step fails. The next start rolls back a restore that was interrupted. **Undo restore** is in the folder menu and the Songs dialog and reverts only the items changed by the last restore. Tests cover a failed restore that keeps newer local work, Undo restore, and recovery after an interrupted restore.

### 5.2 Protect newer local data in every section

**Current gap.** Only songs check which copy is newer. An older backup can silently overwrite newer playlists, cues, saved patches, themes, generated genres and settings.

**Suggestion.** Compare dates where they exist, or ask the user per item.

**Why it matters.** An old backup can undo recent work outside songs.

**Done when.** No section is replaced by older data without a clear choice.

**Status.** Done. Backups now record save times for settings and updated times for DJ tracks, playlists and generated samples. Restore keeps newer local copies in every section unless the user ticks the choice to replace newer items. Tests cover each section, timestamp validation and the browser flow.

### 5.3 Add progress, cancel and size checks to device backup and restore

**Current gap.** The app reads all audio into memory, builds the whole zip in memory, then unpacks it at once. A large library can freeze or crash the tab. There is no free space check before restore.

**Suggestion.** Check free space before restore. Show progress with **Cancel** for backup and restore.

**Why it matters.** Backups matter most when the library is large.

**Done when.** A large backup or restore shows progress, can be stopped, and fails with a clear message when space runs out.

**Status.** Done. Backup packs audio into a zip Blob in chunks. Restore reads the zip list without loading all audio, checks free space first, and writes audio files one at a time. Both tasks show a progress dialog with **Cancel**. A cancelled backup downloads nothing. A cancelled restore rolls back and leaves the device unchanged. Restore reports a clear message when space is too low. Tests cover progress, cancel, lazy audio and the space check.

### 5.4 Add scheduled backups and a backup age reminder

**Current gap.** Backups run only when the user remembers to make one. The app does not show when the last backup was made.

**Suggestion.** Let the user pick a folder, save a copy on a schedule and keep the last few copies. Show the date of the last backup and how much work changed since then.

**Why it matters.** Manual backups get skipped. A backup on the same disk does not help if the disk fails.

**Done when.** A user can set a backup folder and schedule, see the last backup date, and find older copies kept in that folder.

**Status.** Done. **Scheduled backups** in the folder menu and **Songs** let the user choose a folder, choose Off, Every day, Every week or Every month, and choose whether to include audio. OpenProd writes `openprod-scheduled-YYYY-MM-DD-HHMMSSmmm.openprod-backup` files and keeps the last 3 scheduled copies, removing older scheduled copies only. A due scheduled backup runs when the studio opens and while the page stays open, if the browser still allows writes to the folder. The Songs backup health row and the folder menu show the last backup date, and the row says how much work changed since then. Manual backups update the date too. The schedule and folder stay on this device. Tests cover the schedule rules, file names, pruning, changed work counts, the reminder text and the browser flow with a folder, pruning, reload and a due backup.

### 5.5 Let users restore only the parts they choose

**Current gap.** Restore applies every section in the backup. The user can only choose whether to replace newer songs.

**Suggestion.** Allow restoring just songs, just the DJ library or just settings, and allow ticking single items in the preview. Show needed links, such as a playlist that needs its tracks.

**Why it matters.** Moving one part to a new device should not overwrite the theme, layout or other work.

**Done when.** The user can restore one group or a few items and leave the rest of the device unchanged.

### 5.6 Keep device settings out of the default restore

**Current gap.** Restore writes settings such as audio outputs, DJ outputs, the music folder path, deck count, panel sizes and sound browser state. These settings belong to one device.

**Suggestion.** Skip device settings by default. Restore them only when the user asks.

**Why it matters.** A missing output device or old folder path can leave the app silent or confusing after a move.

**Done when.** A restore on a new device keeps that device's audio and folder settings unless the user chooses to restore them.

### 5.7 Add password protection

**Current gap.** A backup is a plain zip. Anyone who opens the file can read the songs, samples and settings.

**Suggestion.** Encrypt the backup with a password, using the encryption built into the browser. Warn that a lost password cannot be recovered.

**Why it matters.** Backups hold unreleased songs and private samples. Users often store them on cloud drives or USB sticks.

**Done when.** A password-protected backup needs the password to open, and a wrong password shows a clear message.

**Status.** Done. Backup has an optional **Encrypt this backup with a password** choice. It encrypts the zip in memory-safe chunks with the Web Crypto API, using a key made from the password. The dialog warns that a lost password cannot be recovered. Restore asks for the password before reading an encrypted file. A wrong password shows a clear message and lets the user try again. Tests cover password round trips, wrong passwords, cancel and the browser flow.

### 5.8 Add file fingerprints and a Verify backup action

**Current gap.** Backup checks cover the shape of the data and audio sizes. A damaged file with the same size can pass today.

**Suggestion.** Store a short fingerprint for the manifest and each audio file. Check them before the preview, and offer **Verify** in the app and command line.

**Why it matters.** Catching damage early avoids a slow restore that fails near the end.

**Done when.** A damaged backup is named as damaged before restore starts.

**Status.** Done. Backups now store a short fingerprint for `backup.json` and for each audio file. Restore checks every fingerprint before it shows the preview, so a damaged file is named as damaged before restore starts. **Verify backup** in the folder menu and **Songs**, and `npx openprod verify` on the command line, check a backup without restoring it, including an encrypted backup with its password. Older backups without fingerprints still open. Tests cover matching and damaged files, encrypted backups and the command line.

### 5.9 Make the backup useful without OpenProd

**Current gap.** Songs, settings and metadata sit in one manifest file. Audio files have numbered names such as `audio/0001.bin`.

**Suggestion.** Store songs as normal `.openprod` files, keep original audio names and formats where possible, and add a short README in the zip. Add command line tools to list, verify and extract a backup.

**Why it matters.** If the app cannot open, users can still recover songs and audio with other tools.

**Done when.** A user can open the zip and recover songs and audio without the app, and the command line can inspect a backup.

**Status.** Done. New backups store each song, earlier version and recently deleted song as a normal `.openprod` file under `songs/`, `versions/` and `recently-deleted/`, and add a short `README.txt`. Audio files under `audio/` keep the original DJ track file name and format where known, and local samples keep their names with an extension from their format. Duplicate names get a counter. Song files and audio files store short fingerprints in `backup.json`, and restore checks all of them. The command line adds `npx openprod list` and `npx openprod extract`, and `npx openprod verify` checks the new layout too. Encrypted backups work with `--password`. Older backups still open. Tests cover the readable layout, fingerprints, the browser backup flow and the command line.

### 5.10 Skip identical audio and reuse unchanged audio in new backups

**Current gap.** The preview marks audio as a replacement whenever the key exists, even when the bytes match. Every new backup carries all audio again.

**Suggestion.** Compare audio before marking it as a replacement. Let a later backup reuse unchanged audio from an earlier backup file.

**Why it matters.** Faster backups and less disk use for large DJ libraries, which makes regular backups easier to keep.

**Done when.** Identical audio is not written again, and a new backup can reuse unchanged audio.

**Status.** Done. Restore preview now compares local audio fingerprints with the backup fingerprints and marks identical audio as already matching, so restore does not write it again and it needs no restore space. **Back up this device** has a **Reuse unchanged audio from an earlier backup** choice. The new backup stores only changed or new audio and points at the earlier backup file for unchanged audio. Restore and **Verify backup** ask for the earlier file when it is needed, and the command line uses `--base <file>` for verify and extract. Encrypted or mismatched earlier files are refused. Tests cover identical audio in the preview, reuse from an earlier file, wrong and damaged earlier files, the command line and the browser flow.

## Suggested first change

All items in section 2 to 4 are done. In section 5, items 5.1, 5.3, 5.4, 5.7, 5.8, 5.9 and 5.10 are done. The rest of section 5 is the next review list.
