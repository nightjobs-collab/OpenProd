# Troubleshooting

## No sound

- Press **Start the studio**. Browsers only allow audio after a click or tap.
- On iPhone and iPad, turn off silent mode (the switch on the side), or use headphones.
- Check that the track is on and not muted by a solo on another track.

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

- Read the message at the bottom. Error messages stay until you select **Dismiss**.
- Choose **Error log** in the folder menu or in the gear settings. It keeps the last 20 errors in this tab with the time, view, browser, app version and audio state.
- Choose **Copy report** to copy a text report for an issue. Choose **Clear** to empty the log.
- The report does not include song content, lyrics, recordings or file paths. File paths and local data links are replaced with short tags.
- The log stays in this tab until you clear it or reload the page.

## Still stuck

Run `npx openprod doctor` and open an issue at https://github.com/torinvdb/OpenProd/issues with what it prints, your browser and your device.
