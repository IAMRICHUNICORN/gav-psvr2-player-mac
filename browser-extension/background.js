// An explicit click is the only way to start a handoff. No broad host access,
// cookie access, network interception, DRM workarounds, or remote logging.
const HOST = "local.unicorn.vrplayer.browserlab";
const busy = new Set();

chrome.runtime.onInstalled.addListener(() => {
  chrome.contextMenus.create({id: "vr-video", title: "Play video in UNICORN VR", contexts: ["video", "link"]});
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
    const direct = directVideo(result.result);
    await startDownload(direct.url);
    // Pause only after the request was accepted by the downloads API.
    await pauseMatching(tab.id, direct.url);
  } catch (error) { await fail(error); }
});
