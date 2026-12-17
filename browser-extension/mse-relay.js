// Isolated-world relay. Background accepts only the explicitly armed tab.
(() => {
  const TAG = "UNICORN_VR_061";
  const port = chrome.runtime.connect({name:"mse061"});
  let active = false, stopped = false, pageReady = false, pending = [], bytes = 0, inFlight = false, receivedSegment=false;
  const deadline=Date.now()+60000;
  const sendPage = kind => window.postMessage({tag:TAG,direction:"to-page",kind}, location.origin);
  function end() {
    if (stopped) return;
    stopped = true; clearInterval(timer); sendPage("stop"); pending=[]; bytes=0;
  }
  function fail(reason) { if (!stopped) { port.postMessage({kind:"stop",reason}); end(); } }
  function pump() {
    if (!active || stopped || inFlight || !pending.length) return;
    const item = pending.shift(); bytes -= item.byteLength;
    let encoded=""; for(let i=0;i<item.length;i+=16384) encoded+=String.fromCharCode(...item.subarray(i,i+16384));
    inFlight = true;
    port.postMessage({kind:"chunk", data:btoa(encoded)});
  }
  port.onMessage.addListener(msg => {
    if (msg.kind === "armed") { active = true; sendPage("ready"); }
    else if (msg.kind === "ack") { inFlight=false; pump(); }
    else if (msg.kind === "stop") end();
  });
  port.onDisconnect.addListener(end);
  const timer = setInterval(() => { if (active && !pageReady) sendPage("ready"); if(active && !receivedSegment && Date.now()>deadline) fail("No supported main-thread MP4 MSE video within 60 seconds."); }, 100);
  window.addEventListener("message", e => {
    if (!active || stopped || e.source !== window || e.origin !== location.origin ||
        e.data?.tag !== TAG || e.data.direction !== "from-page") return;
    const m=e.data;
    if (m.kind==="ready") pageReady=true;
    if (m.kind==="stop") fail(String(m.reason).slice(0,200));
    if (m.kind==="clock") port.postMessage({kind:"clock",time:m.time,paused:m.paused,rate:m.rate,width:m.width,height:m.height});
    if (m.kind==="segment" && m.data instanceof ArrayBuffer) {
      receivedSegment=true;
      const input=new Uint8Array(m.data);
      bytes += input.byteLength;
      if (bytes > 32*1024*1024) { fail("Relay queue overflow; no frames silently discarded."); return; }
      for (let i=0;i<input.length;i+=128*1024) pending.push(input.subarray(i,i+128*1024));
      pump();
    }
  });
  port.postMessage({kind:"hello"});
})();
