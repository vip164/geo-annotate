"use strict";

const { app, BrowserWindow, dialog, ipcMain, Menu } = require("electron");
const fs = require("fs");
const path = require("path");
const { copyEmf } = require("./emf-clipboard");

function withExtension(filePath, extension) {
  if (!extension) return filePath;
  const suffix = "." + extension.toLowerCase();
  return path.extname(filePath).toLowerCase() === suffix ? filePath : filePath + suffix;
}

function createWindow() {
  const win = new BrowserWindow({
    width: 1280,
    height: 800,
    minWidth: 960,
    minHeight: 640,
    title: "焊接示意图标注",
    backgroundColor: "#ffffff",
    titleBarStyle: "hidden",
    titleBarOverlay: {
      color: "#ffffff",
      symbolColor: "#1c2834",
      height: 35,
    },
    webPreferences: {
      preload: path.join(__dirname, "preload.js"),
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: false,
    },
  });
  win.loadFile(path.join(__dirname, "..", "index.html"));
  win.on("close", (event) => {
    if (win.allowClose) return;
    event.preventDefault();
    if (win.webContents.isLoading()) {
      win.allowClose = true;
      win.close();
      return;
    }
    win.webContents.send("desktop-request-close");
  });
}

app.whenReady().then(() => {
  Menu.setApplicationMenu(null);
  createWindow();
  app.on("activate", () => {
    if (BrowserWindow.getAllWindows().length === 0) createWindow();
  });
});

app.on("window-all-closed", () => {
  app.quit();
});

ipcMain.handle("desktop-open-file", async (event, options) => {
  const parent = BrowserWindow.fromWebContents(event.sender);
  const result = await dialog.showOpenDialog(parent, {
    title: "打开",
    properties: ["openFile"],
    filters: options.filters || [],
  });
  if (result.canceled || !result.filePaths[0]) return null;
  const filePath = result.filePaths[0];
  const data = await fs.promises.readFile(filePath);
  return { path: filePath, name: path.basename(filePath), data };
});

ipcMain.handle("desktop-save-bytes", async (event, options) => {
  const parent = BrowserWindow.fromWebContents(event.sender);
  let filePath = options.filePath || "";
  if (!filePath) {
    const result = await dialog.showSaveDialog(parent, {
      title: "保存",
      defaultPath: options.defaultPath || "",
      filters: options.filters || [],
    });
    if (result.canceled || !result.filePath) return null;
    filePath = withExtension(result.filePath, options.extension);
  }
  const bytes = Buffer.from(options.bytes);
  await fs.promises.writeFile(filePath, bytes);
  return filePath;
});

ipcMain.on("desktop-allow-close", (event) => {
  const win = BrowserWindow.fromWebContents(event.sender);
  if (!win || win.isDestroyed()) return;
  win.allowClose = true;
  win.close();
});

ipcMain.handle("desktop-copy-emf", async (event, bytes) => {
  copyEmf(bytes);
  return true;
});
