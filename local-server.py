"""Static development server with the isolation headers required by WebAssembly."""
from http.server import SimpleHTTPRequestHandler, ThreadingHTTPServer
import errno
import os
import re
import sys


class _RangeReader:
    """File wrapper that stops the copy loop at the end of the requested range."""

    def __init__(self, fileobj, remaining):
        self.fileobj = fileobj
        self.remaining = remaining

    def read(self, amount=-1):
        if self.remaining <= 0:
            return b""
        if amount is None or amount < 0 or amount > self.remaining:
            amount = self.remaining
        data = self.fileobj.read(amount)
        self.remaining -= len(data)
        return data

    def close(self):
        self.fileobj.close()


class IsolatedHandler(SimpleHTTPRequestHandler):
    # MODIFIED: the player seeks the narration to the end of each math segment, which
    # needs byte-range support. SimpleHTTPRequestHandler ignores Range, so the browser
    # reports the media as unseekable and every seek snaps back to 0.
    def send_head(self):
        path = self.translate_path(self.path)
        if os.path.isdir(path) or not os.path.isfile(path):
            return super().send_head()

        match = re.match(r"bytes=(\d*)-(\d*)$", self.headers.get("Range", "").strip())
        if not match:
            return super().send_head()

        size = os.path.getsize(path)
        start_raw, end_raw = match.groups()
        if start_raw:
            start = int(start_raw)
            end = int(end_raw) if end_raw else size - 1
        else:
            start = max(size - int(end_raw), 0)
            end = size - 1
        if start >= size or start > end:
            self.send_response(416)
            self.send_header("Content-Range", f"bytes */{size}")
            self.send_header("Content-Length", "0")
            self.end_headers()
            return None
        end = min(end, size - 1)

        f = open(path, "rb")
        f.seek(start)
        self.send_response(206)
        self.send_header("Content-Type", self.guess_type(path))
        self.send_header("Accept-Ranges", "bytes")
        self.send_header("Content-Range", f"bytes {start}-{end}/{size}")
        self.send_header("Content-Length", str(end - start + 1))
        self.end_headers()
        return _RangeReader(f, end - start + 1)

    def end_headers(self):
        self.send_header("Accept-Ranges", "bytes")
        self.send_header("Cross-Origin-Opener-Policy", "same-origin")
        self.send_header("Cross-Origin-Embedder-Policy", "require-corp")
        self.send_header("Cross-Origin-Resource-Policy", "same-origin")
        super().end_headers()


def create_server(port):
    try:
        return ThreadingHTTPServer(("127.0.0.1", port), IsolatedHandler)
    except OSError as error:
        if error.errno != errno.EADDRINUSE:
            raise
        print(f"Port {port} is already in use; choosing a free port instead.", file=sys.stderr)
        return ThreadingHTTPServer(("127.0.0.1", 0), IsolatedHandler)


if __name__ == "__main__":
    port = int(os.environ.get("PORT", "8000"))
    server = create_server(port)
    print(f"Serving current directory at http://127.0.0.1:{server.server_address[1]}", flush=True)
    try:
        server.serve_forever()
    except KeyboardInterrupt:
        print("\nStopping server.")
        server.server_close()
