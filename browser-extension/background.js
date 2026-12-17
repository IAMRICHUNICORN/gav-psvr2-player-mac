// An explicit click is the only way to start a handoff. No broad host access,
// cookie access, network interception, DRM workarounds, or remote logging.
const HOST = "local.unicorn.vrplayer.browserlab061";
const busy = new Set();

chrome.runtime.onInstalled.addListener(() => {
  chrome.contextMenus.create({id: "vr-video", title: "Play video in UNICORN VR", contexts: ["video", "link"]});
  chrome.contextMenus.create({id: "vr-mse", title: "UNICORN VR: arm MSE (reload page)", contexts: ["page","video"]});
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
  if (info.menuItemId === "vr-mse") {
    try {
      const url = new URL(tab.url);
      const origin = url.origin+"/*";
      // Request during the context menu gesture, before asynchronous inspection.
      if (!(await chrome.permissions.request({origins:[origin]}))) throw Error("Site permission declined.");
      await armMSE(tab, true);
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
      await armMSE(tab);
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
async function disarmMSE(reason = "Stopped") {
  const previous = currentMSE || (await chrome.storage.session.get("mseArmed061")).mseArmed061;
  currentMSE = null;
  if (previous?.native) {
    try { previous.native.postMessage({kind:"stop"}); } catch (_) {}
    previous.native.disconnect();
  }
  try { previous?.relay?.postMessage({kind:"stop"}); } catch (_) {}
  await chrome.storage.session.remove("mseArmed061");
  await chrome.scripting.unregisterContentScripts({ids:MSE_IDS}).catch(()=>{});
  if (previous?.origin) await chrome.permissions.remove({origins:[previous.origin]}).catch(()=>{});
  console.info("UNICORN VR MSE: " + reason);
}
async function armMSE(tab, granted = false) {
  const existing = (await chrome.storage.session.get("mseArmed061")).mseArmed061;
  if (existing?.tabId === tab.id) { await disarmMSE(); await badge(""); return; }
  if (existing) { await disarmMSE(); }
  const page = new URL(tab.url);
  if (!["http:","https:"].includes(page.protocol)) throw Error("MSE requires an ordinary web page.");
  const origin = page.origin + "/*";
  if (!granted && !(await chrome.permissions.contains({origins:[origin]}))) {
    throw Error("Right-click page → UNICORN VR: arm MSE (reload page) to grant site access.");
  }
  await chrome.scripting.unregisterContentScripts({ids:MSE_IDS}).catch(()=>{});
  await chrome.scripting.registerContentScripts([
    {id:MSE_IDS[0], matches:[origin], js:["mse-main.js"], runAt:"document_start", world:"MAIN", persistAcrossSessions:false},
    {id:MSE_IDS[1], matches:[origin], js:["mse-relay.js"], runAt:"document_start", world:"ISOLATED", persistAcrossSessions:false}
  ]);
  currentMSE = {tabId:tab.id,origin};
  await chrome.storage.session.set({mseArmed061:{tabId:tab.id,origin}});
  await badge("ARM");
  // Start at the initialization segment; reload is explicit in the action title/docs.
  await chrome.tabs.reload(tab.id);
}
chrome.runtime.onConnect.addListener(port => {
  if (port.name !== "mse061") return;
  let native = null, accepted = false, active = true;
  port.onMessage.addListener(async m => {
    if (!active) return;
    if (m.kind === "hello") {
      const armed = (await chrome.storage.session.get("mseArmed061")).mseArmed061;
      if (!armed || armed.tabId !== port.sender?.tab?.id || port.sender.frameId !== 0 ||
          currentMSE?.native) { port.postMessage({kind:"stop"}); return; }
      native = chrome.runtime.connectNative(HOST);
      currentMSE = {...armed,native,relay:port};
      accepted = true;
      native.onMessage.addListener(reply => {
        if (reply.kind==="ack") port.postMessage({kind:"ack"});
        if (reply.kind==="started") badge("VR","#15803d");
        if (reply.kind==="ended") {
          active=false; disarmMSE("Relay closed"); badge("");
        }
        if (!reply.ok) {
          console.warn("UNICORN VR MSE: " + reply.error);
          badge("ERR","#b91c1c"); active=false; disarmMSE("Relay rejected");
        }
      });
      native.onDisconnect.addListener(() => {
        if (!active || currentMSE?.native !== native) return;
        active=false; badge("ERR","#b91c1c"); disarmMSE("Native relay disconnected");
      });
      native.postMessage({kind:"start"});
      port.postMessage({kind:"armed"});
    } else if (accepted && native) {
      if (m.kind==="stop") { active=false; await disarmMSE(m.reason||"Stopped"); await badge(""); }
      else if (m.kind==="clock" || m.kind==="chunk") native.postMessage(m);
    }
  });
  port.onDisconnect.addListener(() => {
    if (accepted && currentMSE?.relay === port) { active=false; disarmMSE("Tab closed"); badge(""); }
  });
});
chrome.tabs.onRemoved.addListener(async id => {
  const armed = (await chrome.storage.session.get("mseArmed061")).mseArmed061;
  if (armed?.tabId===id) {await disarmMSE(); await badge("");}
});

chrome.tabs.onUpdated.addListener(async (id, changes) => {
  if (!changes.url) return;
  const armed = (await chrome.storage.session.get("mseArmed061")).mseArmed061;
  if (armed?.tabId !== id) return;
  if (new URL(changes.url).origin+"/*" !== armed.origin) {await disarmMSE("Origin changed"); await badge("");}
});
