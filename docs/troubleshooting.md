# Troubleshooting

## No sound

- Press **Start the studio**. Browsers only allow audio after a click or tap.
- On iPhone and iPad, turn off silent mode (the switch on the side), or use headphones.
- Check that the track is on and not muted by a solo on another track.

## Audio will not start

- Error messages say **Audio could not start** when the browser blocks the audio device. Allow audio for the site in the browser settings, then choose **Start the studio** again.
- On iPhone and iPad, turn off silent mode, then try again.
- If you use Bluetooth, disconnect and reconnect the device, then reload the page.

## A file will not open or play

- Audio files need a format this browser can decode. Use WAV, MP3, OGG or FLAC, then choose the file again.
- Project files need to be exported from OpenProd as an `.openprod` file. A damaged or unrelated JSON file is refused and your current song stays unchanged.
- Themes and workspaces are JSON files exported from OpenProd. Choose the matching export and try again.
- If a project file says it is too large, remove long recordings or unused clips from the song, then export it again.

## Audio stopped after sleep or a device change

- Look for the **Audio stopped** banner above the studio and choose **Resume**.
- If the banner says a reload is needed, the sample rate changed or the audio device closed. Save or wait for autosave, then choose **Reload**.
- On Bluetooth headsets or speakers, reconnect the device, reload, and choose the output again in the gear audio settings.
- If the gear says an input is **Not connected**, choose another input on the audio track and press **Check the level**.
- On iPhone and iPad, close other apps that use audio, then return to the browser and choose **Resume**.

## The screen turns off during playback or recording

- OpenProd asks the browser to keep the screen on while a song, DJ deck or recording runs. This needs a browser with screen wake lock, on https or localhost.
- If the screen still turns off, open the gear settings and look under **Screen**. If it says the request is blocked, allow wake lock for the site in the browser settings and choose **Try again**.
- Battery saver mode and some phone settings can still lock the screen.
- When playback and recording stop, OpenProd releases the lock and the screen can sleep again.

## Crackles or dropouts

- Close other heavy tabs and apps.
- Lower the number of unison voices on synths and pads, or turn off effects you do not need.
- On phones, plug in the charger: some phones slow the CPU on battery saver.

## No sound from the microphone

- Allow the microphone when the browser asks. If you blocked it, use the icon at the left of the address bar.
- Pick the right input on the audio track and press **Check the level**.
- The site must be on https or localhost.

## Takes are early or late

Open the gear, go to **Recording** and choose **Measure the delay**. Avoid Bluetooth for recording.

## MIDI device not found

- Use Chrome, Edge, Firefox or Android Chrome. Safari does not support Web MIDI.
- The site must be on https or localhost. A LAN address over http does not get MIDI.
- Plug the device in before opening the page, or reload after plugging it in.
- Firefox asks for permission through a site add-on prompt the first time.

## No sound in the DJ headphones

