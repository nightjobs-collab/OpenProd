# Export and formats

All exports are in the folder menu (top left) unless noted.

## Audio

Pick the format once under **Audio format**. It is used by Mixdown, the Master view's Export and the DJ mix recorder.

| Format | Bit depth | Notes |
| --- | --- | --- |
| WAV | 16 or 24 bit | Works everywhere |
| AIFF | 16 or 24 bit | Preferred by some Mac software and CDJs |
| FLAC | 16 or 24 bit | Lossless and about half the size of WAV |

| Export | What you get |
| --- | --- |
| Mixdown | The arrangement, with automation, through a brickwall limiter at the master ceiling |
| Mixdown to DJ library | Same, then analysed and added to the DJ library |
| Stems (zip of WAVs) | One 24-bit WAV per track, for any DAW. The first sample is bar 1, so the tracks line up |

Imports accept WAV, AIFF, FLAC, MP3, AAC/M4A, Ogg and Opus (what your browser can decode, plus AIFF, which OpenProd decodes itself).

## Projects and notes

| Export | Opens in |
| --- | --- |
| Save (`.openprod`) | OpenProd on any device. Plain JSON, one song with its local samples |
| Device backup (`.openprod-backup`) | OpenProd on any device. A zip with a README, `.openprod` song files, a manifest and optional audio, or an encrypted file when a password is set |
| DAWproject | Bitwig Studio, Studio One, Cubase and others. Tracks, mixer, clips, notes, scenes and the arrangement |
| DAWproject with audio | Same, with rendered stems embedded |
| MIDI file | Any DAW or notation app. The arrangement, one track per track |
| Clip MIDI | From the note editor: one clip as a MIDI file |

**Open** accepts `.openprod`, `.dawproject` and `.mid`.

## Limits, progress and Cancel

Project files (`.openprod`) have these limits:

| Limit | Value |
| --- | --- |
| Project file size | 128 MB |
| Embedded samples | 64 |
| Decoded sample memory | 256 MB |

OpenProd checks the limits before it decodes audio. The size limit applies to project import and export. The sample count and decoded memory limits apply to the samples that the project carries. The decoded memory estimate uses the audio header where possible. For other formats it estimates eight times the stored size.

Project import, project export, **Stems (zip of WAVs)** and **DAWproject with audio** show a progress bar with **Cancel**. Cancel stops the operation. The current song stays unchanged and nothing is downloaded. When a limit is hit, the message names the limit and says what to do next: remove long recordings, unused layers or clips, or export stems as separate audio files.

## Device backup

Use **Back up this device** in the folder menu or **Songs** to keep all local work and settings in one file. The backup has every song and earlier version, Recently deleted songs and their earlier versions, the DJ library with analysis, cues and playlists, saved patches, generated genres, MIDI mappings, workspaces, themes and other settings. Choose whether to include DJ audio, recordings and local samples. Audio can be large. Without it, the backup keeps the library data and settings only. Waveform caches are not stored and rebuild when a track loads.

Tick **Reuse unchanged audio from an earlier backup** and choose an earlier backup file made on this device to skip audio that did not change. The new backup stores only changed or new audio and points at the earlier file for the rest. Keep both files together, because restore and verify need the earlier file. The earlier file must not be encrypted.

Tick **Encrypt this backup with a password** to lock the file. OpenProd encrypts it with the encryption built into the browser. The file still has the `.openprod-backup` extension. If you lose the password, the backup cannot be opened. No one can recover it, including OpenProd. Keep the password somewhere safe, apart from the backup file.

