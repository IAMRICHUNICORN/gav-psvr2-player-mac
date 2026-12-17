#!/usr/bin/env python3
"""Native Messaging host: accept only completed local browser video files."""
import json
import os
from pathlib import Path
import struct
import subprocess
import sys
import time
import uuid

BASE = Path.home() / "Library/Application Support/UNICORN VR Browser"
APP = Path.home() / "Applications/UNICORN VR Browser Lab.app"

def read_message():
    header = sys.stdin.buffer.read(4)
    if len(header) != 4:
        raise ValueError("Missing header")
    size, = struct.unpack("=I", header)
    if not 0 < size <= 8192:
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
        ["/usr/bin/open", "-a", str(APP), "unicornvr06://open/" + identifier],
        capture_output=True, timeout=15, check=False)
    if result.returncode:
        request.unlink(missing_ok=True)
        raise ValueError("Could not launch Browser Lab")
    return {"ok": True}

try:
    reply(handoff(read_message()))
except Exception as error:
    # Do not log the media URL or full file path.
    reply({"ok": False, "error": "Native handoff failed: " + type(error).__name__})
