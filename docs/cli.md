# Command line

The `openprod` command serves the studio, renders songs and mixes without opening a browser window, checks device backups, runs the OSC bridge and checks your setup.

```sh
npx openprod --help
```

## Serve the studio

```sh
npx openprod                  # http://localhost:5170, opens your browser
npx openprod --port 8080
npx openprod --host           # also listen on your network
npx openprod --no-open
```

## Render a song or project

```sh
npm install --no-save playwright-core
npx openprod render night-drive -o night-drive.wav
npx openprod render night-drive --master -9 --format flac24 -o night-drive.flac
npx openprod render my-track.openprod --master -14
```

| Option | Meaning |
| --- | --- |
| `<what>` | An example song id (`night-drive`, `second-sun`, `low-water`) or a `.openprod` file |
| `-o <file>` | Output file. Default: the name of the song or file |
| `--format` | `wav16`, `wav24` (default), `aiff16`, `aiff24`, `flac16`, `flac24` |
| `--master <lufs>` | Also master to this loudness, for example `-14` for streaming or `-9` for clubs |

It prints the length, the integrated loudness and the true peak of the result.

`render` and `mix` run the real studio in a headless Chrome, so the result is identical to an export from the app. They need the `playwright-core` package (not installed by default, to keep OpenProd dependency free) and Google Chrome or Chromium. Set `OPENPROD_CHROME` to the browser's path if it is somewhere unusual.

## DJ mix two tracks

```sh
npx openprod mix night-drive.wav second-sun.wav -o mix.wav --bars 16
```

Both tracks are analysed, track A plays from a few bars before its end, auto mix blends into track B over the chosen number of bars, and the result is recorded. For `--bars 32`, the CLI picks the last eight-bar boundary with room for the blend. At 128 BPM the blend lasts 60 seconds, plus the lead and tail. The incoming deck keeps the matched tempo.

| Option | Meaning |
| --- | --- |
| `--bars <n>` | Length of the blend (default 16) |
| `--lead <n>` | Bars of track A before the blend starts (default 8) |
| `--tail <n>` | Bars of track B after the blend (default 16) |
| `--format` | As for render |

## List, verify and extract a device backup

```sh
npx openprod list openprod-device-2026-12-31.openprod-backup
npx openprod verify openprod-device-2026-12-31.openprod-backup
npx openprod extract openprod-device-2026-12-31.openprod-backup recovered
npx openprod verify locked.openprod-backup --password "your password"
```

`list` shows the backup date, songs, earlier versions, recently deleted songs, DJ tracks, playlists and audio files with their paths in the zip. `verify` checks the backup structure and the short fingerprints stored for the details, each `.openprod` song file and each audio file. `extract` verifies the backup first, then writes its files into the folder you give it. The folder gets `README.txt`, `backup.json`, the `.openprod` song files with readable names, and the audio files in their original names and formats where possible. An encrypted backup needs `--password` for all three commands. A backup made with audio reuse needs `--base <earlier file>` for verify and extract, so the earlier backup file must be kept with the new one. If a file is damaged or missing, the command says so, writes nothing and exits with status 1. These commands need no browser.

## OSC bridge

```sh
npx openprod bridge --osc-in 9000 --osc-out 127.0.0.1:9001
```

See [Integrations](integrations.md#osc).

## Doctor

```sh
npx openprod doctor
```

Checks Node.js, the build, port 5170 and the optional `playwright-core`.

## npm scripts

| Script | What it does |
| --- | --- |
| `npm run dev` | Development server |
| `npm run build` | Type check, build the studio and the docs |
| `npm test` | Test suite |
| `npm run docs` | Build only the docs into `dist/docs` |
| `npm run sounds` | Export factory sounds as WAV and SFZ |
