"""Local server for the annotation tool.

Serves this folder and copies an EMF onto the Windows clipboard for Visio.
"""
import os
import sys
from http.server import SimpleHTTPRequestHandler, ThreadingHTTPServer
import webbrowser

CF_ENHMETAFILE = 14


def copy_emf(data):
    if sys.platform != "win32":
        raise OSError("EMF clipboard is only available on Windows")
    import ctypes
    from ctypes import wintypes

    gdi32 = ctypes.WinDLL("gdi32", use_last_error=True)
    user32 = ctypes.WinDLL("user32", use_last_error=True)
    gdi32.SetEnhMetaFileBits.argtypes = [wintypes.UINT, ctypes.c_void_p]
    gdi32.SetEnhMetaFileBits.restype = wintypes.HANDLE
    gdi32.DeleteEnhMetaFile.argtypes = [wintypes.HANDLE]
    gdi32.DeleteEnhMetaFile.restype = wintypes.BOOL
    user32.OpenClipboard.argtypes = [wintypes.HWND]
    user32.OpenClipboard.restype = wintypes.BOOL
    user32.EmptyClipboard.argtypes = []
    user32.EmptyClipboard.restype = wintypes.BOOL
    user32.SetClipboardData.argtypes = [wintypes.UINT, wintypes.HANDLE]
    user32.SetClipboardData.restype = wintypes.HANDLE
    user32.CloseClipboard.argtypes = []
    user32.CloseClipboard.restype = wintypes.BOOL

    buffer = ctypes.create_string_buffer(data)
    handle = gdi32.SetEnhMetaFileBits(len(data), ctypes.cast(buffer, ctypes.c_void_p))
    if not handle:
        raise OSError("SetEnhMetaFileBits failed")
    if not user32.OpenClipboard(None):
        gdi32.DeleteEnhMetaFile(handle)
        raise OSError("OpenClipboard failed")
    owned = True
    try:
        if not user32.EmptyClipboard():
            raise OSError("EmptyClipboard failed")
        if not user32.SetClipboardData(CF_ENHMETAFILE, handle):
            raise OSError("SetClipboardData failed")
        owned = False
    finally:
        user32.CloseClipboard()
        if owned:
            gdi32.DeleteEnhMetaFile(handle)


class Handler(SimpleHTTPRequestHandler):
    def do_GET(self):
        if self.path.split("?", 1)[0] == "/api/health":
            body = b"weld-annot"
            self.send_response(200)
            self.send_header("Content-Type", "text/plain")
            self.send_header("Content-Length", str(len(body)))
            self.end_headers()
            self.wfile.write(body)
            return
        super().do_GET()

    def do_POST(self):
        if self.path.split("?", 1)[0] != "/api/copy-emf":
            self.send_error(404)
            return
        try:
            length = int(self.headers.get("Content-Length", "0"))
        except ValueError:
            length = 0
        if length <= 0 or length > 80 * 1024 * 1024:
            self.send_error(400)
            return
        data = self.rfile.read(length)
        try:
            copy_emf(data)
        except Exception as exc:
            body = str(exc).encode("utf-8", "replace")
            self.send_response(500)
            self.send_header("Content-Type", "text/plain; charset=utf-8")
            self.send_header("Content-Length", str(len(body)))
            self.end_headers()
            self.wfile.write(body)
            return
        body = b"ok"
        self.send_response(200)
        self.send_header("Content-Type", "text/plain")
        self.send_header("Content-Length", str(len(body)))
        self.end_headers()
        self.wfile.write(body)


def main():
    port = int(sys.argv[1]) if len(sys.argv) > 1 else 8765
    os.chdir(os.path.dirname(os.path.abspath(__file__)))
    server = ThreadingHTTPServer(("127.0.0.1", port), Handler)
    print("weld-annot http://127.0.0.1:%d/" % port)
    webbrowser.open("http://127.0.0.1:%d/" % port)
    server.serve_forever()


if __name__ == "__main__":
    main()
