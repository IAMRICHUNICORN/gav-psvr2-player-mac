#!/usr/bin/env python3
"""Native Messaging host: accept only completed local browser video files."""
import base64
import http.server
import math
import shutil
import tempfile
import threading
import json
import os
from pathlib import Path
import struct
import subprocess
import sys
import time
import uuid

BASE = Path.home() / "Library/Application Support/UNICORN VR Browser 061"
APP = Path.home() / "Applications/UNICORN VR Browser Lab 0.6.1.app"

def read_message():
    header = sys.stdin.buffer.read(4)
    if len(header) != 4:
        raise ValueError("Missing header")
    size, = struct.unpack("=I", header)
    if not 0 < size <= 512 * 1024:
        raise ValueError("Invalid message size")
    payload = sys.stdin.buffer.read(size)
    if len(payload) != size:
        raise ValueError("Incomplete message")
    return json.loads(payload)

def reply(message):
    data = json.dumps(message).encode("utf-8")
    sys.stdout.buffer.write(struct.pack("=I", len(data)) + data)
    sys.stdout.buffer.flush()

def handoff(message):
    path = Path(message["path"])
    if not path.is_absolute():
        raise ValueError("Expected an absolute local file path")
    path = path.resolve(strict=True)
    if not path.is_file() or path.suffix.lower() not in {".mp4", ".m4v", ".mov"}:
        raise ValueError("Unsupported local video file")
    if path.parent.name != "UNICORN-VR":
        raise ValueError("Expected a file from the UNICORN-VR download folder")
    if not APP.is_dir():
        raise ValueError("Browser Lab is not installed")
    requests = BASE / "requests"
    requests.mkdir(mode=0o700, parents=True, exist_ok=True)
    requests.chmod(0o700)
    # Prune stale one-time request files; never remove video downloads.
    for stale in requests.glob("*.json"):
        if stale.stat().st_mtime < time.time() - 600:
            stale.unlink(missing_ok=True)
    identifier = str(uuid.uuid4())
    request = requests / (identifier + ".json")
    fd = os.open(request, os.O_CREAT | os.O_EXCL | os.O_WRONLY, 0o600)
    with os.fdopen(fd, "w", encoding="utf-8") as file:
        json.dump({"path": str(path), "created": time.time()}, file)
    result = subprocess.run(
        ["/usr/bin/open", "-a", str(APP), "unicornvr061://open/" + identifier],
        capture_output=True, timeout=15, check=False)
    if result.returncode:
        request.unlink(missing_ok=True)
        raise ValueError("Could not launch Browser Lab")
    return {"ok": True}

