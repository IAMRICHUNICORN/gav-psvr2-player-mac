// Runs in the page world, only on the explicitly armed origin and reload.
// No URL, cookie, request interception or decrypted-frame access.
(() => {
  const TAG = "UNICORN_VR_061";
  let ready = false, stopped = false, pending = [], bytes = 0, selected = null, media = null;
  let attachedVideo = null, lastClock = null;
  // The browser may perform tiny automatic gap corrections even without user input.
  // The sequential native decoder cannot rewind, so tolerate only a narrowly
  // bounded correction around the current playback clock.
  function seekDelta(time, sample, now) {
    const elapsed = Math.max(0, Math.min(1, (now - sample.stamp) / 1000));
    const predicted = sample.time + (sample.paused ? 0 : elapsed * sample.rate);
    return {delta: time - predicted, backward: time - sample.time};
  }
  function publishClock(v) {
    const sample = {time:v.currentTime, paused:v.paused || v.seeking || v.readyState < 3,
      rate:v.playbackRate, width:v.videoWidth, height:v.videoHeight};
    lastClock = {...sample, stamp:performance.now()};
    post("clock", sample);
  }
  if (!window.MediaSource || !window.SourceBuffer) return;
  const originals = { add: MediaSource.prototype.addSourceBuffer, append: SourceBuffer.prototype.appendBuffer,
    create: URL.createObjectURL, change: SourceBuffer.prototype.changeType };
  const urls = new Map();
  function create(obj) {
    const url = originals.create.call(URL, obj);
    if (obj instanceof MediaSource) urls.set(url, obj);
    return url;
  }
  function change(type) { if (this === selected) stop("Codec change; re-arm."); return originals.change.call(this,type); }
  URL.createObjectURL = create;
  if (originals.change) SourceBuffer.prototype.changeType = change;
  const tracked = new WeakMap();
  const post = (kind, extra = {}) => window.postMessage({tag: TAG, direction: "from-page", kind, ...extra}, location.origin);
  function stop(reason) {
    if (stopped) return;
    stopped = true; pending = []; bytes = 0;
    clearInterval(timer); post("stop", {reason});
    if (MediaSource.prototype.addSourceBuffer === add) MediaSource.prototype.addSourceBuffer = originals.add;
    if (SourceBuffer.prototype.appendBuffer === append) SourceBuffer.prototype.appendBuffer = originals.append;
    if (URL.createObjectURL === create) URL.createObjectURL = originals.create;
    if (originals.change && SourceBuffer.prototype.changeType === change) SourceBuffer.prototype.changeType = originals.change;
    urls.clear();
  }
  function add(type) {
    const b = originals.add.call(this, type);
    if (/^video\/mp4(?:;|$)/i.test(type)) tracked.set(b, {type, source:this});
    return b;
  }
  function append(input) {
    // Preserve the original invocation and its exceptions.
    const result = originals.append.call(this, input);
    const meta = tracked.get(this);
    if (stopped || !meta) return result;
    if (selected && selected !== this) { stop("Multiple video SourceBuffers; re-arm on a single video."); return result; }
    selected = this; media = meta.source;
    const data = input instanceof ArrayBuffer ? new Uint8Array(input) :
      new Uint8Array(input.buffer, input.byteOffset, input.byteLength);
    if (data.byteLength > 16 * 1024 * 1024) { stop("Oversize MSE segment."); return result; }
    const copy = data.slice().buffer;
    if (ready && attachedVideo) post("segment", {data:copy});
    else {
      bytes += copy.byteLength;
      if (bytes > 32 * 1024 * 1024) stop("Initial MSE queue exceeded limit.");
      else pending.push(copy);
    }
    return result;
  }
  MediaSource.prototype.addSourceBuffer = add;
  SourceBuffer.prototype.appendBuffer = append;
  const onMessage = e => {
    if (e.source !== window || e.origin !== location.origin ||
        e.data?.tag !== TAG || e.data.direction !== "to-page") return;
    if (e.data.kind === "stop") stop("Stopped by extension.");
    if (e.data.kind === "ready") { ready = true; post("ready"); }
  };
  window.addEventListener("message", onMessage);
  window.addEventListener("encrypted", () => stop("Encrypted media is unsupported."), true);
  window.addEventListener("pagehide", () => stop("Page closed."), {once:true});
  // Confirm the selected MSE source belongs to a single playing HTML video.
  const timer = setInterval(() => {
    if (stopped || !ready || !selected) return;
    const videos = [...document.querySelectorAll("video")].filter(v => v.currentSrc.startsWith("blob:") && v.videoWidth);
    if (videos.length !== 1) {
      if (videos.length > 1) stop("More than one MSE video; unsupported.");
      return;
    }
    const v = videos[0];
    if (urls.get(v.currentSrc) !== media) { stop("Cannot confirm selected video belongs to captured MediaSource."); return; }
    if (v.mediaKeys) { stop("Encrypted media is unsupported."); return; }
    if (attachedVideo && attachedVideo !== v) { stop("Video changed; re-arm."); return; }
    if (!attachedVideo) {
      // Do not open the native decoder in the middle of initial browser seeks.
      if (v.seeking) return;
      attachedVideo = v;
      v.addEventListener("seeking", () => {
        if (stopped || !lastClock) return;
        const {delta, backward} = seekDelta(v.currentTime, lastClock, performance.now());
        if (Number.isFinite(delta) && Math.abs(delta) <= 0.35 && backward >= -0.10) {
          console.info("UNICORN VR MSE: small clock correction", delta.toFixed(3) + "s");
          publishClock(v);
          return;
        }
        stop("Seek/discontinuity: " + lastClock.time.toFixed(3) + "s → " + v.currentTime.toFixed(3) +
          "s (clock correction " + delta.toFixed(3) + "s); sequential stream must be re-armed.");
      });
      v.addEventListener("ended", () => stop("Video ended."), {once:true});
      publishClock(v);
      for (const data of pending) post("segment", {data});
      pending=[]; bytes=0;
    }
    publishClock(v);
  }, 100);
})();
