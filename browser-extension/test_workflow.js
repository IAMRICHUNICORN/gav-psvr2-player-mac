const vm=require('vm'), fs=require('fs'), assert=require('assert/strict');
const event=()=>({listeners:[],addListener(fn){this.listeners.push(fn)},emit(...a){return this.listeners.map(fn=>fn(...a))}});
const port=()=>({onMessage:event(),onDisconnect:event(),messages:[],postMessage(m){this.messages.push(m)},disconnect(){this.onDisconnect.emit()}});
let state={}, permissions=new Set(), registered=[], reloads=0, badge='', natives=[];
const session={async get(k){return {[k]:state[k]}},async set(o){Object.assign(state,o)},async remove(k){delete state[k]}};
const chrome={
 runtime:{onInstalled:event(),onStartup:event(),onConnect:event(),connectNative(){let p=port();natives.push(p);return p}},
 contextMenus:{onClicked:event(),create(){}},action:{onClicked:event(),async setBadgeText(o){badge=o.text},async setBadgeBackgroundColor(){}},
 downloads:{onChanged:event()},storage:{session,local:{}},
 scripting:{async unregisterContentScripts(){registered=[]},async registerContentScripts(a){registered=a}},
 permissions:{async request({origins}){origins.forEach(x=>permissions.add(x));return true},async contains({origins}){return origins.every(x=>permissions.has(x))},async remove({origins}){origins.forEach(x=>permissions.delete(x));return true}},
 tabs:{onRemoved:event(),onUpdated:event(),async reload(){reloads++}}
};
const context=vm.createContext({chrome,console,URL});
vm.runInContext(fs.readFileSync(require('path').join(__dirname,'background.js'),'utf8'),context);
const drain=async()=>{await new Promise(r=>setImmediate(r));await vm.runInContext('lifecycle',context);await new Promise(r=>setImmediate(r))};
const tab={id:1,url:'https://example.test/a'};
async function arm(){await Promise.all(chrome.contextMenus.onClicked.emit({menuItemId:'vr-mse'},tab));await drain()}
async function connect(){let p=port();p.name='mse061';p.sender={tab,frameId:0};chrome.runtime.onConnect.emit(p);p.onMessage.emit({kind:'hello'});await drain();return p}
(async()=>{
 await arm(); assert.equal(reloads,1); let p1=await connect(), n1=natives.at(-1);
 assert.equal(p1.messages.at(-1).kind,'armed');n1.onMessage.emit({ok:true,kind:'started'});await drain();assert.equal(badge,'VR');
 await arm();assert.equal(reloads,2);assert.equal(badge,'ARM');assert(permissions.has('https://example.test/*'));assert.equal(registered.length,2);
 let p2=await connect(),n2=natives.at(-1);assert.notEqual(n1,n2);
 n1.onMessage.emit({ok:true,kind:'ended'});p1.onDisconnect.emit();await drain();assert.equal(registered.length,2);
 p2.onMessage.emit({kind:'stop',reason:'Video ended.'});await drain();assert.equal(registered.length,0);assert.equal(badge,'');assert.equal(permissions.size,0);
 await arm();assert.equal(reloads,3);let p3=await connect();assert.equal(p3.messages.at(-1).kind,'armed');
 await Promise.all(chrome.contextMenus.onClicked.emit({menuItemId:'vr-mse-stop'},tab));await drain();assert.equal(registered.length,0);
 console.log('PASS: start, same-tab restart, stale callbacks, end, next video, explicit stop');
})().catch(e=>{console.error(e);process.exitCode=1});