# Streaming relay: original fMP4 bytes only. Private spool, loopback-only random URL,
# bounded memory/disk. No cookies, credentials, media URLs, or external network use.
MAX_SPOOL = 1024 * 1024 * 1024
class Relay:
    def __init__(self):
        sessions = BASE / "sessions"
        sessions.mkdir(mode=0o700, parents=True, exist_ok=True)
        for old in sessions.iterdir():
            try:
                uuid.UUID(old.name)
                stamp=(old/"clock.json").stat().st_mtime if (old/"clock.json").exists() else old.stat().st_mtime
                if old.is_dir() and not old.is_symlink() and time.time()-stamp>86400:
                    shutil.rmtree(old)
            except (OSError,ValueError):
                pass
        self.id = str(uuid.uuid4())
        self.dir = sessions / self.id
        self.dir.mkdir(mode=0o700)
        self.video = self.dir / "video.bin"
        self.video.touch(mode=0o600)
        self.clock = self.dir / "clock.json"
        self.cancel = self.dir / "stop"
        self.cv = threading.Condition()
        self.closed = False
        self.size = 0
        self.started = False
        self.checked = False
        self.prefix = bytearray()
        self.last_clock = None
        relay = self
        class Handler(http.server.BaseHTTPRequestHandler):
            def log_message(self, *_): pass
            def do_GET(self):
                if self.path != f"/{relay.id}/video.mp4":
                    self.send_error(404)
                    return
                self.send_response(200)
                self.send_header("Content-Type","video/mp4")
                self.send_header("Cache-Control","no-store")
                self.send_header("Connection","close")
                self.end_headers()
                self.connection.settimeout(30)
                try:
                    with relay.video.open("rb") as f:
                        while True:
                            data = f.read(256*1024)
                            if data:
                                self.wfile.write(data)
                                continue
                            with relay.cv:
                                if relay.closed: break
                                relay.cv.wait(timeout=0.25)
                except (OSError, ValueError):
                    pass
        self.server = http.server.ThreadingHTTPServer(("127.0.0.1",0), Handler)
        self.server.daemon_threads = True
        threading.Thread(target=self.server.serve_forever,daemon=True).start()
    def close(self):
        with self.cv:
            self.closed = True
            self.cv.notify_all()
        self.server.shutdown()
        self.server.server_close()
        shutil.rmtree(self.dir, ignore_errors=True)
    def write_clock(self, m):
        vals = [m.get(k) for k in ("time","rate","width","height")]
        if not all(type(v) in (float,int) and math.isfinite(v) for v in vals):
            raise ValueError("Invalid browser clock")
        t, rate, w, h = vals
        if not (0 <= t <= 86400 and 0 <= rate <= 4 and 0<w<=16384 and 0<h<=16384):
            raise ValueError("Invalid browser clock range")
        if self.last_clock and (w,h) != self.last_clock[1:]:
            raise ValueError("Adaptive size change; stop rather than silently reducing quality")
        if self.last_clock and t < self.last_clock[0]-0.25:
            raise ValueError("Seek/discontinuity; re-arm")
        self.last_clock = (t,w,h)
        tmp = self.dir/"clock.tmp"
        tmp.write_text(json.dumps({"time":t,"rate":rate,"width":w,"height":h,
                                   "paused":bool(m.get("paused")), "updated":time.time()}))
        os.replace(tmp,self.clock)
    def chunk(self,m):
        data = base64.b64decode(m.get("data",""), validate=True)
        if not 0 < len(data) <= 128*1024 or self.size+len(data)>MAX_SPOOL:
            raise ValueError("Relay size cap; stop and restart")
        # Initial MP4 must contain a complete moov. Reject common encryption
        # markers conservatively; this is not a DRM detector or DRM workaround.
        if not self.checked:
            self.prefix.extend(data)
            if len(self.prefix)>4*1024*1024:
                raise ValueError("MP4 initialization segment not found")
            end=0
            while end+8<=len(self.prefix):
                length,kind=struct.unpack_from(">I4s",self.prefix,end)
                if length<8: raise ValueError("Unsupported MP4 box")
                if end+length>len(self.prefix): break
                box=self.prefix[end:end+length]
                if kind==b"moov":
                    if any(marker in box for marker in (b"encv",b"enca",b"pssh",b"tenc")):
                        raise ValueError("Protected MP4 is not supported")
                    self.checked=True
                    break
                if kind not in (b"ftyp",b"free",b"sidx",b"skip",b"wide"):
                    raise ValueError("Expected unprotected MP4 initialization")
                end+=length
            if not self.checked:
                return
            data=bytes(self.prefix)
            self.prefix.clear()
        # Abort on common encrypted fragment markers; fail closed rather than decrypt.
        if b"senc" in data or b"pssh" in data:
            raise ValueError("Potential encrypted fragment; stopped")
        with self.video.open("ab") as f:
            f.write(data)
        self.size += len(data)
        with self.cv: self.cv.notify_all()
    def maybe_start(self):
        if self.started or not self.checked or self.size<256*1024 or not self.clock.exists():
            return
        if not APP.is_dir(): raise ValueError("Browser Lab 0.6.1 is not installed")
        requests=BASE/"requests"
        requests.mkdir(mode=0o700,parents=True,exist_ok=True)
        identifier=str(uuid.uuid4())
        request=requests/(identifier+".json")
        fd=os.open(request,os.O_CREAT|os.O_EXCL|os.O_WRONLY,0o600)
        with os.fdopen(fd,"w") as f:
            json.dump({"mode":"mse","session":self.id,"port":self.server.server_port,"created":time.time()},f)
        result=subprocess.run(["/usr/bin/open","-a",str(APP),"unicornvr061://open/"+identifier],
                              capture_output=True, timeout=15,check=False)
        if result.returncode:
            request.unlink(missing_ok=True)
            raise ValueError("Could not launch Browser Lab")
        self.started=True
        reply({"ok":True,"kind":"started"})
    def run(self):
        try:
            while not self.cancel.exists():
                m=read_message()
                if self.cancel.exists() or m.get("kind")=="stop": break
                if m.get("kind")=="chunk":
                    self.chunk(m)
                    reply({"ok":True,"kind":"ack"})
                elif m.get("kind")=="clock":
                    self.write_clock(m)
                else: raise ValueError("Unknown relay message")
                self.maybe_start()
            reply({"ok":True,"kind":"ended"})
        finally: self.close()

if __name__ == "__main__":
    try:
        first=read_message()
        if first.get("kind")=="start": Relay().run()
        else: reply(handoff(first))
    except Exception as error:
        # Never log the full media URL, access token or user media path.
        reply({"ok":False,"error": str(error) if isinstance(error,ValueError) else type(error).__name__})
