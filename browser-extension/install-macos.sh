#!/bin/bash
# Repeatable user-local installation; does not replace stable UNICORN VR.
set -euo pipefail
ROOT="$(cd "$(dirname "$0")/.." && pwd)"
APP="$HOME/Applications/UNICORN VR Browser Lab 0.6.1.app"
BASE="$HOME/Library/Application Support/UNICORN VR Browser 061"
HOSTS="$HOME/Library/Application Support/BraveSoftware/Brave-Browser/NativeMessagingHosts"
CHROME_HOSTS="$HOME/Library/Application Support/Google/Chrome/NativeMessagingHosts"
PYTHON="$(command -v python3)"
if [ "$(uname -s)" != Darwin ]; then echo "macOS required"; exit 1; fi
if pgrep -f 'UNICORN VR Browser Lab 0[.]6[.]1[.]app/Contents/MacOS/psvr2player' >/dev/null; then
    echo "Quit Browser Lab, then run this installer again."; exit 1
fi
brew list --versions ffmpeg libusb
if [ -z "$(brew list --versions ffmpeg)" ] || [ -z "$(brew list --versions libusb)" ]; then
    echo "Install dependencies: brew install ffmpeg libusb"; exit 1
fi
make -C "$ROOT/player" -j4
mkdir -p "$HOME/Applications" "$BASE/extension" "$BASE/requests" "$HOSTS" "$CHROME_HOSTS"
chmod 700 "$BASE" "$BASE/requests"
# Stage new application, verify signature, then replace only our experimental app.
STAGE="$HOME/Applications/.UNICORN-VR-Browser061-Lab-stage.app"
rm -rf "$STAGE"
ditto "$ROOT/player/PSVR2Player.app" "$STAGE"
codesign --verify --deep --strict "$STAGE"
if [ -e "$APP" ]; then
    BACKUP="$HOME/Applications/.UNICORN-VR-Browser061-Lab-previous.app"
    rm -rf "$BACKUP"
    mv "$APP" "$BACKUP"
fi
mv "$STAGE" "$APP"
cp "$ROOT/browser-extension/manifest.json" "$ROOT/browser-extension/background.js" "$ROOT/browser-extension/mse-main.js" "$ROOT/browser-extension/mse-relay.js" "$BASE/extension/"
cp "$ROOT/browser-extension/native_host.py" "$BASE/native_host.py"
# Explicit interpreter path; Brave may launch native hosts with a short PATH.
"$PYTHON" - "$BASE" "$HOSTS" "$CHROME_HOSTS" "$PYTHON" <<'PY'
import json, os, pathlib, shlex, sys
base, brave_hosts, chrome_hosts = map(pathlib.Path, sys.argv[1:4])
python = sys.argv[4]
launcher = base / "native-host"
launcher.write_text("#!/bin/sh\nexec " + shlex.quote(python) + " " + shlex.quote(str(base / "native_host.py")) + "\n")
launcher.chmod(0o700)
manifest = {
    "name": "local.unicorn.vrplayer.browserlab061",
    "description": "UNICORN VR browser handoff",
    "path": str(launcher),
    "type": "stdio",
    "allowed_origins": ["chrome-extension://fmeidaaaafheabajnogaieenjojabchh/"],
}
# Some Brave/macOS builds resolve native hosts through the Chrome path.
# Register only this versioned host and its exact allowed extension origin.
for hosts in (brave_hosts, chrome_hosts):
    target = hosts / (manifest["name"] + ".json")
    target.write_text(json.dumps(manifest, indent=2) + "\n")
    target.chmod(0o600)
    print("Registered native host:", target)
PY
echo "Installed: $APP"
echo "Quit Brave completely (Cmd+Q), then reopen it before testing Native Messaging."
echo "In Brave open brave://extensions, enable Developer mode, Load unpacked:"
echo "$BASE/extension"
echo "Extension ID: fmeidaaaafheabajnogaieenjojabchh"
open -a "Brave Browser" "brave://extensions/"
