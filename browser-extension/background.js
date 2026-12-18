// An explicit click is the only way to start a handoff. No broad host access,
// cookie access, network interception, DRM workarounds, or remote logging.
const HOST = "local.unicorn.vrplayer.browserlab061";
const busy = new Set();

chrome.runtime.onInstalled.addListener(async () => {
  await chrome.contextMenus.removeAll();
  chrome.contextMenus.create({id: "vr-video", title: "Play video in UNICORN VR", contexts: ["video", "link"]});
  chrome.contextMenus.create({id: "vr-mse", title: "UNICORN VR: play / restart MSE (reload page)", contexts: ["page","video"]});
  chrome.contextMenus.create({id: "vr-mse-stop", title: "UNICORN VR: stop MSE / return", contexts: ["page","video"]});
});

async function badge(text, color = "#2563eb") {
  await chrome.action.setBadgeBackgroundColor({color});
  await chrome.action.setBadgeText({text});
}
function directVideo(raw) {
  const url = new URL(raw);
  if (!["https:", "http:"].includes(url.protocol) || url.username || url.password)
    throw Error("Only ordinary HTTP(S) video files are supported.");
  const name = decodeURIComponent(url.pathname.split("/").pop() || "");
  if (!/\.(mp4|m4v|mov)$/i.test(name))
    throw Error("Select a direct MP4, M4V or MOV link (not HLS, DASH or a blob).");
  return {url: url.href, name: name.replace(/[^a-zA-Z0-9._ -]/g, "_").slice(-140)};
}
async function startDownload(raw) {
  const {url, name} = directVideo(raw);
  await badge("DL");
  const id = await chrome.downloads.download({
    url, filename: "UNICORN-VR/" + Date.now() + "-" + name,
    conflictAction: "uniquify", saveAs: false
  });
  await chrome.storage.local.set({["pending-" + id]: true});
  await finish(id); // handles a very small file completing before the event
}
async function finish(id) {
  if (busy.has(id)) return;
  busy.add(id);
  const key = "pending-" + id;
  try {
    if (!(await chrome.storage.local.get(key))[key]) return;
    const [item] = await chrome.downloads.search({id});
    if (!item || item.state === "interrupted") {
      await chrome.storage.local.remove(key);
      await badge("ERR", "#b91c1c");
      return;
    }
    if (item.state !== "complete") return;
    if (!item.exists || !/\.(mp4|m4v|mov)$/i.test(item.filename))
      throw Error("Downloaded file is missing or not a supported video file.");
    const reply = await chrome.runtime.sendNativeMessage(HOST, {path: item.filename});
    if (!reply?.ok) throw Error(reply?.error || "Native handoff failed.");
    await chrome.storage.local.remove(key);
    await badge("VR", "#15803d");
  } catch (error) {
    await chrome.storage.local.remove(key);
    await badge("ERR", "#b91c1c");
    console.warn("UNICORN VR: " + error.message);
  } finally { busy.delete(id); }
}
async function fail(error) {
  console.warn("UNICORN VR: " + error.message);
  await badge("ERR", "#b91c1c");
}
chrome.downloads.onChanged.addListener(delta => {
  if (delta.state) finish(delta.id);
});
chrome.runtime.onStartup.addListener(async () => {
  const values = await chrome.storage.local.get(null);
  for (const key of Object.keys(values).filter(k => k.startsWith("pending-"))) {
    finish(Number(key.slice(8)));
  }
});
async function pauseMatching(tabId, url) {
  if (!tabId) return;
  await chrome.scripting.executeScript({
    target: {tabId},
    func: src => {
      for (const video of document.querySelectorAll("video"))
        if (video.currentSrc === src) video.pause();
    },
    args: [url]
  }).catch(() => {});
}
chrome.contextMenus.onClicked.addListener(async (info, tab) => {
  if (info.menuItemId === "vr-mse-stop") {
    await transition(async () => { await disarmMSE("Stopped by user"); await badge(""); }).catch(fail);
    return;
  }
  if (info.menuItemId === "vr-mse") {
    try {
      const url = new URL(tab.url);
      const origin = url.origin+"/*";
      // Request during the context menu gesture, before asynchronous inspection.
      if (!(await chrome.permissions.request({origins:[origin]}))) throw Error("Site permission declined.");
      await transition(() => armMSE(tab));
    } catch (error) { await fail(error); }
    return;
  }
  if (info.menuItemId !== "vr-video") return;
  try {
    const direct = directVideo(info.srcUrl || info.linkUrl || "");
    await startDownload(direct.url);
    await pauseMatching(tab?.id, direct.url);
  } catch (error) { await fail(error); }
});
chrome.action.onClicked.addListener(async tab => {
  try {
    if (!tab.id) throw Error("No active tab.");
    const [result] = await chrome.scripting.executeScript({
      target: {tabId: tab.id},
      func: () => {
        const video = [...document.querySelectorAll("video")]
          .filter(v => v.currentSrc)
          .sort((a,b) => (Number(!b.paused) - Number(!a.paused)) ||
              b.clientWidth*b.clientHeight - a.clientWidth*a.clientHeight)[0];
        return video?.currentSrc || location.href;
      }
    });
    if (typeof result.result === "string" && result.result.startsWith("blob:")) {
      await transition(() => armMSE(tab));
      return;
    }
    const direct = directVideo(result.result);
    await startDownload(direct.url);
    // Pause only after the request was accepted by the downloads API.
    await pauseMatching(tab.id, direct.url);
  } catch (error) { await fail(error); }
});

