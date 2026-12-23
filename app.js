(function () {
"use strict";
const APP_VERSION = "3.0.0";
const RING_C = 2 * Math.PI * 15.5;

const firebaseConfig = {
  apiKey: "AIzaSyDM25HubV6dRkruAae59PJKUl9nVh4wo68",
  authDomain: "chronicle-and-quill.firebaseapp.com",
  projectId: "chronicle-and-quill",
  storageBucket: "chronicle-and-quill.firebasestorage.app",
  messagingSenderId: "542377697968",
  appId: "1:542377697968:web:7d0a828c1a5c9e74fa1175",
  measurementId: "G-S4JYZ79XEV"
};
const ADMIN_EMAILS = ["you@example.com"];

const $ = (id) => document.getElementById(id);
const $$ = (s) => Array.from(document.querySelectorAll(s));
const isNotFound = (e) => e?.code === "not-found" || e?.code === "firestore/not-found" || String(e?.message || "").includes("No document to update");

const state = {
  user: null, authResolved: false, booted: false,
  entries: {}, earnedMilestones: [], starred: [],
  currentView: "write", currentFilter: "all", currentPrompt: "",
  countdownTarget: null, wordGoal: 500,
  dirty: new Set(), saveTimer: null, watchdog: null, writeLock: Promise.resolve(),
  editingKey: null, sessionStart: null, sessionBaseWords: 0, sessionTimer: null,
  deferredPrompt: null, railMonth: new Date(), calMonth: new Date(),
  lastSyncAt: null, online: navigator.onLine, paletteSel: 0, paletteItems: [], confirmCb: null
};

/* ── utils ───────────────────────────────────────────────── */
function enqueue(fn){ const run=()=>fn(); const p=(state.writeLock||Promise.resolve()).then(run,run); state.writeLock=p.catch(()=>{}); return p; }
function esc(s){ return String(s==null?"":s).replace(/[&<>"']/g,c=>({"&":"&amp;","<":"&lt;",">":"&gt;",'"':"&quot;","'":"&#39;"}[c])); }
function todayKey(d=new Date()){ return `${d.getFullYear()}-${String(d.getMonth()+1).padStart(2,"0")}-${String(d.getDate()).padStart(2,"0")}`; }
function keyToDate(k){ const [y,m,d]=k.split("-").map(Number); return new Date(y,m-1,d); }
function isDateKey(k){ return /^\d{4}-\d{2}-\d{2}$/.test(k); }
function countWords(t){ const s=(t||"").trim(); return s?s.split(/\s+/).length:0; }
function debounce(fn,ms){ let t; return (...a)=>{clearTimeout(t);t=setTimeout(()=>fn(...a),ms);}; }
function fmtDur(ms){ const s=Math.max(0,Math.floor(ms/1000)),h=Math.floor(s/3600),m=Math.floor(s%3600/60),x=s%60;
  return h?`${h}:${String(m).padStart(2,"0")}:${String(x).padStart(2,"0")}`:`${m}:${String(x).padStart(2,"0")}`; }
function fmtTime(ts){ if(!ts) return "—"; return new Date(ts).toLocaleString(undefined,{month:"short",day:"numeric",hour:"2-digit",minute:"2-digit"}); }
function relTime(ts){ if(!ts) return "—"; const d=Date.now()-ts, m=Math.floor(d/60000);
  if(m<1) return "just now"; if(m<60) return m+" min ago"; const h=Math.floor(m/60); if(h<24) return h+" hr ago";
  const dd=Math.floor(h/24); return dd<7?dd+" d ago":fmtTime(ts); }

function sanitize(html, asString=false){
  const allowed=new Set(["B","I","U","S","EM","STRONG","P","BR","DIV","SPAN","UL","OL","LI","H1","H2","H3","BLOCKQUOTE","CODE","PRE","HR","A"]);
  const tpl=document.createElement("template"); tpl.innerHTML=String(html||"");
  (function walk(node){
    for(const child of Array.from(node.childNodes)){
      if(child.nodeType===1){
        if(!allowed.has(child.tagName)){ const moved=Array.from(child.childNodes); child.replaceWith(...moved); moved.forEach(walk); continue; }
        for(const a of Array.from(child.attributes)){
          if(child.tagName==="A" && a.name==="href" && /^https?:/i.test(a.value)) continue;
          child.removeAttribute(a.name);
        }
        if(child.tagName==="A"){ child.setAttribute("target","_blank"); child.setAttribute("rel","noopener noreferrer"); }
        walk(child);
      } else if(child.nodeType===8){ child.remove(); }
    }
  })(tpl.content);
  return asString?tpl.innerHTML:tpl.content;
}
function toText(html){ const d=document.createElement("div"); d.innerHTML=sanitize(html,true); return (d.innerText||"").trim(); }

function toast(msg,ms=2400){ const t=$("toast"); if(!t) return; t.textContent=msg; t.classList.add("show");
  clearTimeout(t._t); t._t=setTimeout(()=>t.classList.remove("show"),ms); }
function askConfirm(title,body,okLabel,cb){
  $("confirmTitle").textContent=title; $("confirmBody").textContent=body;
  $("confirmOk").textContent=okLabel||"Confirm"; state.confirmCb=cb;
  $("confirmModal").classList.remove("hidden");
}
function closeConfirm(){ $("confirmModal").classList.add("hidden"); state.confirmCb=null; }

const loader={ set(p,l){ const f=$("loaderBarFill"),s=$("loaderSub"); if(f) f.style.width=Math.min(100,Math.max(0,p))+"%"; if(s&&l) s.textContent=l; },
  hide(){ const el=$("loadingScreen"); if(!el) return; el.classList.add("done"); setTimeout(()=>el.remove(),520); } };

/* ── firebase ────────────────────────────────────────────── */
let auth, db;
function initFirebase(){
  if(!firebase.apps.length) firebase.initializeApp(firebaseConfig);
  auth=firebase.auth(); db=firebase.firestore();
  try{ db.settings({ignoreUndefinedProperties:true}); }catch(e){}
  auth.setPersistence(firebase.auth.Auth.Persistence.LOCAL).catch(()=>{});
}
const userRef = () => db.collection("users").doc(state.user.uid);

async function loadFromCloud(){
  if(!state.user) return;
  return enqueue(async()=>{
    try{
      const snap=await userRef().get();
      if(snap.exists){
        const d=snap.data()||{};
        if(d.countdownTarget) state.countdownTarget=d.countdownTarget;
        if(typeof d.wordGoal==="number") state.wordGoal=d.wordGoal;
        if(Array.isArray(d.starred)) state.starred=d.starred;
        if(d.lastSyncAt) state.lastSyncAt=d.lastSyncAt;
        const cloud=(d.entries&&typeof d.entries==="object")?d.entries:{};
        const merged=Object.assign({},cloud);
        state.dirty.forEach(k=>{ if(state.entries[k]) merged[k]=state.entries[k]; });
        state.entries=merged;
      }
      state.lastSyncAt=Date.now();
      cacheLocal(); setSave("saved");
    }catch(err){
      console.warn("[load]",err); setSave("offline"); loadLocalCache();
    }
  });
}
function pushToCloud(keys=null){
  if(!state.user){ cacheLocal(); return Promise.resolve(); }
  if(!navigator.onLine){ setSave("offline"); cacheLocal(); return Promise.resolve(); }
  return enqueue(async()=>{
    const ref=userRef();
    const meta={countdownTarget:state.countdownTarget,wordGoal:state.wordGoal,starred:state.starred,updatedAt:Date.now()};
    try{
      if(keys&&keys.length){
        const upd=Object.assign({},meta);
        keys.forEach(k=>{ if(state.entries[k]) upd["entries."+k]=state.entries[k]; });
        try{ await ref.update(upd); }
        catch(e){ if(isNotFound(e)){ const nested=Object.assign({},meta,{entries:{}}); keys.forEach(k=>{ if(state.entries[k]) nested.entries[k]=state.entries[k]; }); await ref.set(nested); } else throw e; }
        keys.forEach(k=>state.dirty.delete(k));
      } else {
        await ref.set(Object.assign({},meta,{entries:state.entries}),{merge:true});
        state.dirty.clear();
      }
      state.lastSyncAt=Date.now(); setSave("saved"); cacheLocal();
    }catch(err){
      console.warn("[push]",err); setSave("error"); cacheLocal();
    }
  });
}
function cacheLocal(){
  try{
    localStorage.setItem("cq-entries",JSON.stringify(state.entries));
    localStorage.setItem("cq-meta",JSON.stringify({countdownTarget:state.countdownTarget,wordGoal:state.wordGoal,starred:state.starred,lastSyncAt:state.lastSyncAt}));
  }catch(e){}
}
function loadLocalCache(){
  try{
    const e=localStorage.getItem("cq-entries"); if(e) state.entries=JSON.parse(e)||{};
    const m=localStorage.getItem("cq-meta");
    if(m){ const meta=JSON.parse(m)||{};
      if(meta.countdownTarget) state.countdownTarget=meta.countdownTarget;
      if(meta.wordGoal) state.wordGoal=meta.wordGoal;
      if(Array.isArray(meta.starred)) state.starred=meta.starred;
      if(meta.lastSyncAt) state.lastSyncAt=meta.lastSyncAt; }
  }catch(e){}
}
function setSave(s){
  const pill=$("savePill"), label=$("saveLabel"); if(!pill||!label) return;
  const map={idle:["Saved","idle"],saved:["Saved","saved"],saving:["Saving…","saving"],unsaved:["Unsaved","saving"],offline:["Saved locally · Offline","offline"],error:["Sync paused · Tap to retry","error"]};
  const [text,st]=map[s]||map.idle;
  label.textContent=text; pill.dataset.state=st;
  pill.classList.toggle("dim", s==="saved");
  clearTimeout(pill._t);
  if(s==="saved") pill._t=setTimeout(()=>pill.classList.add("dim"),3000);
  if($("lastSync")) $("lastSync").textContent="Last synced "+relTime(state.lastSyncAt);
}
function queueAutosave(key){
  state.dirty.add(key); setSave("saving");
  clearTimeout(state.saveTimer); state.saveTimer=setTimeout(()=>pushToCloud(Array.from(state.dirty)),1200);
  clearTimeout(state.watchdog);
  state.watchdog=setTimeout(()=>{ if(state.dirty.size){ setSave("offline"); cacheLocal(); } },8000);
}

/* ── entries ─────────────────────────────────────────────── */
function getEntry(key){ return state.entries[key]||null; }
function ensureEntry(key){
  if(!state.entries[key]) state.entries[key]={date:key,title:"",html:"",text:"",words:0,sealed:false,createdAt:Date.now(),updatedAt:Date.now()};
  return state.entries[key];
}
function entryLevel(e){ if(!e) return 0; const w=e.words||0; return w>500?3:w>200?2:1; }
function computeStreak(){
  const keys=Object.keys(state.entries).filter(k=>isDateKey(k)&&state.entries[k]&&(state.entries[k].words||0)>0);
  if(!keys.length) return 0;
  const set=new Set(keys); let streak=0; const c=new Date(); c.setHours(0,0,0,0);
  if(!set.has(todayKey(c))) c.setDate(c.getDate()-1);
  let guard=0;
  while(set.has(todayKey(c))&&guard++<3660){ streak++; c.setDate(c.getDate()-1); }
  return streak;
}
function longestStreak(){
  const keys=Object.keys(state.entries).filter(k=>isDateKey(k)&&(state.entries[k].words||0)>0).sort();
  let best=0,run=0,prev=null;
  keys.forEach(k=>{ const d=keyToDate(k).getTime();
    if(prev!=null&&d-prev===864e5) run++; else run=1;
    prev=d; if(run>best) best=run; });
  return best;
}

/* ── views ───────────────────────────────────────────────── */
const VIEW_META={write:["TODAY","Today's page"],journal:["ARCHIVE","Archive"],calendar:["CALENDAR","Calendar"],
  stats:["INSIGHTS","Insights"],prompts:["PROMPTS","Prompts"],seal:["SEAL","Seal ceremony"],settings:["SETTINGS","Settings"],admin:["ADMIN","Admin"]};
function showView(name){
  state.currentView=name;
  $$(".view").forEach(v=>v.classList.toggle("active",v.id==="view-"+name));
  $$(".rail-item[data-view]").forEach(b=>b.classList.toggle("active",b.dataset.view===name));
  $$(".nav-item[data-view]").forEach(b=>b.classList.toggle("active",b.dataset.view===name));
  $$(".tab[data-view]").forEach(b=>b.classList.toggle("active",b.dataset.view===name));
  const m=VIEW_META[name]||["",""]; if($("topEyebrow")) $("topEyebrow").textContent=m[0];
  if($("topTitle")) $("topTitle").textContent=m[1];
  closeDrawer();
  if(name==="journal") renderJournal();
  if(name==="calendar") renderCalendar();
  if(name==="stats") renderStats();
  if(name==="admin") renderAdmin();
  if(name==="write"){ refreshHeader(); updateCounts(); }
  const main=$("main"); if(main) main.scrollIntoView({block:"start"});
  window.scrollTo({top:0,behavior:"smooth"});
}
function openDrawer(){ $("drawer")?.classList.add("open"); $("drawerScrim")?.classList.add("show"); }
function closeDrawer(){ $("drawer")?.classList.remove("open"); $("drawerScrim")?.classList.remove("show"); }
function toggleInspector(force){
  const open=force!=null?force:!document.body.classList.contains("inspector-open");
  document.body.classList.toggle("inspector-open",open);
  if(open) renderInspector();
}
function toggleRail(){ $("app")?.classList.toggle("rail-collapsed"); localStorage.setItem("cq-rail",$("app").classList.contains("rail-collapsed")?"1":"0"); }
function toggleFocus(){
  const on=!document.body.classList.contains("focus-mode");
  document.body.classList.toggle("focus-mode",on);
  $("app")?.classList.toggle("rail-collapsed",on);
  toast(on?"Focus mode on — press Esc to exit":"Focus mode off");
}

/* ── Today ───────────────────────────────────────────────── */
function refreshHeader(){
  const key=state.editingKey||todayKey(); const isToday=key===todayKey();
  const d=keyToDate(key);
  if($("writeWeekday")) $("writeWeekday").textContent=d.toLocaleDateString(undefined,{weekday:"long"}).toUpperCase();
  if($("writeDate")) $("writeDate").textContent=d.toLocaleDateString(undefined,{day:"numeric",month:"long",year:"numeric"});
  const b=$("editingBadge");
  if(b){ b.classList.toggle("hidden",isToday); b.textContent=isToday?"":("Viewing "+d.toLocaleDateString(undefined,{month:"short",day:"numeric",year:"numeric"})); }
  const e=getEntry(key);
  if($("entryTitle")) $("entryTitle").value=(e&&e.title)||"";
  if($("starBtn")) $("starBtn").textContent=(state.starred.includes(key)?"★":"☆")+" Favourite";
}
function hydrateEditor(key){
  state.editingKey=key; const e=getEntry(key), ed=$("editor");
  if(!ed) return;
  ed.innerHTML=e?sanitize(e.html,true):"";
  refreshHeader(); updateCounts(); renderInspector();
}
function updateCounts(){
  const ed=$("editor"); if(!ed) return;
  const words=countWords(ed.innerText), chars=ed.innerText.length;
  const read=Math.max(1,Math.ceil(words/200));
  const streak=computeStreak();
  if($("metaLine")) $("metaLine").textContent=`${words} word${words===1?"":"s"} · ${read} min read · ${streak}-day streak`;
  const goal=state.wordGoal;
  const ring=$("ringFill"), lab=$("ringLabel");
  if(ring&&lab){
    if(!goal||goal<=0){ ring.style.strokeDashoffset=String(RING_C); lab.textContent="—"; }
    else{ const pct=Math.min(1,words/goal); ring.style.strokeDashoffset=String(RING_C*(1-pct)); lab.textContent=Math.round(pct*100)+"%"; }
  }
  if($("inspWords")) $("inspWords").textContent=words;
  if($("inspChars")) $("inspChars").textContent=chars;
  if($("inspRead")) $("inspRead").textContent=read+" min";
  if($("inspStreak")) $("inspStreak").textContent=streak+" day"+(streak===1?"":"s");
  updateSession(words);
}
function startSession(force){
  if(!force&&state.sessionStart) return;
  state.sessionStart=Date.now(); state.sessionBaseWords=countWords($("editor")?.innerText);
  clearInterval(state.sessionTimer);
  state.sessionTimer=setInterval(()=>{ if($("inspSession")) $("inspSession").textContent=fmtDur(Date.now()-state.sessionStart); },1000);
}
function updateSession(words){
  if(state.sessionStart==null) return;
  if($("inspSession")) $("inspSession").textContent=fmtDur(Date.now()-state.sessionStart);
}
function saveCurrentEntry(){
  const ed=$("editor"); if(!ed) return;
  const key=state.editingKey||todayKey();
  const html=sanitize(ed.innerHTML,true), text=(ed.innerText||"").trim();
  const title=($("entryTitle")?.value||"").trim();
  if(!text&&!title){ toast("Nothing to save yet."); return; }
  const prev=getEntry(key)||{};
  state.entries[key]={date:key,title:title||text.split("\n")[0].slice(0,70)||"",html,text,words:countWords(text),
    sealed:!!prev.sealed,createdAt:prev.createdAt||Date.now(),updatedAt:Date.now()};
  queueAutosave(key); refreshHeader(); updateCounts(); renderInspector();
  toast("Entry saved.");
}
function renderInspector(){
  const key=state.editingKey||todayKey(), e=getEntry(key);
  if($("inspCreated")) $("inspCreated").textContent=fmtTime(e&&e.createdAt);
  if($("inspModified")) $("inspModified").textContent=e?relTime(e.updatedAt):"—";
  if($("inspWords")) $("inspWords").textContent=e?(e.words||0):0;
  if($("inspChars")) $("inspChars").textContent=e?(e.text||"").length:0;
  if($("inspRead")) $("inspRead").textContent=Math.max(1,Math.ceil(((e&&e.words)||0)/200))+" min";
  if($("inspStreak")) $("inspStreak").textContent=computeStreak()+" days";
  if($("starBtn")) $("starBtn").textContent=(state.starred.includes(key)?"★":"☆")+" Favourite";
  const box=$("onThisDay");
  if(box){
    const d=keyToDate(key); let hit=null;
    for(let y=1;y<=5;y++){ const k=todayKey(new Date(d.getFullYear()-y,d.getMonth(),d.getDate())); if(state.entries[k]){ hit=k; break; } }
    box.classList.toggle("hidden",!hit);
    if(hit){ $("otdText").textContent=`${keyToDate(hit).getFullYear()} — ${(state.entries[hit].title||state.entries[hit].text||"").slice(0,150)}`; $("otdOpen").dataset.key=hit; }
  }
}

/* ── Archive ─────────────────────────────────────────────── */
function renderJournal(){
  const list=$("journalList"); if(!list) return;
  const q=($("journalSearch")?.value||"").trim().toLowerCase();
  const f=state.currentFilter, year=$("yearSelect")?.value||"all";
  const now=new Date();
  const weekStart=new Date(now.getFullYear(),now.getMonth(),now.getDate()-((now.getDay()+6)%7)).getTime();
  const monthStart=new Date(now.getFullYear(),now.getMonth(),1).getTime();
  const keys=Object.keys(state.entries).filter(k=>{
    const e=state.entries[k]; if(!e||!isDateKey(k)) return false;
    if(q&&!((e.text||"").toLowerCase().includes(q)||(e.title||"").toLowerCase().includes(q))) return false;
    if(year!=="all"&&k.slice(0,4)!==year) return false;
    if(f==="sealed"&&!e.sealed) return false;
    if(f==="starred"&&!state.starred.includes(k)) return false;
    if(f==="week"&&keyToDate(k).getTime()<weekStart) return false;
    if(f==="month"&&keyToDate(k).getTime()<monthStart) return false;
    return true;
  }).sort((a,b)=>a<b?1:-1);

  if(!keys.length){
    list.innerHTML=`<div class="empty-state">
      <svg viewBox="0 0 64 64" width="58" height="58" fill="none" stroke="currentColor" stroke-width="1.4" stroke-linecap="round" stroke-linejoin="round">
        <path d="M14 8h26l12 12v36a2 2 0 0 1-2 2H14a2 2 0 0 1-2-2V10a2 2 0 0 1 2-2Z"/><path d="M40 8v12h12"/><path d="M20 34h24M20 42h16"/>
        <path d="M52 46l6-6 3 3-6 6-4 1 1-4Z"/>
      </svg>
      <h3>${q?"No entries match that search":"Nothing here yet"}</h3>
      <p>${q?"Try a different word, or clear the filters to see everything you have written.":"Your first page is waiting. Write a few lines about today and it will appear here."}</p>
      <button class="btn btn-primary" id="emptyWrite">Write today's entry</button>
    </div>`;
    $("emptyWrite")?.addEventListener("click",()=>{ hydrateEditor(todayKey()); showView("write"); $("editor")?.focus(); });
    return;
  }
  let html="", lastMonth="";
  keys.forEach(k=>{
    const e=state.entries[k];
    const d=keyToDate(k);
    const mk=d.toLocaleDateString(undefined,{month:"long",year:"numeric"});
    if(mk!==lastMonth){ lastMonth=mk;
      const count=keys.filter(x=>keyToDate(x).toLocaleDateString(undefined,{month:"long",year:"numeric"})===mk).length;
      html+=`<div class="month-head">${esc(mk)}<span>${count} entr${count===1?"y":"ies"}</span></div>`;
    }
    const title=e.title||(e.text||"").split("\n")[0].slice(0,70)||"Untitled";
    html+=`<article class="jrow" data-key="${esc(k)}">
      <div class="jdate"><span class="jd-num">${String(d.getDate()).padStart(2,"0")}</span><span class="jd-dow">${d.toLocaleDateString(undefined,{weekday:"short"}).toUpperCase()}</span></div>
      <div class="jbody">
        <h3>${esc(title)}</h3>
        <p>${esc((e.text||"").slice(0,190))}</p>
        <div class="jtags">
          ${e.sealed?'<span class="tag sealed">🕯️ Sealed</span>':""}
          ${state.starred.includes(k)?'<span class="tag">★ Favourite</span>':""}
        </div>
      </div>
      <div class="jmeta">
        <span class="jm-w">${e.words||0} words</span>
        ${state.starred.includes(k)?'<span class="jstar">★</span>':""}
        <button class="jdel" data-del="${esc(k)}" title="Delete entry">🗑</button>
      </div>
    </article>`;
  });
  list.innerHTML=html;
}
function openEntry(key){ hydrateEditor(key); showView("write"); $("editor")?.focus(); startSession(); }
function deleteEntry(key){
  const e=getEntry(key); if(!e) return;
  askConfirm("Delete this entry?",`The page for ${keyToDate(key).toLocaleDateString(undefined,{weekday:"long",day:"numeric",month:"long",year:"numeric"})} will be permanently removed from your account. This cannot be undone.`,"Delete entry",async()=>{
    delete state.entries[key]; state.dirty.delete(key);
    state.starred=state.starred.filter(k=>k!==key);
    if(state.editingKey===key) hydrateEditor(todayKey());
    cacheLocal(); renderJournal(); renderStats(); renderRailCal(); renderCalendar();
    if(state.user){
      await enqueue(async()=>{ try{ await userRef().update({["entries."+key]:firebase.firestore.FieldValue.delete()}); }
        catch(err){ if(!isNotFound(err)){ console.warn("[del]",err); toast("Removed locally — cloud delete failed."); } } });
    }
    toast("Entry deleted.");
  });
}

/* ── Calendar ────────────────────────────────────────────── */
function renderCalendar(){
  const grid=$("calGrid"); if(!grid) return;
  const m=state.calMonth, y=m.getFullYear(), mo=m.getMonth();
  if($("calTitle")) $("calTitle").textContent=m.toLocaleDateString(undefined,{month:"long",year:"numeric"});
  const first=new Date(y,mo,1), lead=(first.getDay()+6)%7, days=new Date(y,mo+1,0).getDate();
  let html="";
  for(let i=0;i<lead;i++) html+='<div class="cal-cell blank"></div>';
  for(let d=1;d<=days;d++){
    const k=todayKey(new Date(y,mo,d)), e=getEntry(k), lvl=entryLevel(e);
    html+=`<button class="cal-cell ${e?"has":""} ${k===todayKey()?"today":""}" data-level="${lvl}" data-key="${k}">
      <span class="cc-n">${d}</span><span class="cc-dot"></span></button>`;
  }
  grid.innerHTML=html;
}
function renderRailCal(){
  const grid=$("railCalGrid"); if(!grid) return;
  const m=state.railMonth, y=m.getFullYear(), mo=m.getMonth();
  if($("calLabel")) $("calLabel").textContent=m.toLocaleDateString(undefined,{month:"short",year:"numeric"});
  const first=new Date(y,mo,1), lead=(first.getDay()+6)%7, days=new Date(y,mo+1,0).getDate();
  let html="";
  ["M","T","W","T","F","S","S"].forEach(d=>html+=`<span class="rc-dow">${d}</span>`);
  for(let i=0;i<lead;i++) html+='<span class="rc-day blank"></span>';
  for(let d=1;d<=days;d++){
    const k=todayKey(new Date(y,mo,d)), e=getEntry(k);
    html+=`<span class="rc-day ${e?"has":""} ${k===todayKey()?"today":""}" data-level="${entryLevel(e)}" data-key="${k}" title="${k}">${d}</span>`;
  }
  grid.innerHTML=html;
}
function showCalPreview(key){
  const box=$("calPreview"), e=getEntry(key); if(!box) return;
  const d=keyToDate(key);
  if(!e){ box.classList.remove("hidden");
    box.innerHTML=`<h4>${d.toLocaleDateString(undefined,{weekday:"long",day:"numeric",month:"long"})}</h4>
      <p>No entry for this day.</p><button class="btn btn-primary" id="cpWrite">Write this day</button>`;
    $("cpWrite")?.addEventListener("click",()=>{ hydrateEditor(key); showView("write"); $("editor")?.focus(); });
    return; }
  box.classList.remove("hidden");
  box.innerHTML=`<h4>${esc(e.title||(e.text||"").split("\n")[0].slice(0,70)||"Untitled")}</h4>
    <span class="cp-meta">${d.toLocaleDateString(undefined,{weekday:"long",day:"numeric",month:"long",year:"numeric"})} · ${e.words||0} words${e.sealed?" · 🕯️ sealed":""}</span>
    <p>${esc((e.text||"").slice(0,240))}</p>
    <button class="btn btn-primary" id="cpOpen">Open entry</button>`;
  $("cpOpen")?.addEventListener("click",()=>openEntry(key));
}

/* ── Insights ────────────────────────────────────────────── */
function renderStats(){
  const keys=Object.keys(state.entries).filter(k=>isDateKey(k)&&state.entries[k]);
  const total=keys.reduce((s,k)=>s+(state.entries[k].words||0),0);
  const streak=computeStreak(), best=longestStreak();
  const avg=keys.length?Math.round(total/keys.length):0;
  const sealed=keys.filter(k=>state.entries[k].sealed).length;
  if($("statGrid")) $("statGrid").innerHTML=`
    <div class="stat-card"><div class="num">${streak}</div><div class="lbl">Current streak</div></div>
    <div class="stat-card"><div class="num">${best}</div><div class="lbl">Longest streak</div></div>
    <div class="stat-card"><div class="num">${keys.length}</div><div class="lbl">Total entries</div></div>
    <div class="stat-card"><div class="num">${total.toLocaleString()}</div><div class="lbl">Words written</div></div>`;

  const hm=$("heatmap");
  if(hm){
    const year=new Date().getFullYear(), start=new Date(year,0,1), end=new Date(year,11,31);
    const lead=(start.getDay()+6)%7;
    let cells="";
    for(let i=0;i<lead;i++) cells+='<div class="heat-cell" style="visibility:hidden"></div>';
    for(let d=new Date(start); d<=end; d.setDate(d.getDate()+1)){
      const k=todayKey(d), e=getEntry(k);
      cells+=`<div class="heat-cell" data-level="${entryLevel(e)}" title="${k}${e?" — "+(e.words||0)+" words":""}"></div>`;
    }
    hm.innerHTML=cells;
  }
  const dow=["Sunday","Monday","Tuesday","Wednesday","Thursday","Friday","Saturday"];
  const counts=new Array(7).fill(0);
  keys.forEach(k=>counts[keyToDate(k).getDay()]+=1);
  const bestDow=counts.indexOf(Math.max(...counts));
  const months={};
  keys.forEach(k=>{ const mk=k.slice(0,7); months[mk]=(months[mk]||0)+1; });
  const bestMonth=Object.keys(months).sort((a,b)=>months[b]-months[a])[0];
  if($("habitGrid")) $("habitGrid").innerHTML=`
    <div class="habit-card"><div class="hk">Average entry</div><div class="hv">${avg} words</div></div>
    <div class="habit-card"><div class="hk">Most active day</div><div class="hv">${keys.length?dow[bestDow]:"—"}</div></div>
    <div class="habit-card"><div class="hk">Most active month</div><div class="hv">${bestMonth?new Date(bestMonth+"-02").toLocaleDateString(undefined,{month:"long",year:"numeric"}):"—"}</div></div>
    <div class="habit-card"><div class="hk">Sealed pages</div><div class="hv">${sealed}</div></div>`;

  const defs=[
    {id:"e1",icon:"🌱",label:"First entry",ok:keys.length>=1},
    {id:"e10",icon:"📖",label:"10 entries",ok:keys.length>=10},
    {id:"e50",icon:"📚",label:"50 entries",ok:keys.length>=50},
    {id:"s3",icon:"🔥",label:"3-day streak",ok:best>=3},
    {id:"s7",icon:"⚡",label:"7-day streak",ok:best>=7},
    {id:"s30",icon:"🏔️",label:"30-day streak",ok:best>=30},
    {id:"w1k",icon:"✍️",label:"1,000 words",ok:total>=1000},
    {id:"w50k",icon:"🖋️",label:"50,000 words",ok:total>=50000},
    {id:"seal1",icon:"🕯️",label:"First seal",ok:sealed>=1}
  ];
  const earned=new Set(state.earnedMilestones);
  defs.forEach(d=>{ if(d.ok&&!earned.has(d.id)){ earned.add(d.id); toast("Milestone unlocked: "+d.label); } });
  state.earnedMilestones=Array.from(earned);
  if($("milestoneGrid")) $("milestoneGrid").innerHTML=defs.map(d=>
    `<div class="milestone ${d.ok?"earned":""}"><span class="m-icon">${d.icon}</span><span class="m-label">${esc(d.label)}</span></div>`).join("");
}

/* ── Prompts ─────────────────────────────────────────────── */
const PROMPTS=[
  "What did you notice today that you'd like to remember in a year?",
  "Describe a small kindness you witnessed or gave.",
  "What is one thing you're avoiding, and why?",
  "Write about a place that felt like home.",
  "What would you tell your younger self about today?",
  "Name three things that made you pause.",
  "What did today cost you, and what did it give you?",
  "Describe the light in the room where you are sitting.",
  "Who did you think about today without telling them?",
  "What would make tomorrow easier than today?"
];
const MOODS=[{e:"🌧️",l:"Melancholy"},{e:"☀️",l:"Grateful"},{e:"🔥",l:"Angry"},{e:"🌙",l:"Reflective"},
  {e:"🌊",l:"Overwhelmed"},{e:"🌱",l:"Hopeful"},{e:"🕯️",l:"Quiet"},{e:"⚡",l:"Energised"}];
function newPrompt(){ state.currentPrompt=PROMPTS[Math.floor(Math.random()*PROMPTS.length)]; if($("promptText")) $("promptText").textContent=state.currentPrompt; }
function renderMoods(){ const g=$("moodGrid"); if(g) g.innerHTML=MOODS.map(m=>`<button class="mood-card" data-mood="${esc(m.l)}"><span class="emoji">${m.e}</span>${esc(m.l)}</button>`).join(""); }

/* ── Seal ────────────────────────────────────────────────── */
function sealState(){
  const key=state.editingKey||todayKey(), e=getEntry(key), wax=$("sealWax");
  if(wax){ wax.classList.toggle("is-sealed",!!(e&&e.sealed)); wax.setAttribute("aria-label",e&&e.sealed?"Entry already sealed":"Seal today's entry"); }
}
function runSeal(){
  const key=state.editingKey||todayKey(), e=getEntry(key), wax=$("sealWax"), text=$("sealText"), stage=document.querySelector(".seal-stage");
  if(!e||!e.words){ toast("Write something first."); shake(wax); return; }
  if(e.sealed){ toast("This entry is already sealed."); return; }
  if(wax&&wax._busy) return; if(wax) wax._busy=true;
  stage?.classList.add("sealing"); wax?.classList.add("lifting");
  if(text) text.textContent="Pressing the wax…";
  setTimeout(()=>{ wax?.classList.remove("lifting"); wax?.classList.add("stamped"); stage?.classList.add("struck"); sparks(wax); if(text) text.textContent="Sealing…"; },620);
  setTimeout(async()=>{ e.sealed=true; e.updatedAt=Date.now(); await pushToCloud([key]);
    if(text) text.textContent="Sealed. Your words are kept. 🕯️"; toast("Entry sealed."); renderStats(); sealState(); },1500);
  setTimeout(()=>{ stage?.classList.remove("sealing","struck"); wax?.classList.remove("stamped"); wax?.classList.add("is-sealed");
    if(text) text.textContent="Press the wax to seal today's entry."; if(wax) wax._busy=false; },3400);
}
function sparks(host){
  if(!host||!host.parentElement) return; const stage=host.parentElement;
  for(let i=0;i<14;i++){ const s=document.createElement("span"); s.className="wax-spark";
    const a=(Math.PI*2*i)/14+Math.random()*.5, d=46+Math.random()*54;
    s.style.setProperty("--dx",Math.cos(a)*d+"px"); s.style.setProperty("--dy",Math.sin(a)*d+"px");
    s.style.animationDelay=(Math.random()*90)+"ms"; stage.appendChild(s); setTimeout(()=>s.remove(),1200); }
}
function shake(el){ if(!el) return; el.classList.remove("shake"); void el.offsetWidth; el.classList.add("shake"); setTimeout(()=>el.classList.remove("shake"),600); }

/* ── Theme / paper ───────────────────────────────────────── */
function applyTheme(t){
  const resolved=t==="system"?((window.matchMedia&&window.matchMedia("(prefers-color-scheme: dark)").matches)?"midnight":"parchment"):t;
  document.documentElement.setAttribute("data-theme",resolved);
  localStorage.setItem("cq-theme",t);
  const meta=document.querySelector('meta[name="theme-color"]');
  const META={midnight:"#0E1014",sepia:"#E6DAC6",christmas:"#0B1F16",parchment:"#F3EFE6"};
  if(meta) meta.setAttribute("content",META[resolved]||"#F3EFE6");
  const dark=resolved==="midnight"||resolved==="christmas";
  if($("themeIco")) $("themeIco").textContent=dark?"☀️":"🌙";
  if($("themeLabel")) $("themeLabel").textContent=dark?"Light mode":"Dark mode";
  if($("themeToggle")) $("themeToggle").setAttribute("aria-label",dark?"Switch to light mode":"Switch to dark mode");
  if($("xmasBtn")) $("xmasBtn").classList.toggle("active",resolved==="christmas");
  $$(".theme-card").forEach(c=>c.classList.toggle("active",c.dataset.themePick===resolved));
  // Seasonal extras follow the theme unless the user has overridden them.
  if(localStorage.getItem("cq-snow")===null) applySnow(resolved==="christmas");
  else applySnow(localStorage.getItem("cq-snow")==="1");
  document.documentElement.classList.toggle("is-christmas",resolved==="christmas");
  renderChristmasBanner(resolved==="christmas");
}

/* ── ❄️ Christmas: snow, banner, toggle ───────────────────── */
function applySnow(on){
  document.documentElement.setAttribute("data-snow",on?"on":"off");
  $$("#snowSeg button").forEach(b=>b.classList.toggle("active",(b.dataset.snowPick==="on")===!!on));
  if(on) startSnow(); else stopSnow();
}
function setSnow(on){
  localStorage.setItem("cq-snow",on?"1":"0");
  applySnow(on);
  toast(on?"Let it snow. ❄️":"Snowfall off.");
}
let _snowTimer=null,_snowResize=null;
function snowDensity(){
  const w=window.innerWidth;
  if(w<520) return 26;
  if(w<900) return 44;
  return 70;
}
function startSnow(){
  const layer=$("snowLayer"); if(!layer) return;
  if(window.matchMedia&&window.matchMedia("(prefers-reduced-motion: reduce)").matches){
    layer.innerHTML=""; return;
  }
  if(_snowTimer) return;                       // already running
  buildSnowflakes();
  _snowResize=()=>{ if(document.documentElement.getAttribute("data-snow")==="on") buildSnowflakes(); };
  window.addEventListener("resize",_snowResize);
  _snowTimer=setInterval(()=>{                 // gentle top-up so it never empties
    const layer2=$("snowLayer"); if(!layer2) return;
    if(layer2.childElementCount<snowDensity()/2) buildSnowflakes();
  },9000);
}
function buildSnowflakes(){
  const layer=$("snowLayer"); if(!layer) return;
  const n=snowDensity();
  const frag=document.createDocumentFragment();
  for(let i=0;i<n;i++){
    const f=document.createElement("span");
    f.className="snowflake";
    const size=(Math.random()*3.4+1.6).toFixed(2);
    const dur=(Math.random()*9+8).toFixed(2);
    f.style.width=size+"px";
    f.style.height=size+"px";
    f.style.left=(Math.random()*100).toFixed(2)+"vw";
    f.style.opacity=(Math.random()*.5+.4).toFixed(2);
    f.style.animationDuration=dur+"s";
    f.style.animationDelay=(-Math.random()*Number(dur)).toFixed(2)+"s";
    f.style.setProperty("--drift",((Math.random()*2-1)*90).toFixed(1)+"px");
    frag.appendChild(f);
  }
  layer.innerHTML="";
  layer.appendChild(frag);
}
function stopSnow(){
  const layer=$("snowLayer"); if(layer) layer.innerHTML="";
  if(_snowTimer){ clearInterval(_snowTimer); _snowTimer=null; }
  if(_snowResize){ window.removeEventListener("resize",_snowResize); _snowResize=null; }
}
function renderChristmasBanner(on){
  const main=$("main"); if(!main) return;
  const existing=document.getElementById("xmasBanner");
  if(!on){ if(existing) existing.remove(); return; }
  if(existing || !$("view-write")) return;
  const el=document.createElement("div");
  el.id="xmasBanner"; el.className="xmas-banner";
  el.innerHTML=
    '<span class="xb-emoji" aria-hidden="true">🎄</span>'+
    '<span class="xb-text">Merry Christmas, <strong>'+( ($("userName")&&$("userName").textContent.trim())||"Friend")+'</strong>'+
      '<span class="xb-sub"> — a page written by candlelight counts twice.</span></span>'+
    '<span class="xb-actions">'+
      '<button class="btn btn-sm" id="xmasPromptBtn">Christmas prompt</button>'+
      '<button class="btn btn-sm" id="xmasSnowBtn">Snow: '+(document.documentElement.getAttribute("data-snow")==="on"?"on":"off")+'</button>'+
    '</span>';
  if($("view-write")) $("view-write").insertBefore(el,$("view-write").firstChild);
  $("xmasPromptBtn")?.addEventListener("click",()=>{
    const p=christmasPrompt();
    if($("editor")){ $("editor").innerHTML='<p>'+p+'</p><p><br></p>'; $("editor").focus(); }
    if($("entryTitle")&&!$("entryTitle").value) $("entryTitle").value="Christmas Eve";
    showView("write"); updateCounts(); toast("Christmas prompt added.");
  });
  $("xmasSnowBtn")?.addEventListener("click",()=>{
    const on=document.documentElement.getAttribute("data-snow")!=="on";
    setSnow(on);
    const b=$("xmasSnowBtn"); if(b) b.textContent="Snow: "+(on?"on":"off");
  });
}
function christmasPrompt(){
  const list=[
    "What did this year give me that I did not ask for, and would not now return?",
    "Describe the room you are in as if you were a candle burning in it.",
    "Who did I think about today, and what would I say if they were across the table?",
    "One small kindness I received this year that I never thanked anyone for.",
    "What am I carrying into the new year — and what am I leaving under the tree?",
    "Write the quietest hour of this December, minute by minute.",
    "If this winter had a smell, a sound and a colour, what would they be?"
  ];
  return list[Math.floor(Math.random()*list.length)];
}
function applyPaper(p){ document.documentElement.setAttribute("data-paper",p); localStorage.setItem("cq-paper",p);
  $$("#paperSeg button").forEach(b=>b.classList.toggle("active",b.dataset.paperPick===p)); }
function applyFontSize(pct){ document.documentElement.style.setProperty("--fs",(pct/100).toFixed(2)); localStorage.setItem("cq-fs",pct);
  $$("#sizeSeg button").forEach(b=>b.classList.toggle("active",Number(b.dataset.size)===Number(pct))); }
function loadSettings(){
  const theme=localStorage.getItem("cq-theme")||"system";
  applyTheme(theme);
  applyPaper(localStorage.getItem("cq-paper")||"ruled");
  applyFontSize(Number(localStorage.getItem("cq-fs")||100));
  if($("goalEdit")) $("goalEdit").value=state.wordGoal;
  if($("countdownEdit")&&state.countdownTarget){
    const d=new Date(state.countdownTarget - new Date().getTimezoneOffset()*60000);
    $("countdownEdit").value=d.toISOString().slice(0,16);
  }
  if($("appVersion")) $("appVersion").textContent="Chronicle & Quill v"+APP_VERSION+" · your words stay yours";
  try{ paintIdentity(); }catch(e){}
}

/* ── Export / import ─────────────────────────────────────── */
function download(name,text,type){ const b=new Blob([text],{type}); const u=URL.createObjectURL(b);
  const a=document.createElement("a"); a.href=u; a.download=name; a.click(); setTimeout(()=>URL.revokeObjectURL(u),1000); }
function exportJSON(){ download(`chronicle-quill-${todayKey()}.json`,JSON.stringify(state.entries,null,2),"application/json"); toast("Backup downloaded."); }
function exportMarkdown(){
  const keys=Object.keys(state.entries).filter(isDateKey).sort();
  const md=keys.map(k=>{ const e=state.entries[k];
    return `# ${keyToDate(k).toLocaleDateString(undefined,{weekday:"long",day:"numeric",month:"long",year:"numeric"})}\n\n`+
      (e.title?`*${e.title}*\n\n`:"")+toMarkdown(e.html)+`\n\n---\n`; }).join("\n");
  download(`chronicle-quill-${todayKey()}.md`,"# Chronicle & Quill\n\n"+md,"text/markdown"); toast("Readable archive downloaded.");
}
function toMarkdown(html){
  const d=document.createElement("div"); d.innerHTML=sanitize(html,true);
  d.querySelectorAll("h2").forEach(n=>n.replaceWith("\n## "+n.textContent+"\n"));
  d.querySelectorAll("h3").forEach(n=>n.replaceWith("\n### "+n.textContent+"\n"));
  d.querySelectorAll("blockquote").forEach(n=>n.replaceWith("\n> "+n.textContent+"\n"));
  d.querySelectorAll("li").forEach(n=>n.replaceWith("- "+n.textContent+"\n"));
  d.querySelectorAll("br").forEach(n=>n.replaceWith("\n"));
  d.querySelectorAll("p,div").forEach(n=>n.append("\n"));
  return (d.textContent||"").replace(/\n{3,}/g,"\n\n").trim();
}
function importEntries(file){
  const r=new FileReader();
  r.onload=async()=>{
    try{
      const data=JSON.parse(r.result);
      if(typeof data!=="object"||data===null||Array.isArray(data)) throw new Error("bad");
      let n=0;
      Object.entries(data).forEach(([k,e])=>{
        if(!isDateKey(k)||!e) return;
        const html=sanitize(e.html||"",true), text=toText(html)||(e.text||"");
        state.entries[k]={date:k,title:e.title||text.split("\n")[0].slice(0,70)||"",html,text,words:countWords(text),
          sealed:!!e.sealed,createdAt:e.createdAt||Date.now(),updatedAt:Date.now()};
        state.dirty.add(k); n++;
      });
      cacheLocal(); await pushToCloud(Array.from(state.dirty));
      hydrateEditor(todayKey()); renderStats(); renderJournal(); renderRailCal(); renderCalendar();
      toast(`Imported ${n} entr${n===1?"y":"ies"}.`);
    }catch(e){ toast("Import failed — invalid file."); }
  };
  r.readAsText(file);
}
function copyMarkdown(){
  const key=state.editingKey||todayKey(), e=getEntry(key); if(!e){ toast("Nothing to copy."); return; }
  const md=`# ${keyToDate(key).toLocaleDateString()}\n\n`+(e.title?`*${e.title}*\n\n`:"")+toMarkdown(e.html);
  navigator.clipboard?.writeText(md).then(()=>toast("Entry copied as Markdown."),()=>toast("Copy failed."));
}
function duplicateEntry(){
  const key=state.editingKey||todayKey(), e=getEntry(key); if(!e){ toast("Nothing to duplicate."); return; }
  const ed=$("editor"); if(ed){ ed.innerHTML=sanitize(e.html,true)+"<p><br></p>"; if($("entryTitle")) $("entryTitle").value=(e.title||"")+" (copy)"; }
  toast("Duplicated into the page — save to keep it.");
}

/* ── Countdown ───────────────────────────────────────────── */
function renderCountdown(){
  const pill=$("countdownPill"), label=$("countdownLabel"); if(!pill||!label) return;
  if(!state.countdownTarget){ pill.classList.add("hidden"); return; }
  pill.classList.remove("hidden");
  const diff=state.countdownTarget-Date.now();
  label.textContent=diff<=0?"The moment has arrived.":
    `${Math.floor(diff/864e5)}d ${Math.floor(diff%864e5/36e5)}h ${Math.floor(diff%36e5/6e4)}m`;
}

/* ── Admin ───────────────────────────────────────────────── */
function isAdmin(){ return !!(state.user&&ADMIN_EMAILS.includes((state.user.email||"").toLowerCase())); }
async function renderAdmin(){
  const list=$("adminList"); if(!list) return;
  if(!isAdmin()){ list.innerHTML='<p class="muted">Not authorised.</p>'; return; }
  try{
    const snap=await db.collection("users").get();
    let rows=[]; snap.forEach(doc=>{ const d=doc.data()||{}, en=d.entries||{}, ks=Object.keys(en);
      rows.push({uid:doc.id,email:d.email||doc.id,count:ks.length,words:ks.reduce((s,k)=>s+((en[k]&&en[k].words)||0),0),updatedAt:d.updatedAt||0}); });
    const q=($("adminSearch")?.value||"").toLowerCase(), sort=$("adminSort")?.value||"recent";
    if(q) rows=rows.filter(r=>r.email.toLowerCase().includes(q));
    rows.sort((a,b)=>sort==="oldest"?a.updatedAt-b.updatedAt:sort==="words"?b.words-a.words:sort==="entries"?b.count-a.count:b.updatedAt-a.updatedAt);
    list.innerHTML=rows.length?rows.map(r=>`<div class="admin-row"><span class="uid">${esc(r.email)}</span>
      <span class="stat">${r.count} entries · ${r.words.toLocaleString()} words · ${relTime(r.updatedAt)}</span></div>`).join("")
      :'<p class="muted">No matching accounts.</p>';
  }catch(e){ list.innerHTML='<p class="muted">Could not load accounts.</p>'; }
}

/* ── Command palette ─────────────────────────────────────── */
const COMMANDS=[
  {id:"today",icon:"📖",title:"Go to Today",sub:"Write today's entry",run:()=>{ hydrateEditor(todayKey()); showView("write"); $("editor")?.focus(); }},
  {id:"archive",icon:"🗂️",title:"Open Archive",sub:"Browse every page",run:()=>showView("journal")},
  {id:"cal",icon:"🗓️",title:"Open Calendar",sub:"See your consistency",run:()=>showView("calendar")},
  {id:"insights",icon:"📊",title:"Open Insights",sub:"Streaks and totals",run:()=>showView("stats")},
  {id:"settings",icon:"⚙️",title:"Open Settings",sub:"Themes, paper, backup",run:()=>showView("settings")},
  {id:"theme",icon:"🌙",title:"Toggle theme",sub:"Switch light / dark",run:()=>{ const cur=document.documentElement.getAttribute("data-theme"); applyTheme(cur==="midnight"?"parchment":"midnight"); toast("Theme updated."); }},
  {id:"xmas",icon:"🎄",title:"Christmas theme",sub:"Toggle pine, holly and snowfall",run:()=>{ const cur=document.documentElement.getAttribute("data-theme"); applyTheme(cur==="christmas"?"parchment":"christmas"); toast(cur==="christmas"?"Christmas theme off.":"🎄 Christmas theme on."); }},
  {id:"snow",icon:"❄️",title:"Toggle snowfall",sub:"Let it snow — or stop it",run:()=>setSnow(document.documentElement.getAttribute("data-snow")!=="on")},
  {id:"focus",icon:"🎯",title:"Toggle focus mode",sub:"Hide everything but the page",run:toggleFocus},
  {id:"export",icon:"⬇️",title:"Export journal",sub:"Download a JSON backup",run:exportJSON},
  {id:"md",icon:"📄",title:"Export readable archive",sub:"Download Markdown",run:exportMarkdown},
  {id:"seal",icon:"🕯️",title:"Seal ceremony",sub:"Keep today's page",run:()=>showView("seal")},
  {id:"signout",icon:"↩",title:"Sign out",sub:"End this session",run:()=>openSignOut()}
];
function openPalette(){ $("palette")?.classList.remove("hidden"); const i=$("paletteInput"); if(i){ i.value=""; i.focus(); } renderPalette(""); }
function closePalette(){ $("palette")?.classList.add("hidden"); }
function renderPalette(q){
  const box=$("paletteResults"); if(!box) return;
  q=(q||"").trim(); const lower=q.toLowerCase();
  const cmds=COMMANDS.filter(c=>!lower||c.title.toLowerCase().includes(lower)||c.sub.toLowerCase().includes(lower));
  const entries=Object.keys(state.entries).filter(k=>isDateKey(k)&&state.entries[k])
    .filter(k=>{ const e=state.entries[k]; return !lower||(e.text||"").toLowerCase().includes(lower)||(e.title||"").toLowerCase().includes(lower)||k.includes(lower); })
    .sort((a,b)=>a<b?1:-1).slice(0,8);
  state.paletteItems=[...cmds.map(c=>({type:"cmd",c})),...entries.map(k=>({type:"entry",k}))];
  state.paletteSel=0;
  if(!state.paletteItems.length){ box.innerHTML='<div class="pal-empty">No entries or commands match “'+esc(q)+'”.</div>'; return; }
  let html="";
  if(cmds.length){ html+='<div class="pal-group">Actions</div>'+cmds.map((c,i)=>`<button class="pal-item ${i===0?"sel":""}" data-idx="${i}">
    <span class="pi-ico">${c.icon}</span><span class="pi-main"><span class="pi-title">${esc(c.title)}</span><span class="pi-sub">${esc(c.sub)}</span></span></button>`).join(""); }
  if(entries.length){ html+='<div class="pal-group">Entries</div>'+entries.map((k,j)=>{
    const e=state.entries[k], idx=cmds.length+j;
    const raw=e.title||(e.text||"").split("\n")[0].slice(0,60)||"Untitled";
    const title=lower?raw.replace(new RegExp("("+lower.replace(/[.*+?^${}()|[\]\\]/g,"\\$&")+")","ig"),"<mark>$1</mark>"):esc(raw);
    return `<button class="pal-item ${idx===0?"sel":""}" data-idx="${idx}">
      <span class="pi-ico">🗒️</span><span class="pi-main"><span class="pi-title">${title}</span>
      <span class="pi-sub">${esc(keyToDate(k).toLocaleDateString(undefined,{weekday:"short",day:"numeric",month:"short",year:"numeric"}))} · ${e.words||0} words</span></span></button>`; }).join(""); }
  box.innerHTML=html;
}
function paletteRun(i){
  const it=state.paletteItems[i]; if(!it) return;
  closePalette();
  if(it.type==="cmd") it.c.run(); else openEntry(it.k);
}
function paletteMove(d){
  if(!state.paletteItems.length) return;
  state.paletteSel=(state.paletteSel+d+state.paletteItems.length)%state.paletteItems.length;
  $$("#paletteResults .pal-item").forEach((el,i)=>el.classList.toggle("sel",i===state.paletteSel));
  $$("#paletteResults .pal-item")[state.paletteSel]?.scrollIntoView({block:"nearest"});
}

/* ── profile (nickname + picture) ────────────────────────── */
const PROFILE_KEY = "cq-profile";
function readProfile(){
  try{ return JSON.parse(localStorage.getItem(PROFILE_KEY)||"{}")||{}; }catch(e){ return {}; }
}
function writeProfile(patch){
  const next = Object.assign(readProfile(), patch||{});
  try{ localStorage.setItem(PROFILE_KEY, JSON.stringify(next)); }catch(e){}
  return next;
}
function initialsFor(name,email){
  const src=(name||email||"?").trim();
  const parts=src.split(/\s+/).filter(Boolean);
  if(parts.length>=2) return (parts[0][0]+parts[1][0]).toUpperCase();
  return src.slice(0,2).toUpperCase();
}
function initialsAvatar(name,email){
  const txt=initialsFor(name,email);
  const svg='<svg xmlns="http://www.w3.org/2000/svg" width="256" height="256" viewBox="0 0 256 256">'+
    '<rect width="256" height="256" rx="128" fill="#8C2F39"/>'+
    '<text x="50%" y="50%" dy=".35em" text-anchor="middle" font-family="Georgia,serif" '+
    'font-size="104" fill="#F6EFE2">'+txt.replace(/[<>&]/g,"")+'</text></svg>';
  return "data:image/svg+xml;charset=utf-8,"+encodeURIComponent(svg);
}
// Resolve which picture should be shown: upload > initials > Google photo.
function resolveAvatar(user){
  const p=readProfile();
  if(p.avatarData) return p.avatarData;
  if(p.avatarSource==="initials") return initialsAvatar(p.nickname||user?.displayName,user?.email);
  return (user&&user.photoURL)||initialsAvatar(p.nickname||user?.displayName,user?.email);
}
function displayNameFor(user){
  const p=readProfile();
  return (p.nickname&&p.nickname.trim())||(user&&user.displayName)||"Friend";
}
function paintIdentity(){
  const user=state.user;
  const name=displayNameFor(user), email=(user&&user.email)||"";
  const photo=resolveAvatar(user);
  ["userName","userNameM","userNameS"].forEach(id=>{ if($(id)) $(id).textContent=name; });
  ["userEmail","userEmailM","userEmailS"].forEach(id=>{ if($(id)) $(id).textContent=email; });
  ["userAvatar","userAvatarM","userAvatarS","profileAvatar"].forEach(id=>{
    const el=$(id); if(!el) return;
    if(photo){ el.src=photo; el.style.display=""; } else { el.style.display="none"; }
  });
  if($("profileName")) $("profileName").textContent=name;
  if($("profileEmail")) $("profileEmail").textContent=email;
  if($("profileEmailRow")) $("profileEmailRow").textContent=email||"—";
  if($("profileUidRow")) $("profileUidRow").textContent=(user&&user.uid)||"—";
  if($("nicknameInput")&&document.activeElement!==$("nicknameInput")) $("nicknameInput").value=readProfile().nickname||"";
  const src=readProfile().avatarSource||(user&&user.photoURL?"google":"initials");
  $$("#avatarSourceSeg button").forEach(b=>b.classList.toggle("active",b.dataset.avatarSrc===src));
  if($("profileSince")&&user&&user.metadata&&user.metadata.creationTime){
    const d=new Date(user.metadata.creationTime);
    $("profileSince").textContent="Writing since "+d.toLocaleDateString(undefined,{month:"long",year:"numeric"});
  }
}
// Downscale any chosen image to a 256x256 square data URL.
function fileToAvatar(file){
  return new Promise((resolve,reject)=>{
    if(!file||!/^image\//.test(file.type)) return reject(new Error("not an image"));
    const reader=new FileReader();
    reader.onerror=()=>reject(new Error("read failed"));
    reader.onload=()=>{
      const img=new Image();
      img.onerror=()=>reject(new Error("decode failed"));
      img.onload=()=>{
        const S=256, c=document.createElement("canvas"); c.width=S; c.height=S;
        const ctx=c.getContext("2d");
        const side=Math.min(img.width,img.height);
        ctx.drawImage(img,(img.width-side)/2,(img.height-side)/2,side,side,0,0,S,S);
        try{ resolve(c.toDataURL("image/jpeg",0.85)); }catch(e){ reject(e); }
      };
      img.src=reader.result;
    };
    reader.readAsDataURL(file);
  });
}
/* ── sign out (real, with confirmation) ───────────────────── */
let signingOut=false;
function openSignOut(){ $("signOutModal")?.classList.remove("hidden"); }
function closeSignOut(){ $("signOutModal")?.classList.add("hidden"); }
async function doSignOut(){
  if(signingOut) return;
  signingOut=true;
  const btn=$("signOutConfirm"); if(btn){ btn.disabled=true; btn.textContent="Signing out…"; }
  try{
    try{ await forceFlush(); }catch(e){}
    try{ if($("editor")&&state.dirty&&state.dirty.size===0){} }catch(e){}
    await auth.signOut();
    // Clear per-session UI so the gate is clean for the next person.
    try{ state.user=null; state.entries={}; state.dirty=new Set(); }catch(e){}
    try{ localStorage.removeItem("cq-cache"); }catch(e){}
    try{ if($("editor")) $("editor").innerHTML=""; if($("entryTitle")) $("entryTitle").value=""; }catch(e){}
    closeSignOut();
    toast("Signed out. See you soon.");
  }catch(err){
    toast("Could not sign out — check your connection.");
  }finally{
    signingOut=false;
    if(btn){ btn.disabled=false; btn.textContent="Sign out"; }
  }
}
function wireProfile(){
  $("profileChip")?.addEventListener("click",()=>{ closeDrawer&&closeDrawer(); showView("profile"); });
  $("avatarChangeBtn")?.addEventListener("click",()=>$("avatarFile")?.click());
  $("uploadAvatarBtn")?.addEventListener("click",()=>$("avatarFile")?.click());
  $("avatarFile")?.addEventListener("change",async e=>{
    const f=e.target.files&&e.target.files[0]; if(!f) return;
    try{
      const data=await fileToAvatar(f);
      writeProfile({avatarData:data,avatarSource:"custom"});
      paintIdentity(); toast("Picture updated.");
    }catch(err){ toast("That image could not be used."); }
    e.target.value="";
  });
  $$("#avatarSourceSeg button").forEach(b=>b.addEventListener("click",()=>{
    const src=b.dataset.avatarSrc;
    writeProfile({avatarSource:src, avatarData: src==="custom"?readProfile().avatarData:null});
    if(src==="custom"&&!readProfile().avatarData){ toast("Upload a picture first."); }
    paintIdentity();
  }));
  $("saveProfileBtn")?.addEventListener("click",async()=>{
    const nick=($("nicknameInput")?.value||"").trim().slice(0,40);
    writeProfile({nickname:nick});
    try{ if(state.user&&nick&&state.user.displayName!==nick) await state.user.updateProfile({displayName:nick}); }catch(e){}
    paintIdentity(); toast(nick?("Hello, "+nick+"."):"Nickname cleared.");
  });
  $("resetProfileBtn")?.addEventListener("click",()=>{
    writeProfile({nickname:"",avatarData:null,avatarSource:"google"});
    paintIdentity(); toast("Reset to your Google profile.");
  });
  $("signOutBtn")?.addEventListener("click",openSignOut);
  $("signOutBtnM")?.addEventListener("click",openSignOut);
  $("signOutBtnProfile")?.addEventListener("click",openSignOut);
  $("signOutCancel")?.addEventListener("click",closeSignOut);
  $("signOutScrim")?.addEventListener("click",closeSignOut);
  $("signOutConfirm")?.addEventListener("click",doSignOut);
  document.addEventListener("keydown",e=>{ if(e.key==="Escape") closeSignOut(); });
}

/* ── auth / boot ─────────────────────────────────────────── */
function showAuth(){ $("authScreen")?.classList.remove("hidden"); $("app")?.classList.add("hidden"); loader.hide(); }
function forceFlush(){ return state.dirty.size?pushToCloud(Array.from(state.dirty)):Promise.resolve(); }
async function showApp(user){
  state.user=user; state.booted=true;
  $("authScreen")?.classList.add("hidden"); $("app")?.classList.remove("hidden");
  paintIdentity();
  $$(".admin-only").forEach(el=>el.classList.toggle("hidden",!isAdmin()));
  loader.set(100,"Welcome back."); loader.hide();
  await loadFromCloud();
  hydrateEditor(todayKey()); loadSettings(); renderCountdown(); newPrompt(); renderMoods();
  renderStats(); renderRailCal(); renderCalendar();
  showView("write"); startSession(true); setSave("saved");
}
function wire(){
  $("menuBtn")?.addEventListener("click",openDrawer);
  $("drawerScrim")?.addEventListener("click",closeDrawer);
  $$("[data-view]").forEach(b=>b.addEventListener("click",()=>showView(b.dataset.view)));
  $("railToggle")?.addEventListener("click",toggleRail);
  $("focusBtn")?.addEventListener("click",toggleFocus);
  $("inspectorBtn")?.addEventListener("click",()=>toggleInspector());
  $("inspClose")?.addEventListener("click",()=>toggleInspector(false));
  $("inspScrim")?.addEventListener("click",()=>toggleInspector(false));
  $("searchBtn")?.addEventListener("click",openPalette);
  $("paletteScrim")?.addEventListener("click",closePalette);
  $("paletteInput")?.addEventListener("input",e=>renderPalette(e.target.value));
  $("paletteResults")?.addEventListener("click",e=>{ const b=e.target.closest(".pal-item"); if(b) paletteRun(Number(b.dataset.idx)); });
  $("confirmCancel")?.addEventListener("click",closeConfirm);
  $("confirmScrim")?.addEventListener("click",closeConfirm);
  $("confirmOk")?.addEventListener("click",()=>{ const cb=state.confirmCb; closeConfirm(); cb&&cb(); });
  $("savePill")?.addEventListener("click",()=>{ if($("savePill").dataset.state==="error"){ toast("Retrying sync…"); pushToCloud(Array.from(state.dirty)); } });

  $("googleSignInBtn")?.addEventListener("click",()=>auth.signInWithPopup(new firebase.auth.GoogleAuthProvider()).catch(()=>toast("Sign-in cancelled.")));
  wireProfile();
  $("syncNowBtn")?.addEventListener("click",async()=>{ setSave("saving"); await pushToCloud(); toast("Synced."); });

  const ed=$("editor");
  ed?.addEventListener("input",()=>{ updateCounts(); setSave("unsaved"); });
  ed?.addEventListener("focus",()=>startSession());
  ed?.addEventListener("keyup",()=>{ $$(".fmt-bar button").forEach(b=>{ try{ b.classList.toggle("on",document.queryCommandState(b.dataset.cmd)); }catch(e){} }); });
  ed?.addEventListener("paste",e=>{
    e.preventDefault();
    const cd=e.clipboardData||window.clipboardData;
    const raw=cd.getData("text/html"), plain=cd.getData("text/plain");
    const html=raw?sanitize(raw,true):esc(plain).replace(/\n/g,"<br>");
    document.execCommand("insertHTML",false,html); updateCounts(); setSave("unsaved");
  });
  $("entryTitle")?.addEventListener("input",()=>setSave("unsaved"));
  $("saveEntryBtn")?.addEventListener("click",saveCurrentEntry);
  $("newEntryBtn")?.addEventListener("click",()=>{ hydrateEditor(todayKey()); showView("write"); $("editor")?.focus(); startSession(true); });
  $$(".fmt-bar button").forEach(b=>b.addEventListener("click",()=>{ document.execCommand(b.dataset.cmd,false,b.dataset.arg||null); updateCounts(); setSave("unsaved"); $("editor")?.focus(); }));

  $("journalSearch")?.addEventListener("input",debounce(renderJournal,180));
  $("journalList")?.addEventListener("click",e=>{
    const del=e.target.closest("[data-del]"); if(del){ e.stopPropagation(); deleteEntry(del.dataset.del); return; }
    const row=e.target.closest(".jrow"); if(row) openEntry(row.dataset.key);
  });
  $$(".filter-bar .chip").forEach(c=>c.addEventListener("click",()=>{ $$(".filter-bar .chip").forEach(x=>x.classList.remove("active")); c.classList.add("active"); state.currentFilter=c.dataset.filter; renderJournal(); }));
  $("yearSelect")?.addEventListener("change",renderJournal);

  $("calPrev")?.addEventListener("click",()=>{ state.railMonth=new Date(state.railMonth.getFullYear(),state.railMonth.getMonth()-1,1); renderRailCal(); });
  $("calNext")?.addEventListener("click",()=>{ state.railMonth=new Date(state.railMonth.getFullYear(),state.railMonth.getMonth()+1,1); renderRailCal(); });
  $("calPrevBig")?.addEventListener("click",()=>{ state.calMonth=new Date(state.calMonth.getFullYear(),state.calMonth.getMonth()-1,1); renderCalendar(); });
  $("calNextBig")?.addEventListener("click",()=>{ state.calMonth=new Date(state.calMonth.getFullYear(),state.calMonth.getMonth()+1,1); renderCalendar(); });
  $("calToday")?.addEventListener("click",()=>{ state.calMonth=new Date(); renderCalendar(); });
  $("calGrid")?.addEventListener("click",e=>{ const c=e.target.closest(".cal-cell[data-key]"); if(c) showCalPreview(c.dataset.key); });
  $("railCalGrid")?.addEventListener("click",e=>{ const c=e.target.closest(".rc-day[data-key]"); if(c) openEntry(c.dataset.key); });

  $("newPromptBtn")?.addEventListener("click",newPrompt);
  $("usePromptBtn")?.addEventListener("click",()=>{ const ed2=$("editor"); if(!ed2) return;
    hydrateEditor(todayKey()); ed2.innerHTML=`<p><em>${esc(state.currentPrompt||"")}</em></p><p><br></p>`;
    showView("write"); ed2.focus(); startSession(true); setSave("unsaved"); });
  $("moodGrid")?.addEventListener("click",e=>{ const c=e.target.closest(".mood-card"); if(!c) return;
    hydrateEditor(todayKey()); const ed3=$("editor");
    if(ed3){ ed3.innerHTML=`<p><em>Today I feel ${esc(c.dataset.mood.toLowerCase())}…</em></p><p><br></p>`; }
    showView("write"); ed3?.focus(); startSession(true); setSave("unsaved"); });

  $("sealBtn")?.addEventListener("click",runSeal);
  $("sealWax")?.addEventListener("click",runSeal);
  $("sealWax")?.addEventListener("keydown",e=>{ if(e.key==="Enter"||e.key===" "){ e.preventDefault(); runSeal(); } });

  $("goalEdit")?.addEventListener("change",async e=>{ state.wordGoal=Math.max(0,Number(e.target.value)||0); cacheLocal(); updateCounts(); await pushToCloud(); });
  $("countdownEdit")?.addEventListener("change",e=>{ state.countdownTarget=e.target.value?new Date(e.target.value).getTime():null; cacheLocal(); renderCountdown(); pushToCloud(); });
  $$("[data-theme-pick]").forEach(b=>b.addEventListener("click",()=>{ applyTheme(b.dataset.themePick); toast("Theme updated."); }));
  $$("[data-paper-pick]").forEach(b=>b.addEventListener("click",()=>applyPaper(b.dataset.paperPick)));
  $$("#sizeSeg button").forEach(b=>b.addEventListener("click",()=>applyFontSize(Number(b.dataset.size))));
  $("themeToggle")?.addEventListener("click",()=>{ const cur=document.documentElement.getAttribute("data-theme"); applyTheme(cur==="midnight"?"parchment":"midnight"); });
  $("xmasBtn")?.addEventListener("click",()=>{
    const cur=document.documentElement.getAttribute("data-theme");
    applyTheme(cur==="christmas"?"parchment":"christmas");
    toast(cur==="christmas"?"Back to everyday paper.":"🎄 Christmas theme on.");
  });
  $$("[data-snow-pick]").forEach(b=>b.addEventListener("click",()=>setSnow(b.dataset.snowPick==="on")));
  $("authThemeToggle")?.addEventListener("click",()=>{ const cur=document.documentElement.getAttribute("data-theme"); applyTheme(cur==="midnight"?"parchment":"midnight"); });

  $("exportBtn")?.addEventListener("click",exportJSON);
  $("exportMdBtn")?.addEventListener("click",exportMarkdown);
  $("printBtn")?.addEventListener("click",()=>window.print());
  $("importBtn")?.addEventListener("click",()=>$("importFile")?.click());
  $("importFile")?.addEventListener("change",e=>{ const f=e.target.files?.[0]; if(f) importEntries(f); e.target.value=""; });
  $("clearLocalBtn")?.addEventListener("click",()=>askConfirm("Clear local cache?","Cached copies of your entries on this device will be removed. Anything already synced stays safe in your account.","Clear cache",()=>{
    localStorage.removeItem("cq-entries"); localStorage.removeItem("cq-meta"); toast("Local cache cleared."); }));

  $("starBtn")?.addEventListener("click",()=>{ const k=state.editingKey||todayKey();
    state.starred=state.starred.includes(k)?state.starred.filter(x=>x!==k):state.starred.concat(k);
    cacheLocal(); renderInspector(); toast(state.starred.includes(k)?"Added to favourites.":"Removed from favourites."); });
  $("copyMdBtn")?.addEventListener("click",copyMarkdown);
  $("dupBtn")?.addEventListener("click",duplicateEntry);
  $("delEntryBtn")?.addEventListener("click",()=>deleteEntry(state.editingKey||todayKey()));
  $("otdOpen")?.addEventListener("click",e=>openEntry(e.currentTarget.dataset.key));
  $("adminSearch")?.addEventListener("input",debounce(renderAdmin,200));
  $("adminSort")?.addEventListener("change",renderAdmin);

  document.addEventListener("keydown",e=>{
    const mod=e.metaKey||e.ctrlKey;
    if(mod&&e.key.toLowerCase()==="k"){ e.preventDefault(); openPalette(); return; }
    if(mod&&e.key.toLowerCase()==="s"){ e.preventDefault(); saveCurrentEntry(); return; }
    if(e.key==="Escape"){
      if(!$("palette").classList.contains("hidden")) return closePalette();
      if(!$("confirmModal").classList.contains("hidden")) return closeConfirm();
      if(document.body.classList.contains("inspector-open")) return toggleInspector(false);
      if($("drawer").classList.contains("open")) return closeDrawer();
      if(document.body.classList.contains("focus-mode")) return toggleFocus();
    }
    if(!$("palette").classList.contains("hidden")){
      if(e.key==="ArrowDown"){ e.preventDefault(); paletteMove(1); }
      if(e.key==="ArrowUp"){ e.preventDefault(); paletteMove(-1); }
      if(e.key==="Enter"){ e.preventDefault(); paletteRun(state.paletteSel); }
    }
  });
  window.addEventListener("online",()=>{ toast("Back online — syncing."); pushToCloud(Array.from(state.dirty)); });
  window.addEventListener("offline",()=>{ setSave("offline"); toast("Offline — drafts stay on this device."); });
  document.addEventListener("visibilitychange",()=>{ if(document.visibilityState==="hidden"&&state.dirty.size) pushToCloud(Array.from(state.dirty)); });
  window.addEventListener("beforeunload",()=>{ if(state.dirty.size) cacheLocal(); });
  window.addEventListener("beforeinstallprompt",e=>{ e.preventDefault(); state.deferredPrompt=e; $("installBtn")?.classList.remove("hidden"); $("installBtnM")?.classList.remove("hidden"); });
  const doInstall=async()=>{ if(!state.deferredPrompt) return; state.deferredPrompt.prompt(); await state.deferredPrompt.userChoice;
    state.deferredPrompt=null; $("installBtn")?.classList.add("hidden"); $("installBtnM")?.classList.add("hidden"); };
  $("installBtn")?.addEventListener("click",doInstall);
  $("installBtnM")?.addEventListener("click",doInstall);
  if(window.matchMedia("(display-mode: standalone)").matches){ $("installBtn")?.classList.add("hidden"); $("installBtnM")?.classList.add("hidden"); }

  const vv=window.visualViewport;
  if(vv) vv.addEventListener("resize",()=>{ document.body.classList.toggle("kb-open",window.innerHeight-vv.height>140); });

  if(localStorage.getItem("cq-rail")==="1") $("app")?.classList.add("rail-collapsed");
}
function registerSW(){ if("serviceWorker" in navigator) window.addEventListener("load",()=>navigator.serviceWorker.register("sw.js").catch(()=>{})); }
function armLoaderFailsafe(){
  setTimeout(()=>$("loaderEscape")?.classList.remove("hidden"),4000);
  setTimeout(()=>{ if(!state.booted&&!state.authResolved){ loader.hide(); showAuth(); } },9000);
  $("loaderEscape")?.addEventListener("click",()=>{ loader.hide(); if(state.user) $("app")?.classList.remove("hidden"); else showAuth(); });
}
function fillYears(){
  const sel=$("yearSelect"); if(!sel) return;
  const years=Array.from(new Set(Object.keys(state.entries).filter(isDateKey).map(k=>k.slice(0,4)))).sort((a,b)=>b-a);
  sel.innerHTML='<option value="all">All years</option>'+years.map(y=>`<option value="${y}">${y}</option>`).join("");
}
function boot(){
  armLoaderFailsafe(); loader.set(20,"Waking the quill…");
  // Apply the saved theme + snow immediately, even before sign-in, so the
  // gate and loading screens are already dressed for the season.
  try{ loadSettings(); }catch(e){}
  try{ initFirebase(); }catch(err){ loader.hide(); showAuth(); return; }
  wire(); registerSW(); sealState();
  auth.onAuthStateChanged(async user=>{
    state.authResolved=true;
    loader.set(80,user?"Opening your chronicle…":"Ready when you are.");
    if(user){ await showApp(user); fillYears(); } else { loadLocalCache(); showAuth(); }
  });
}
if(document.readyState==="loading") document.addEventListener("DOMContentLoaded",boot); else boot();
})();
