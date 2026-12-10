"use strict";

const { contextBridge, ipcRenderer, webUtils } = require("electron");

contextBridge.exposeInMainWorld("weldDesktop", {
  pathForFile(file) {
    try { return webUtils.getPathForFile(file); } catch (err) { return ""; }
  },
  openFile(options) {
    return ipcRenderer.invoke("desktop-open-file", options || {});
  },
  saveBytes(options) {
    return ipcRenderer.invoke("desktop-save-bytes", options || {});
  },
  copyEmf(bytes) {
    return ipcRenderer.invoke("desktop-copy-emf", bytes);
  },
  onCloseRequest(handler) {
    ipcRenderer.on("desktop-request-close", () => handler());
  },
  allowClose() {
    ipcRenderer.send("desktop-allow-close");
  },
});
