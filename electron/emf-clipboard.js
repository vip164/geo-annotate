"use strict";

const koffi = require("koffi");

const CF_ENHMETAFILE = 14;
const gdi32 = koffi.load("gdi32.dll");
const user32 = koffi.load("user32.dll");
const SetEnhMetaFileBits = gdi32.func("void* __stdcall SetEnhMetaFileBits(uint32 cbBuffer, uint8* lpData)");
const DeleteEnhMetaFile = gdi32.func("int __stdcall DeleteEnhMetaFile(void* hemf)");
const OpenClipboard = user32.func("int __stdcall OpenClipboard(void* hwnd)");
const EmptyClipboard = user32.func("int __stdcall EmptyClipboard()");
const SetClipboardData = user32.func("void* __stdcall SetClipboardData(uint32 format, void* hMem)");
const CloseClipboard = user32.func("int __stdcall CloseClipboard()");

function copyEmf(bytes) {
  const data = Buffer.from(bytes);
  if (!data.length || data.length > 80 * 1024 * 1024) throw new Error("EMF 大小无效");
  const handle = SetEnhMetaFileBits(data.length, data);
  if (!handle) throw new Error("SetEnhMetaFileBits failed");
  if (!OpenClipboard(null)) {
    DeleteEnhMetaFile(handle);
    throw new Error("OpenClipboard failed");
  }
  let owned = true;
  try {
    if (!EmptyClipboard()) throw new Error("EmptyClipboard failed");
    if (!SetClipboardData(CF_ENHMETAFILE, handle)) throw new Error("SetClipboardData failed");
    owned = false;
  } finally {
    CloseClipboard();
    if (owned) DeleteEnhMetaFile(handle);
  }
}

module.exports = { copyEmf };
