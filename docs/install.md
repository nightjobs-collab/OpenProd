# Install and run

Use OpenProd in the browser, install the desktop app, run it locally with Node.js, or serve it from Docker.

## In the browser

Open the [hosted studio](https://nightjobs-collab.github.io/OpenProd/). Choose **Make a beat**, **Produce a track**, **Engineer sounds** or **DJ**. Press **Start the studio** for the full editor. See [the interface](interface.md) for the controls.

On a phone or tablet, use the browser's **Add to Home Screen** (Safari) or **Install app** (Chrome) to install it. It then opens full screen and works offline. Library instruments you have loaded stay cached.

### Offline use

OpenProd keeps the app and the pages you open in an offline cache after the first online visit. While offline, a short **Offline** notice appears. Saved songs, the DJ library and loaded samples still work. Library instruments that were not loaded yet need a connection.

If a page is not in the cache, OpenProd shows an offline page with a **Try again** button. A missing script, style or other file fails as a missing file instead of loading the home page. Offline cache and updates need https or localhost.

When a new version is ready, an **Update ready** notice appears. Choose **Reload** to switch to it. The old cache is removed when the new version starts.

## Desktop app

Download it from the [newest release](https://github.com/torinvdb/OpenProd/releases/latest). It is the same studio in its own window, with its own copy of Chromium, so MIDI and folder export also work on a Mac without Chrome.

| System | File |
| --- | --- |
| Mac with Apple silicon, macOS 13 or newer | `mac-arm64.dmg` |
| Mac with Intel, macOS 13 or newer | `mac-x64.dmg` |
| Windows 10 or newer | `windows-x64-setup.exe` |
| Ubuntu, Debian, Mint | `linux-x64.deb` |
| Other Linux | `linux-x64.tar.xz` |

The apps do not have a paid Apple or Microsoft certificate, so the system asks before the first start:

- **Mac:** open the app once, then choose **Open Anyway** in **System Settings > Privacy & Security**.
- **Windows:** choose **More info**, then **Run anyway**.

Songs in the app and songs in your browser are separate. To move one, export it and import it on the other side. The app does not look for updates by itself. Use **Help > Newest version**. On Windows and Linux, press Alt to show the menu.

The desktop app blocks network requests to sites that are not trusted plugins. The sample library host and localhost stay allowed for samples, local plugins and the OSC bridge.

### Check a download

GitHub signs every file with [Sigstore](https://www.sigstore.dev) while building it. This proves that the file came from this repository's release workflow. You need the [GitHub CLI](https://cli.github.com):

```sh
gh attestation verify OpenProd-*.dmg --repo torinvdb/OpenProd
```

Each release also has `openprod.cdx.json`, the list of everything in the app and the tools that built it (CycloneDX SBOM), and `openprod.openvex.json`, which explains known vulnerabilities that do not affect it (OpenVEX).

### Build it yourself

```sh
npm install && npm run build
cd desktop
npm install
npm run pack       # writes the installer for this system to desktop/out
npm run smoke      # starts the packaged app and renders a song
```

Windows needs [Inno Setup 6](https://jrsoftware.org/isinfo.php) for the installer. `npm run pack -- --dir` stops before it.

## With Node.js

Needs Node.js 20 or newer.

```sh
npx github:torinvdb/OpenProd
```

This builds the studio once and opens it at http://localhost:5170. The docs are at http://localhost:5170/docs/.

## From a clone

```sh
git clone https://github.com/torinvdb/OpenProd
cd OpenProd
npm install
npm run dev
```

| Command | What it does |
| --- | --- |
| `npm run dev` | Development server with hot reload |
| `npm run build` | Production build of the studio and these docs into `dist/` |
| `npm test` | Run the test suite |
| `npx openprod` | Serve `dist/` on http://localhost:5170 |
| `npx openprod doctor` | Check Node, the build, the port and optional tools |
| `npm run sounds` | Export the factory sounds as WAV and SFZ into `dist/sounds` |
| `npm run docs` | Rebuild only the docs |

## With Docker

```sh
docker build -t openprod .
docker run --rm -p 5170:5170 openprod
```

## Publish your own copy on GitHub Pages

1. Fork or push the repository to GitHub.
2. On a fork, open the **Actions** tab and enable workflows. GitHub turns workflows off on forks by default. Without this step, the Pages workflow does not run.
3. In the repository, open **Settings > Pages** and set **Source** to **GitHub Actions**. Do not choose **Deploy from a branch**. That setting serves the source files, so the app stays blank.
4. Push to `main`, or open **Actions > Pages** and choose **Run workflow**. The workflow in `.github/workflows/pages.yml` builds the studio and the docs and publishes both.

Browsers only allow audio worklets and Web MIDI on https or localhost, so phones need the https site, not a LAN address.

## Check your setup

```sh
npx openprod doctor
```

It reports the Node version, whether the build exists, whether port 5170 is free and whether the optional `playwright-core` package (used only by `openprod render`) is installed.

## Browser support

| Browser | Status |
| --- | --- |
| Chrome, Edge, Brave, Opera, Arc (desktop and Android) | Everything, including MIDI and folder export |
| Firefox | Everything except picking a folder for USB export (it downloads a zip instead) |
| Safari (macOS, iPhone, iPad) | Everything except Web MIDI and folder export |
