# UNICORN VR Browser Lab 0.6.0 — experimental

**Not a replacement for 0.4.1 stable or 0.5.1.** Separate app name, bundle
identifier, and installation path. This prototype has not been compiled on
macOS or tested on a physical PS VR2 yet.

## What it does

- Uses the actual Brave Browser, with its normal profile, Shields, tabs and
  current page. ScreenCaptureKit captures a single real window, not the desktop.
- The player renders that window as a mono virtual screen with existing head
  tracking and lens correction; the physical mouse and keyboard operate the
  actual Brave window on the Mac. No input injection or Accessibility access
  is added by Browser Lab. Keep the chosen Brave window visible on a normal
  monitor. A minimized/closed window may be unavailable.
- The extension sends an explicitly selected **direct MP4/M4V/MOV** to
  Brave's own download manager. It does not intercept requests, copy cookies,
  or change Shields. On completion the native messaging host requests local
  playback; the file remains in the browser's UNICORN-VR download folder.
- Capture stops during native libav/AVFoundation playback, and resumes with
  the same window ID on **Y** (player focused), the Remote button, Stop
  (where supported), or end of file. Browser tab, page and session remain open.
  Browser mode uses the Mac's normal audio output; choose PS VR2 in macOS
  Sound settings if needed.
- Existing F/G projection and stereo controls, C chromatic correction,
  X Smooth Mode, Z Video Info and K benchmark are retained for video playback.
  No rescaling/re-encoding of the downloaded video is performed.

## Limitations

This is a **download-then-play** prototype, not live streaming. It accepts a
direct file URL ending in MP4/M4V/MOV (including query parameters). The browser
handles authentication according to its own downloads policy; sites that
require other request context may fail. Embedded cross-origin frames, blob/MSE
streams, HLS, DASH, DRM, arbitrary web pages and controller-based input are
not supported. Only one selected Brave window is captured, and its initial
capture dimensions are capped at 2560×1600; window resize/reselection requires
exiting and re-entering browser mode. Capture may omit separate popups, menus
or protected content. Native fullscreen loading, window focus and TCC
permission behavior must be verified on macOS.

## Install on your Mac

Requirements: Apple Silicon macOS 13 or later, Command Line Tools, Homebrew
`ffmpeg` and `libusb`, Python 3, Brave Browser. Quit any running PSVR2 player
before testing; do not run two headset renderers simultaneously.

From the root of this branch run:

```bash
bash browser-extension/install-macos.sh
```

The installer builds the app and installs it at
`~/Applications/UNICORN VR Browser Lab.app`. The app signed ad hoc is intended
for development only; no system signing settings are changed. It installs the
native host only in the current user's Brave profile support directory.
Nothing writes to the original player's app or branch.

In Brave's `brave://extensions`, enable Developer mode and choose **Load
unpacked**. Select **~/Library/Application Support/UNICORN VR Browser/extension**.
The expected ID is `lbfobidiiedpdnldbdjefhoafogkphnc`. Pin the extension icon. This manual browser step
is intentional; the installer does not modify Brave's profile or security
preferences to enable extensions.

## Test in order

1. Turn on PSVR2, use Extended display (not mirroring), open Brave on the Mac
   and open Browser Lab. On desktop Remote choose **Brave in VR / return (Y)**.
   Resolve the standard macOS Screen Recording permission on the Mac; if
   macOS requires restart, quit and reopen Browser Lab. No new custom
   permission screen or Full Disk Access is required. Do not approve screen
   recording for unknown applications.
2. Check that the ordinary Brave window appears in the headset, its text is
   readable, and that mouse, click, scroll, keyboard, tabs and Shields work.
3. On a permitted direct MP4 link or page with a direct HTML5 video, select
   the extension icon or the context-menu action **Play video in UNICORN VR**.
   Badge DL means download pending, VR means that native handoff was requested
   (not proof playback started), ERR means failure. See Brave downloads and
   the extension service-worker console for errors. The sandbox-free app may
   ask the normal macOS Downloads permission; approve on the Mac if desired.
4. Once playback begins, use existing F/G if the projection is not recognized.
   Press Y while the Remote is focused or click the Remote's Brave button.
   Check the same Brave tab appears. Repeat and check end-of-file return.
5. Verify local H.264 and AV1 files, X/Z/K and 120 Hz rendering. Quit Browser
   Lab and open the stable app if the prototype fails.

The separate log is `~/Library/Logs/UNICORN-VR-Browser.log`.

## Rollback

Quit Browser Lab. Remove its unpacked extension from Brave, delete its app
and (optionally) the `local.unicorn.vrplayer.browserlab.json` manifest under
Brave's NativeMessagingHosts directory and the UNICORN VR Browser Application
Support directory. Do not delete the original app, browser profile or
downloaded videos. No change is made to 0.4.1, 0.5.1, or upstream PR #7.