Choose **Scheduled backups** in the folder menu or **Songs** to save a copy to a folder on this device on a schedule. Choose a folder, then choose Off, Every day, Every week or Every month, and choose whether scheduled copies include DJ audio, recordings and local samples. Scheduled copies are named `openprod-scheduled-YYYY-MM-DD-HHMMSSmmm.openprod-backup`. OpenProd keeps the last 3 scheduled copies in that folder and removes older scheduled copies. Other files in the folder are never changed. Scheduled copies are not encrypted. Use **Back up this device** with a password for a locked copy. Folder access uses the File System Access API, which Chrome and Edge have, and the browser may ask for permission again. OpenProd runs a due scheduled backup when the studio opens and while the page stays open, if the browser still allows writes to the folder. **Back up now** in the Scheduled backups dialog runs one at any time. The Songs dialog shows the date of the last backup and how much work changed since then. **Back up this device** updates that date too. The schedule and folder belong to this device and are not carried in a backup.

**Restore from backup** shows a preview before it writes anything. An encrypted backup asks for its password first. A wrong password shows a clear message and lets you try again. A backup that reuses audio from an earlier backup asks for that earlier file too. The preview lists songs, earlier versions, recently deleted songs, DJ tracks, playlists, generated samples, audio files and settings that will be added or replaced. Audio files on this device that match the backup fingerprints are shown as already matching and are not written again. A copy that is newer on this device is kept unless you tick the choice to replace newer items. This covers songs, recently deleted songs, DJ tracks and cues, playlists, generated samples, audio files and settings such as saved patches and themes. Items on this device that are not in the backup stay. Plugin trust and code approvals stay on the device and are not carried in a backup. If audio is not included, the preview says so and existing audio on the device is left alone.

A new backup is a normal zip that you can open without OpenProd. `README.txt` gives a short overview. `songs/` holds each song as a normal `.openprod` file, `versions/` holds earlier versions, and `recently-deleted/` holds Recently deleted songs and their earlier versions. `audio/` holds DJ tracks, recordings and local samples in their original names and formats where possible. Duplicate names get a counter such as ` (2)`. `backup.json` holds the details for OpenProd restore. Do not edit it.

Every new backup stores a short fingerprint for its details, for each `.openprod` file and for each audio file. Before the restore preview opens, OpenProd checks every fingerprint. If a file has changed or is damaged, the restore stops and says that the backup is damaged. **Verify backup** in the folder menu or **Songs** checks a backup file without restoring it. It asks for the password of an encrypted backup and says how many fingerprints matched. The command line has the same check, plus commands to list and extract files: `npx openprod list <file>`, `npx openprod verify <file>` and `npx openprod extract <file> <folder>`, each with optional `--password <password>`. Add `--base <earlier file>` to verify or extract a backup that reuses audio from an earlier backup.

**Back up this device** and **Restore from backup** show a progress bar with **Cancel**. Cancel stops the task. A cancelled backup downloads nothing. A cancelled restore leaves the device unchanged. Encryption and unlocking also work in chunks, so a large backup does not load all audio into memory. Before restore writes, OpenProd checks free space. If there is not enough room, the restore does not start and says why.

Each restore saves a local restore point first and runs as one step. If it cannot finish, the device goes back to its state before the restore. If the page closes during a restore, the next start puts the device back before loading the library. Only the most recent restore point is kept. After a restore, choose **Undo restore** in the folder menu or **Songs** to put back the items changed by that restore and remove items it added.

Keep **Export project** for sharing one song or moving one song between browsers.

## DJ formats

Playlists, USB sticks, Rekordbox XML, Traktor NML, Serato crates and M3U are covered in [Library, playlists and USB](library.md).

## From the command line

```sh
npx openprod render night-drive --format flac24 -o night-drive.flac
npx openprod render my-song.openprod --master -14
npx openprod list openprod-device-2026-12-31.openprod-backup
npx openprod verify openprod-device-2026-12-31.openprod-backup
npx openprod extract openprod-device-2026-12-31.openprod-backup recovered
npx openprod verify next.openprod-backup --base openprod-device-2026-12-31.openprod-backup
npx openprod verify locked.openprod-backup --password "your password"
```

See [Command line](cli.md).
