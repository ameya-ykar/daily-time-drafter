const { contextBridge, ipcRenderer } = require("electron");

contextBridge.exposeInMainWorld("dtdEodDesktop", {
  shrinkToMini: () => ipcRenderer.invoke("app:shrink-to-mini"),
});
