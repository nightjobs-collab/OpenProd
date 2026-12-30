// Gives the page one narrow bridge to tell the shell when the plugin trust list changes.
const { contextBridge, ipcRenderer } = require("electron");

contextBridge.exposeInMainWorld("openprodDesktop", {
  trustChanged(urls) {
    if (!Array.isArray(urls)) return;
    ipcRenderer.sendSync("openprod:trust-changed", urls.filter((url) => typeof url === "string"));
  },
});