- Press **Set up headphones** under the crossfader in the DJ view and choose where the headphones are. Use **Test** to find the right channels.
- Press the headphone button on the deck, and turn up the headphone level.
- If the mixer shows only 2 channels, see [The mixer shows only 2 channels](dj.md#the-mixer-shows-only-2-channels).

## Offline use or a new version

- A short **Offline** notice means the browser has no connection. Saved songs and loaded samples still work. Reconnect to load sounds from the online library.
- If a page was not saved for offline use, OpenProd shows an offline page. Connect to the internet and choose **Try again**.
- When **Update ready** appears, choose **Reload** to use the new version. Save important changes first if a song is open.
- Offline cache and updates need https or localhost. In a private window, the cache is removed when the window closes.

## Library instruments do not load

Versilian library instruments stream from a public CDN the first time you load them. Check your connection, then try again. Once loaded they are cached and work offline.

- If the VCSL catalog fails, check your connection and reload the sound browser.
- For an SFZ instrument, keep the `.sfz` file and its sample folder together, then choose the folder that holds the `.sfz` file.

## A plugin will not load

- The address must start with `https://` and point to the plugin's `index.js`. Check the address, then choose **Try again**.
- The site may be offline or unreachable. Check your connection and try again.
- OpenProd runs Web Audio Modules 2 plugins. VST, AU and AAX files cannot run in the browser.
- If plugin trust cannot be saved, allow site storage or free some space, then trust the plugin again.

## Work together will not connect

- Both computers need a direct connection. Some office, school and public networks block it. Use another network or a phone hotspot, then make a new invite.
- Keep both browser windows open while you connect. If the host closed the page, ask them to make a new invite.
- If a reply does not fit the invite, it may be from another invite or cut off. Make a new invite and paste the whole reply.
- Each computer must use the same app version. Reload the page on both computers, then try again.

## A DJ track will not import or play

- Use a track up to 128 MiB in a format this browser can decode. Convert it to WAV, MP3, OGG or FLAC, then import it again.
- Rekordbox collections must be XML files up to 4 MiB. Export the collection again from Rekordbox and choose the new file.
- If a library track says its audio is missing, import the original file again.
- If analysis fails, convert the track to WAV or MP3 and choose **Reanalyze**.

## The USB export downloads a zip instead of writing to the drive

Writing straight to a drive needs the File System Access API, which Chrome and Edge have. In other browsers, unzip the download onto the stick. The layout is the same.

## Rekordbox or Traktor shows missing files

Set **Music folder** in the DJ library to where the audio files are on your computer before exporting XML or NML. USB exports set the paths themselves.

## `openprod render` says it needs playwright-core

```sh
npm install --no-save playwright-core
```

It also needs Google Chrome or Chromium. If Chrome is installed somewhere unusual:

```sh
OPENPROD_CHROME="/path/to/chrome" npx openprod render night-drive
```

## A take is marked clipped

- The clip says **clipped** on the timeline. Red bands in the waveform editor show the clipped moments, and a warning after recording gives the time range.
- Lower the input level and record the take again. Turning down the clip gain does not repair clipping that is already in the recording.
- If the browser asks before you close or reload, stay on the page and finish the take or save first. The prompt appears only while a take is recording or after a save fails.

## A backup will not open or restore

- Choose a backup file exported from OpenProd with the `.openprod-backup` extension. Other zip files and damaged files are refused.
- A backup made by a different OpenProd version cannot be restored. Use a backup from the same version.
- If restore keeps a newer local copy, the backup is older than that copy. Tick the replace choice only if you want the backup copy to win.
- If restore says an audio file is missing, make a new backup with audio included, then try again.
- If storage is full, free some space or allow site storage, then restore the backup again.
- Each restore saves a local restore point first. If a restore fails, OpenProd puts the device back as it was. If there is no room for the restore point, the restore does not start. Free some space and try again.
- If a backup or restore takes a long time, a progress dialog shows each step. Choose **Cancel** to stop it. A cancelled backup downloads nothing. A cancelled restore puts the device back as it was.
- If restore says there is not enough free space, free some space and try again. The restore does not start and the device is unchanged.
- Scheduled backups need a browser that can write to a folder, such as Chrome or Edge. Other browsers show a message and keep **Back up this device** for downloads.
- If a scheduled backup does not run, open **Scheduled backups** and choose **Allow folder** or **Choose folder** again. The browser may need your permission after a restart, or the folder may have moved.
- The **Last backup** line in **Songs** shows the last backup date and the work changed since then. If it warns that the backup is due, open **Scheduled backups** and check the folder, or choose **Back up this device**.
- The folder keeps the last 3 scheduled copies. Open the folder to find older copies by their date and time in the file name.
- An encrypted backup asks for its password when you pick the file. If the password is wrong, OpenProd says so and lets you try again. A lost password cannot be recovered, including by OpenProd.
- If a backup says it is damaged, a fingerprint in the file does not match its contents. Use **Verify backup** to check a backup before a restore. Make a new backup from the device that has the original files.
- If OpenProd will not start, open the backup as a zip and take out the `.openprod` song files from `songs/` and the audio from `audio/`. Each song file opens with **Open** when OpenProd works again. The command line can do the same: `npx openprod list <file>` and `npx openprod extract <file> <folder>`. Use `--password` for an encrypted backup.
- If a restore says a song file is missing, the zip was changed or part of it was lost. Make a new backup from the device that has the original files.
- If restore or verify asks for an earlier backup file, the backup reuses unchanged audio from that file. Choose the earlier file with the name shown, and keep both files together. An encrypted earlier file cannot be used; choose one that is not encrypted.
- If the preview says audio files already match, those files are identical to the copies on this device. Restore skips them and does not write them again.
- If the message says a restore could not finish, free some space and reload the page. OpenProd finishes putting the device back on the next start.
- To undo a completed restore, choose **Undo restore** in the folder menu or **Songs**. It puts back the items changed by the last restore and removes items the restore added. Save or export other work first.

## Save failed or storage is almost full

- Choose **Export project** in the banner above the studio. This downloads your song and its samples before you leave.
- Free space on the device, or check that the browser allows this site to store data.
- Choose **Try again**. The banner goes away when the save works.
- Open **Songs** to check the backup health row for the last save, the last earlier version and free space.
- If earlier versions are unavailable, the studio says so. Export to keep a copy, or use **Back up this device** when saving works again.

## A project or stem export is too large or was cancelled

OpenProd limits an `.openprod` project file to 128 MB, its sample list to 64 samples, and decoded sample memory to 256 MB. The message names the limit that was hit.

- Remove long recordings, unused layers or unused clips from the song.
- Export stems separately and share them as audio files.
- Close other heavy tabs and try again.
- Choose **Cancel** in the progress dialog to stop an import or export. A cancelled import or export leaves the current song unchanged and downloads nothing.

## Recover after a bad close

The first screen shows **Recover last version** when the previous session did not close cleanly. It opens the last earlier version with plugins and live code off. Press **Run** in Code to allow a code track, or turn a plugin on in its device panel.

## Start over

Your projects, DJ library and settings live in the browser. To move or keep all of them, choose **Back up this device** in the folder menu or **Songs** before clearing site data. Tick the audio choice if you want DJ audio, recordings and local samples in the file. To reset everything, clear the site's data in your browser settings. Then open **Restore from backup** and check the preview. Plugin trust and code approvals are not in a backup, so trust plugins and press **Run** for live code again. Ctrl+S only saves locally. Use **Export project** to keep a single song on its own.

## An unexpected error appeared

- Read the message at the bottom. Error messages say what failed, the likely cause and one action. When a matching section exists, choose **Troubleshooting** in the message to open it. Error messages stay until you select **Dismiss**.
- Choose **Error log** in the folder menu or in the gear settings. It keeps the last 20 errors in this tab with the time, view, browser, app version, audio state and technical detail.
- Choose **Copy report** to copy a text report for an issue. Choose **Clear** to empty the log.
- The report does not include song content, lyrics, recordings or file paths. File paths and local data links are replaced with short tags.
- The log stays in this tab until you clear it or reload the page.

## Still stuck

Run `npx openprod doctor` and open an issue at https://github.com/torinvdb/OpenProd/issues with what it prints, your browser and your device.
