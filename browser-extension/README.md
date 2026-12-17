# UNICORN VR Browser Lab 0.6.1 — native MSE relay (experimental)

Separate branch, app, bundle ID, extension ID, native host and data paths.
0.6.0 / 0.5.1 and upstream PR #7 remain unchanged. This source candidate has
not been built on macOS or validated on a physical PSVR2.

## Quality contract

- For compatible, explicitly authorized unprotected MSE fragmented MP4 video,
  relay the original compressed video bytes as the browser receives them.
  No screen capture, video encoding, spatial downscale or bitrate conversion
  in this playback route. The native FFmpeg/libav decoder uses existing
  CoreVideo/Metal rendering and preserves nominal source frame dimensions.
- Fail on a browser-reported resolution change instead of silently switching
  to a lower resolution. If decoded dimensions differ from the browser's
  reported video dimensions, stop. The browser still chooses its adaptive
  representation; set maximum source quality in the site's player first.
- Original-resolution decoding does not mean pixel-identical color rendering:
  the original decoder still converts to NV12/P010, and display projection,
  color/HDR handling and optical correction retain existing limitations.
- No automatic fallback to window capture for VR video. Browser window capture
  remains available explicitly for ordinary 2D navigation.

## Install on your Mac

Apple Silicon macOS 13+, Command Line Tools, Homebrew FFmpeg and libusb,
Python 3, Brave, PSVR2 via powered Sony PC adapter. Quit other VR players
first; two renderers must not use the headset simultaneously.

From the root of this branch:
```bash
bash browser-extension/install-macos.sh
```

This creates `~/Applications/UNICORN VR Browser Lab 0.6.1.app` and
`~/Library/Application Support/UNICORN VR Browser 061/`. The app uses
ad-hoc signing and Homebrew libraries. It does not replace 0.6.0.
Disable the old Brave extension while testing 0.6.1 (do not delete it).
In `brave://extensions` enable Developer mode, choose **Load unpacked** and
select:
```
~/Library/Application Support/UNICORN VR Browser 061/extension
```
Expected extension ID: `fmeidaaaafheabajnogaieenjojabchh`.
Pin **UNICORN VR 0.6.1 — Play in VR**. 

## First physical test (MSE)

1. Select the PSVR2 extended display, 120 Hz; open Brave and the **0.6.1**
   app. Click **Brave in VR / return (Y)** in the Remote. Grant macOS
   Screen Recording permission if prompted; a restart may be needed.
2. On a permitted unprotected MSE MP4 video page, right-click the page and
   select **UNICORN VR: arm MSE (reload page)** (possibly inside the
   extension context-menu submenu). Grant temporary access to that site.
   The page reloads intentionally: the relay must receive the initialization
   segment from the beginning. No site URL, cookie, access token or request
   headers are sent to the native host.
3. Start the intended video and choose its highest source quality. The
   badge **ARM** means armed; **VR** means native playback was requested,
   not that decoding or headset rendering has been verified. In the Remote,
   verify **MSE**, the actual decoded width/height, and the log
   `~/Library/Logs/UNICORN-VR-Browser061.log`. Use **F/G** in the focused
   Remote to select VR180/SBS or other correct projection/stereo.
4. Brave continues playing sound and supplies its media clock. Choose
   PS VR2 in macOS Sound if necessary; play/pause and volume are controlled
   in Brave for this experimental mode. The original Brave window remains
   open. Headset playback has no independent seek, auto-pause or benchmark
   support for MSE yet. Seeking or changing video source/size ends the relay.
5. Click the Remote's Brave return button, or press Y while the Remote is
   focused (not while typing in Brave). This stops the relay and returns to
   the 2D browser view. Do not expect the Y key to work globally in Brave.
   Clicking the MSE context-menu action again also stops an armed relay.
6. Verify ordinary local video playback and previous direct MP4/MOV handoff
   independently. For a direct file, click the extension icon or use the
   original **Play video in UNICORN VR** context-menu action; that path
   still uses download-then-play, without re-encoding.

## Architecture and current boundaries

Explicit, temporary per-site permission registers document-start scripts.
The MAIN-world script observes original video/mp4 SourceBuffer additions
and appendBuffer inputs for one MediaSource, checks that the current sole
blob video is attached to it, and stops on detected encryption, seek, codec
switch or multiple video buffers. The isolated relay sends bounded chunks
through Native Messaging. A private temporary 1 GiB maximum spool and
loopback-only HTTP server (random session path) feed libav sequentially. The
player's existing six-frame queue uses the sampled Brave clock; no screen
capture in MSE playback. A short startup lag and continued browser decoding
are expected. A local seekable file path and network MSE path remain separate.
The browser's session and Shields are not modified.

Scope: first unprotected fragmented MP4 video SourceBuffer in the top-level
document using main-thread MSE with a normal object URL. Both combined
audio/video MP4 and a video-only MP4 SourceBuffer are candidates; Brave
handles audio. Cross-origin embedded video, worker-based MSE, WebM MSE,
multiple simultaneous video buffers, track switches, discontinuities,
standalone raw HLS/DASH manifest URLs, WebRTC and DRM playback are not
implemented/tested. HLS or DASH sites may work if they deliver compatible
fMP4 via this MSE path. Do not infer DRM absence from an EME flag alone;
protected or otherwise unauthorized content is unsupported. Never bypass
access controls. The conservative initial and fragment encryption-marker
checks can reject valid media and are not a complete DRM detector.

The temporary spool is removed on normal stop; an abnormal process kill
may leave one private session directory. The host prunes inactive sessions
older than 24h on future start. Never log media URLs, cookies, tokens or
request headers. No public listener or remote data transfer. The host
rejects oversize messages and aborts on queue/storage caps instead of losing
bytes silently. A page is untrusted; only enable on sites where local
playback is authorized. Do not enable on unrelated pages.

## Automated checks

```bash
python3 browser-extension/test_relay.py -v
node --check browser-extension/background.js
node --check browser-extension/mse-main.js
node --check browser-extension/mse-relay.js
bash -n browser-extension/install-macos.sh
```

Linux test: synthetic 4320×2160 60fps H.264 fragmented MP4, byte-identical
relay output and successful loopback ffprobe with the original codec,
dimensions and nominal frame rate. Also tested size-change rejection,
conservative encrypted-init rejection and spool cleanup. JavaScript syntax,
Python syntax, shell syntax and plist/manifest parses validated. No claim
of real-time 4K60 throughput or tested audio synchronization on Apple
Silicon. Brave's permissions/registration, native messaging, macOS build,
Metal steady playback, real headset fps/drop rates, end/restart and
return behavior still need physical testing.

## Rollback

Quit 0.6.1, disable its unpacked extension, and open the existing
0.6.0/0.5.1 app. If desired remove only the versioned app, its own extension
and native host manifest `local.unicorn.vrplayer.browserlab061.json`, and
its own support directory after checking for active processes. The previous
app/extension, original repo branches and downloaded files are preserved.