const MSE_IDS = ["unicorn-mse-main-061", "unicorn-mse-relay-061"];
let currentMSE = null;
let lifecycle = Promise.resolve();
// All state mutations are serialized. Old native/relay callbacks must not
// unregister scripts or revoke permissions for a replacement session.
function transition(work) {
  const result = lifecycle.then(work);
  lifecycle = result.catch(() => {});
  return result;
}
async function disarmMSE(reason = "Stopped", preserveOrigin = null) {
  const previous = currentMSE || (await chrome.storage.session.get("mseArmed061")).mseArmed061;
  currentMSE = null;
  try { previous?.relay?.postMessage({kind:"stop"}); } catch (_) {}
  try { previous?.relay?.disconnect(); } catch (_) {}
  try { previous?.native?.postMessage({kind:"stop"}); } catch (_) {}
  try { previous?.native?.disconnect(); } catch (_) {}
  await chrome.storage.session.remove("mseArmed061");
  await chrome.scripting.unregisterContentScripts({ids:MSE_IDS}).catch(()=>{});
  if (previous?.origin && previous.origin !== preserveOrigin)
    await chrome.permissions.remove({origins:[previous.origin]}).catch(()=>{});
  console.info("UNICORN VR MSE: " + reason);
}
async function armMSE(tab) {
  const page = new URL(tab.url);
  if (!tab.id || !["http:","https:"].includes(page.protocol)) throw Error("MSE requires an ordinary web page.");
  const origin = page.origin + "/*";
  if (!(await chrome.permissions.contains({origins:[origin]}))) {
    throw Error("Right-click page → UNICORN VR: play / restart MSE (reload page) to grant site access.");
  }
  // An explicit start always starts, even on the same tab/origin.
  await disarmMSE("Preparing new session", origin);
  try {
    await chrome.scripting.registerContentScripts([
      {id:MSE_IDS[0], matches:[origin], js:["mse-main.js"], runAt:"document_start", world:"MAIN", persistAcrossSessions:false},
      {id:MSE_IDS[1], matches:[origin], js:["mse-relay.js"], runAt:"document_start", world:"ISOLATED", persistAcrossSessions:false}
    ]);
    const armed = {tabId:tab.id,origin};
    currentMSE = armed;
    await chrome.storage.session.set({mseArmed061:armed});
    await badge("ARM");
    await chrome.tabs.reload(tab.id);
  } catch (error) {
    await disarmMSE("Arm failed");
    await chrome.permissions.remove({origins:[origin]}).catch(()=>{});
    throw error;
  }
}
function endSession(session, reason, error = false) {
  return transition(async () => {
    if (currentMSE !== session) return;
    await disarmMSE(reason);
    await badge(error ? "ERR" : "", error ? "#b91c1c" : "#2563eb");
  }).catch(console.warn);
}
chrome.runtime.onConnect.addListener(port => {
  if (port.name !== "mse061") return;
  let session = null, active = true;
  port.onMessage.addListener(m => {
    if (!active) return;
    if (m.kind === "hello") {
      transition(async () => {
        if (!active || session) return;
        const armed = (await chrome.storage.session.get("mseArmed061")).mseArmed061;
        if (!active) return;
        if (!armed || armed.tabId !== port.sender?.tab?.id || port.sender.frameId !== 0 ||
            currentMSE?.native) {
          active = false;
          try { port.postMessage({kind:"stop"}); } catch (_) {}
          return;
        }
        const native = chrome.runtime.connectNative(HOST);
        session = {...armed,native,relay:port};
        currentMSE = session;
        native.onMessage.addListener(reply => {
          if (!active || currentMSE !== session) return;
          if (!reply.ok) {
            active=false; endSession(session, reply.error || "Relay rejected", true); return;
          }
          if (reply.kind==="ack") {
            try { port.postMessage({kind:"ack"}); } catch (_) {}
          }
          if (reply.kind==="started") transition(async () => {
            if (currentMSE === session && active) await badge("VR","#15803d");
          }).catch(console.warn);
          if (reply.kind==="ended") {
            active=false; endSession(session, "Relay closed");
          }
        });
        native.onDisconnect.addListener(() => {
          const error = chrome.runtime.lastError?.message;
          if (!active || currentMSE !== session) return;
          active=false; endSession(session, error || "Native relay disconnected", true);
        });
        native.postMessage({kind:"start"});
        port.postMessage({kind:"armed"});
      }).catch(error => {
        active=false;
        if (session) endSession(session, error.message, true);
        else console.warn(error);
      });
    } else if (session && currentMSE === session) {
      if (m.kind==="stop") {
        active=false; endSession(session,m.reason||"Stopped");
      } else if (m.kind==="clock" || m.kind==="chunk") {
        try { session.native.postMessage(m); }
        catch(error) { active=false; endSession(session,error.message,true); }
      }
    }
  });
  port.onDisconnect.addListener(() => {
    active=false;
    if (session) endSession(session,"Tab closed");
  });
});
chrome.tabs.onRemoved.addListener(id => {
  transition(async () => {
    const armed = (await chrome.storage.session.get("mseArmed061")).mseArmed061;
    if (armed?.tabId===id) {await disarmMSE("Tab removed"); await badge("");}
  }).catch(console.warn);
});
chrome.tabs.onUpdated.addListener((id, changes) => {
  if (!changes.url) return;
  transition(async () => {
    const armed = (await chrome.storage.session.get("mseArmed061")).mseArmed061;
    if (armed?.tabId !== id) return;
    if (new URL(changes.url).origin+"/*" !== armed.origin) {await disarmMSE("Origin changed"); await badge("");}
  }).catch(console.warn);
});
