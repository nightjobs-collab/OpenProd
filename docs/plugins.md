# Plugins

OpenProd runs plugins made for browsers, in the open format **Web Audio Modules 2** (WAM). There are effects and instruments.

VST, AU, AAX and CLAP plugins are programs for your operating system. No browser can load them. To use one on a part, export stems and add the plugin in a desktop DAW, or export a DAWproject file. See [Export and formats](export.md).

## Add a plugin

1. Select a track.
2. Open its device panel and choose **Plugin...**, or search for **Add a plugin** (Ctrl+K).
3. Pick one from the list, or paste the address of its `index.js`.
4. Confirm that you trust that exact plugin address.

An effect goes to the end of the chain of the track. An instrument opens on a new track. The plugin's own controls show in the device panel. Its settings are saved in the song and used in every export.

## Trust

A plugin is a program from another website. It can read and change everything OpenProd keeps in your browser. OpenProd asks once for each exact plugin address and loads nothing before you say yes. A different file on the same site needs its own yes. A version in the address, such as `@0.2.54`, is part of that address. A song you open cannot load a plugin on its own.

**Plugins you trust** at the bottom of the plugin window lists each address. **Stop trusting** removes permission for that address and turns the plugin off. Reload the page to clear code that already ran. Trust saved by older versions was kept per site, so it is not carried over. OpenProd asks again for each plugin address.

## Security policy

The web build and the desktop app send a Content Security Policy. It blocks embedded objects, base URL changes, frames and form posts. Live coding and some plugins run JavaScript through `new Function`, so `script-src` keeps `'unsafe-eval'`. Without it, live coding stops. Scripts, styles, images and connections may come from `https` sites, so the sample library and trusted plugins can load. In the desktop app, the shell also blocks network requests to origins that are not in the trust list. The sample library host and localhost stay allowed.

## Good to know

- A plugin needs an internet connection the first time. Browsers may keep it for later.
- The knobs of a plugin cannot be automated yet.
- Some plugins act on notes a few milliseconds late in an export, because they do part of their work outside the audio thread.
