const APP_VERSION = "2.2.0";
const RING_CIRCUMFERENCE = 2 * Math.PI * 15.5;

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

const $  = (id) => document.getElementById(id);
const $$ = (sel) => document.querySelectorAll(sel);

const isNotFound = (e) =>
  e?.code === "not-found" ||
  e?.code === "firestore/not-found" ||
  String(e?.message || "").includes("No document to update");

const state = {
  user: null,
  authResolved: false,
  entries: {},
  earnedMilestones: [],
  currentView: "write",
  currentPrompt: "",
  currentFilter: "all",
  countdownTarget: null,
  wordGoal: 500,
  dirtyEntryKeys: new Set(),
  saveTimer: null,
  saveWatchdog: null,
  writeLock: Promise.resolve(),
  editingKey: null,
  booted: false,
  countdownInterval: null,
  sessionStart: null,
  sessionBaseWords: 0,
  sessionTimerInterval: null,
  deferredPrompt: null
};

function enqueueWrite(fn) {
  const run = () => fn();
  const p = (state.writeLock || Promise.resolve()).then(run, run);
  state.writeLock = p.catch(() => {});
  return p;
}

function escapeHTML(str) {
  return String(str == null ? "" : str).replace(/[&<>"']/g, (c) => ({
    "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;"
  }[c]));
}
const escapeAttr = escapeHTML;

function sanitizeHTML(html, returnString = false) {
  const allowed = new Set(["B","I","U","EM","STRONG","P","BR","DIV","SPAN","UL","OL","LI","H1","H2","H3","BLOCKQUOTE","CODE","PRE"]);
  const tpl = document.createElement("template");
  tpl.innerHTML = String(html || "");
  function walk(node) {
    for (const child of [...node.childNodes]) {
      if (child.nodeType === 1) {
        if (!allowed.has(child.tagName)) {
          const moved = [...child.childNodes];
          child.replaceWith(...moved);
          moved.forEach(walk);
          continue;
        }
        for (const attr of [...child.attributes]) child.removeAttribute(attr.name);
        walk(child);
      } else if (child.nodeType === 8) {
        child.remove();
      }
    }
  }
  walk(tpl.content);
  return returnString ? tpl.innerHTML : tpl.content;
}

function toast(msg, ms = 2400) {
  const t = $("toast");
  if (!t) return;
  t.textContent = msg;
  t.classList.add("show");
  clearTimeout(t._timer);
  t._timer = setTimeout(() => t.classList.remove("show"), ms);
}

function localDateFromKey(key) {
  const [y, m, d] = key.split("-").map(Number);
  return new Date(y, m - 1, d);
}
function todayKey(d = new Date()) {
  return `${d.getFullYear()}-${String(d.getMonth()+1).padStart(2,"0")}-${String(d.getDate()).padStart(2,"0")}`;
}
function prettyDate(key) {
  return localDateFromKey(key).toLocaleDateString(undefined, { weekday:"long", year:"numeric", month:"long", day:"numeric" });
}
function countWords(text) {
  const t = (text || "").trim();
  return t ? t.split(/\s+/).length : 0;
}
function debounce(fn, ms) {
  let t;
  return (...a) => { clearTimeout(t); t = setTimeout(() => fn(...a), ms); };
}
function formatDuration(ms) {
  const s = Math.floor(ms / 1000);
  const h = Math.floor(s / 3600);
  const m = Math.floor((s % 3600) / 60);
  const sec = s % 60;
  return h ? `${h}:${String(m).padStart(2,"0")}:${String(sec).padStart(2,"0")}` : `${m}:${String(sec).padStart(2,"0")}`;
}

const loader = {
  set(pct, label) {
    const fill = $("loaderBarFill");
    const sub  = $("loaderSub");
    if (fill) fill.style.width = Math.min(100, Math.max(0, pct)) + "%";
    if (sub && label) sub.textContent = label;
  },
  hide() {
    const el = $("loadingScreen");
    if (!el) return;
    el.classList.add("done");
    setTimeout(() => el.remove(), 600);
  }
};

function armLoaderFailsafe() {
  setTimeout(() => $("loaderEscape")?.classList.remove("hidden"), 4000);
  setTimeout(() => {
    if (!state.booted && !state.user && !state.authResolved) {
      loader.hide();
      $("authScreen")?.classList.remove("hidden");
    }
  }, 9000);
  $("loaderEscape")?.addEventListener("click", () => {
    loader.hide();
    if (state.user) $("app")?.classList.remove("hidden");
    else $("authScreen")?.classList.remove("hidden");
  });
}

let auth, db;
function initFirebase() {
  if (!firebase.apps.length) firebase.initializeApp(firebaseConfig);
  auth = firebase.auth();
  db   = firebase.firestore();
  try { db.settings({ ignoreUndefinedProperties: true }); } catch (e) {}
  auth.setPersistence(firebase.auth.Auth.Persistence.LOCAL).catch(() => {});
}

function userDocRef() { return db.collection("users").doc(state.user.uid); }

async function loadFromCloud() {
  if (!state.user) return;
  return enqueueWrite(async () => {
    try {
      const snap = await userDocRef().get();
      if (snap.exists) {
        const data = snap.data() || {};
        if (data.countdownTarget) state.countdownTarget = data.countdownTarget;
        if (typeof data.wordGoal === "number") state.wordGoal = data.wordGoal;
        const cloudEntries = data.entries && typeof data.entries === "object" ? data.entries : {};
        const merged = { ...cloudEntries };
        state.dirtyEntryKeys.forEach((k) => { if (state.entries[k]) merged[k] = state.entries[k]; });
        state.entries = merged;
      }
      cacheLocal();
    } catch (err) {
      console.warn("[loadFromCloud]", err);
      toast("Offline — showing cached entries.");
      loadLocalCache();
    }
  });
}

function pushToCloud(keys = null) {
  if (!state.user) { cacheLocal(); return Promise.resolve(); }
  return enqueueWrite(async () => {
    const ref = userDocRef();
    const meta = { countdownTarget: state.countdownTarget, wordGoal: state.wordGoal, updatedAt: Date.now() };
    try {
      if (keys && keys.length) {
        const updates = { ...meta };
        keys.forEach((k) => { if (state.entries[k]) updates[`entries.${k}`] = state.entries[k]; });
        try {
          await ref.update(updates);
        } catch (e) {
          if (isNotFound(e)) {
            const nested = { ...meta, entries: {} };
            keys.forEach((k) => { if (state.entries[k]) nested.entries[k] = state.entries[k]; });
            await ref.set(nested);
          } else {
            throw e;
          }
        }
        keys.forEach((k) => state.dirtyEntryKeys.delete(k));
      } else {
        await ref.set({ ...meta, entries: state.entries }, { merge: true });
        state.dirtyEntryKeys.clear();
      }
      setSaveStatus("Saved");
      cacheLocal();
    } catch (err) {
      console.warn("[pushToCloud]", err);
      setSaveStatus("Save failed");
      toast("Couldn't reach the cloud. Saved locally.");
      cacheLocal();
    }
  });
}

async function forceFullJournalFlush() { await pushToCloud(); }

function cacheLocal() {
  try {
    localStorage.setItem("cq-entries", JSON.stringify(state.entries));
    localStorage.setItem("cq-meta", JSON.stringify({ countdownTarget: state.countdownTarget, wordGoal: state.wordGoal }));
  } catch (e) {}
}
function loadLocalCache() {
  try {
    const e = localStorage.getItem("cq-entries");
    if (e) state.entries = JSON.parse(e);
    const m = localStorage.getItem("cq-meta");
    if (m) {
      const meta = JSON.parse(m);
      if (meta.countdownTarget) state.countdownTarget = meta.countdownTarget;
      if (meta.wordGoal) state.wordGoal = meta.wordGoal;
    }
  } catch (e) {}
}

function setSaveStatus(text) { const el = $("saveStatus"); if (el) el.textContent = text; }
function queueAutosave(key) {
  state.dirtyEntryKeys.add(key);
  setSaveStatus("Saving\u2026");
  clearTimeout(state.saveTimer);
  state.saveTimer = setTimeout(() => pushToCloud([...state.dirtyEntryKeys]), 1200);
  // hard failsafe: never leave the user staring at "Saving…"
  clearTimeout(state.saveWatchdog);
  state.saveWatchdog = setTimeout(() => {
    if (state.dirtyEntryKeys.size) { setSaveStatus("Saved locally"); cacheLocal(); }
  }, 8000);
}

function showView(name) {
  state.currentView = name;
  $$(".view").forEach((v) => v.classList.toggle("active", v.id === `view-${name}`));
  $$(".nav-item[data-view]").forEach((b) => b.classList.toggle("active", b.dataset.view === name));
  closeDrawer();
  if (name === "journal") renderJournal();
  if (name === "admin") renderAdmin();
  if (name === "stats") renderStats();
  if (name === "write") { refreshWriteHeader(); updateGoalRing(); }
  window.scrollTo({ top: 0, behavior: "smooth" });
}
function openDrawer() { $("drawer")?.classList.add("open"); $("drawerScrim")?.classList.add("show"); }
function closeDrawer() { $("drawer")?.classList.remove("open"); $("drawerScrim")?.classList.remove("show"); }

function refreshWriteHeader() {
  const key = state.editingKey || todayKey();
  const isToday = key === todayKey();
  if ($("writeHeading")) $("writeHeading").textContent = state.entries[key] ? (isToday ? "Today's Page" : "Past Entry") : "A Fresh Page";
  if ($("writeDate")) $("writeDate").textContent = prettyDate(key);
  const badge = $("editingBadge");
  if (badge) { badge.classList.toggle("hidden", isToday); badge.textContent = isToday ? "" : "editing past entry"; }
}

function hydrateEditorForToday() {
  state.editingKey = todayKey();
  const entry = state.entries[state.editingKey];
  const editor = $("editor");
  if (!editor) return;
  editor.innerHTML = entry ? sanitizeHTML(entry.html, true) : "";
  updateWordCount();
  updateGoalRing();
  refreshWriteHeader();
  state._sealRefresh?.();
}

function updateWordCount() {
  const editor = $("editor");
  if (!editor) return;
  const words = countWords(editor.innerText);
  if ($("wordCount")) $("wordCount").textContent = words + " words";
  if ($("readTime")) $("readTime").textContent = Math.max(1, Math.ceil(words / 200)) + " min read";
  updateGoalRing(words);
  updateSessionWords(words);
}

function updateGoalRing(words) {
  const ring = $("ringFill");
  const label = $("ringLabel");
  if (!ring || !label) return;
  const goal = state.wordGoal;
  if (!goal || goal <= 0) {
    ring.style.strokeDashoffset = String(RING_CIRCUMFERENCE);
    label.textContent = "—";
    return;
  }
  const w = words != null ? words : countWords($("editor")?.innerText);
  const pct = Math.min(1, w / goal);
  ring.style.strokeDashoffset = String(RING_CIRCUMFERENCE * (1 - pct));
  label.textContent = Math.round(pct * 100) + "%";
}

function saveCurrentEntry() {
  const editor = $("editor");
  if (!editor) return;
  const key = state.editingKey || todayKey();
  const html = sanitizeHTML(editor.innerHTML, true);
  const text = editor.innerText.trim();
  if (!text) { toast("Nothing to save yet."); return; }
  const existing = state.entries[key] || {};
  state.entries[key] = { date: key, title: text.split("\n")[0].slice(0, 60) || "Untitled", html, text, words: countWords(text), sealed: existing.sealed || false, updatedAt: Date.now() };
  queueAutosave(key);
  refreshWriteHeader();
  toast("Entry saved.");
}

function startSession({ force = false } = {}) {
  if (!force && state.sessionStart) return;
  state.sessionStart = Date.now();
  state.sessionBaseWords = countWords($("editor")?.innerText);
  clearInterval(state.sessionTimerInterval);
  state.sessionTimerInterval = setInterval(() => {
    const el = $("sessionTimer");
    if (!el || !state.sessionStart) return;
    el.textContent = "⏱ " + formatDuration(Date.now() - state.sessionStart);
  }, 1000);
}
function updateSessionWords(currentWords) {
  const el = $("sessionWords");
  if (!el || state.sessionStart == null) return;
  el.textContent = `✍️ ${Math.max(0, currentWords - state.sessionBaseWords)} this session`;
}

function renderJournal(filter = null) {
  const list = $("journalList");
  if (!list) return;
  const q = ($("journalSearch")?.value || "").trim().toLowerCase();
  const f = filter || state.currentFilter;
  const now = new Date();
  const weekStart = new Date(now.getFullYear(), now.getMonth(), now.getDate() - now.getDay()).getTime();
  const monthStart = new Date(now.getFullYear(), now.getMonth(), 1).getTime();

  const keys = Object.keys(state.entries).filter((k) => {
    const e = state.entries[k];
    if (!e) return false;
    if (q && !((e.text || "").toLowerCase().includes(q) || (e.title || "").toLowerCase().includes(q))) return false;
    if (f === "sealed" && !e.sealed) return false;
    if (f === "unsealed" && e.sealed) return false;
    if (f === "week" && localDateFromKey(k).getTime() < weekStart) return false;
    if (f === "month" && localDateFromKey(k).getTime() < monthStart) return false;
    return true;
  }).sort((a, b) => (a < b ? 1 : -1));

  if (!keys.length) { list.innerHTML = `<p class="muted">No entries${q ? " match your search" : " yet"}.</p>`; return; }
  list.innerHTML = keys.map((k) => {
    const e = state.entries[k];
    return `<article class="journal-card" data-key="${escapeAttr(k)}">
      <button class="del-btn" data-del="${escapeAttr(k)}" title="Delete">🗑</button>
      <h3>${escapeHTML(e.title || "Untitled")}</h3>
      <p>${escapeHTML((e.text || "").slice(0, 160))}</p>
      <div class="meta"><span>${escapeHTML(prettyDate(k))}</span><span>${e.sealed ? '<span class="sealed-badge">🕯️ Sealed</span>' : (e.words || 0) + " words"}</span></div>
    </article>`;
  }).join("");
}

function openJournalEntry(key) {
  const e = state.entries[key];
  if (!e) return;
  state.editingKey = key;
  showView("write");
  const editor = $("editor");
  if (editor) editor.innerHTML = sanitizeHTML(e.html, true);
  updateWordCount();
  refreshWriteHeader();
  startSession();
  toast(`Editing ${prettyDate(key)}`);
}

async function deleteEntry(key) {
  if (!confirm(`Delete the entry for ${prettyDate(key)}? This can't be undone.`)) return;
  delete state.entries[key];
  state.dirtyEntryKeys.delete(key);
  if (state.editingKey === key) hydrateEditorForToday();
  cacheLocal();
  renderJournal();
  if (state.user) {
    await enqueueWrite(async () => {
      try {
        await userDocRef().update({ [`entries.${key}`]: firebase.firestore.FieldValue.delete() });
      } catch (e) {
        if (!isNotFound(e)) {
          console.warn("[delete]", e);
          toast("Deleted locally — cloud delete failed.");
        }
      }
    });
  }
  toast("Entry deleted.");
}

const PROMPTS = [
  "What did you notice today that you'd like to remember in a year?",
  "Describe a small kindness you witnessed or gave.",
  "What is one thing you're avoiding, and why?",
  "Write about a place that felt like home.",
  "What would you tell your younger self about today?",
  "Name three things that made you pause."
];
const MOODS = [
  { emoji: "🌧️", label: "Melancholy" }, { emoji: "☀️", label: "Grateful" },
  { emoji: "🔥", label: "Angry" }, { emoji: "🌙", label: "Reflective" },
  { emoji: "🌊", label: "Overwhelmed" }, { emoji: "🌱", label: "Hopeful" },
  { emoji: "🕯️", label: "Quiet" }, { emoji: "⚡", label: "Energized" }
];

function newPrompt() {
  let next = PROMPTS[Math.floor(Math.random() * PROMPTS.length)];
  state.currentPrompt = next;
  if ($("promptText")) $("promptText").textContent = next;
}
function usePrompt() {
  const editor = $("editor");
  if (!editor) return;
  state.editingKey = todayKey();
  editor.innerHTML = `<p><em>${escapeHTML(state.currentPrompt || "")}</em></p><p><br></p>`;
  showView("write"); refreshWriteHeader(); editor.focus(); startSession();
}
function renderMoods() {
  const grid = $("moodGrid");
  if (!grid) return;
  grid.innerHTML = MOODS.map((m) => `<button class="mood-card" data-mood="${escapeAttr(m.label)}"><span class="emoji">${m.emoji}</span>${escapeHTML(m.label)}</button>`).join("");
}

function armSealCeremony() {
  const wax = $("sealWax");
  if (!wax || wax._armed) return;
  wax._armed = true;
  const key = () => state.editingKey || todayKey();
  const refresh = () => {
    const e = state.entries[key()];
    wax.classList.toggle("is-sealed", !!(e && e.sealed));
    wax.setAttribute("aria-label", e && e.sealed ? "Entry already sealed" : "Seal today's entry");
  };
  refresh();
  state._sealRefresh = refresh;
}

function runSealCeremony() {
  const key = state.editingKey || todayKey();
  const entry = state.entries[key];
  const wax = $("sealWax"), text = $("sealText"), stage = document.querySelector(".seal-stage");

  if (!entry) { toast("Write something first."); shake(wax); return; }
  if (entry.sealed) { toast("This entry is already sealed."); return; }
  if (wax?._busy) return;
  if (wax) wax._busy = true;

  // 1. lift the quill
  stage?.classList.add("sealing");
  wax?.classList.add("lifting");
  if (text) text.textContent = "Pressing the wax\u2026";

  // 2. strike
  setTimeout(() => {
    wax?.classList.remove("lifting");
    wax?.classList.add("stamped");
    stage?.classList.add("struck");
    spawnWaxSparks(wax);
    if (text) text.textContent = "Sealing\u2026";
  }, 620);

  // 3. commit
  setTimeout(async () => {
    entry.sealed = true; entry.updatedAt = Date.now();
    state.entries[key] = entry;
    await pushToCloud([key]);
    if (text) text.textContent = "Sealed. Your words are kept. \ud83d\udd6f\ufe0f";
    toast("Entry sealed.");
    renderStats();
    state._sealRefresh?.();
  }, 1500);

  // 4. settle
  setTimeout(() => {
    stage?.classList.remove("sealing", "struck");
    wax?.classList.remove("stamped");
    wax?.classList.add("is-sealed");
    if (text) text.textContent = "Press the wax to seal today's entry.";
    if (wax) wax._busy = false;
  }, 3400);
}

function spawnWaxSparks(host) {
  if (!host || !host.parentElement) return;
  const stage = host.parentElement;
  for (let i = 0; i < 14; i++) {
    const s = document.createElement("span");
    s.className = "wax-spark";
    const a = (Math.PI * 2 * i) / 14 + Math.random() * 0.5;
    const d = 46 + Math.random() * 54;
    s.style.setProperty("--dx", Math.cos(a) * d + "px");
    s.style.setProperty("--dy", Math.sin(a) * d + "px");
    s.style.animationDelay = (Math.random() * 90) + "ms";
    stage.appendChild(s);
    setTimeout(() => s.remove(), 1200);
  }
}

function shake(el) {
  if (!el) return;
  el.classList.remove("shake");
  void el.offsetWidth;
  el.classList.add("shake");
  setTimeout(() => el.classList.remove("shake"), 600);
}

function computeStreak() {
  const keys = Object.keys(state.entries).filter((k) => /^\d{4}-\d{2}-\d{2}$/.test(k));
  if (!keys.length) return 0;
  let streak = 0;
  const cursor = new Date(); cursor.setHours(0, 0, 0, 0);
  if (!state.entries[todayKey(cursor)]) { cursor.setDate(cursor.getDate() - 1); cursor.setHours(0, 0, 0, 0); }
  let guard = 0;
  while (state.entries[todayKey(cursor)] && guard++ < 3650) {
    streak++;
    cursor.setDate(cursor.getDate() - 1);
    cursor.setHours(0, 0, 0, 0);
  }
  return streak;
}

function renderStats() {
  const keys = Object.keys(state.entries);
  const totalWords = keys.reduce((s, k) => s + (state.entries[k].words || 0), 0);
  const sealed = keys.filter((k) => state.entries[k].sealed).length;
  const streak = computeStreak();
  const avg = keys.length ? Math.round(totalWords / keys.length) : 0;

  if ($("statGrid")) {
    $("statGrid").innerHTML = `
      <div class="stat-card"><div class="num">${keys.length}</div><div class="lbl">Entries</div></div>
      <div class="stat-card"><div class="num">${totalWords.toLocaleString()}</div><div class="lbl">Words written</div></div>
      <div class="stat-card"><div class="num">${streak}</div><div class="lbl">Day streak</div></div>
      <div class="stat-card"><div class="num">${sealed}</div><div class="lbl">Sealed</div></div>
      <div class="stat-card"><div class="num">${avg}</div><div class="lbl">Avg words / entry</div></div>`;
  }
  if ($("streakCount")) $("streakCount").textContent = streak;

  const hm = $("heatmap");
  if (hm) {
    let cells = "";
    for (let i = 29; i >= 0; i--) {
      const d = new Date(); d.setDate(d.getDate() - i);
      const k = todayKey(d), e = state.entries[k];
      const level = e ? ((e.words || 0) > 500 ? 3 : (e.words || 0) > 200 ? 2 : 1) : 0;
      cells += `<div class="heat-cell" data-level="${level}" title="${k}${e ? ` — ${e.words} words` : ""}"></div>`;
    }
    hm.innerHTML = cells;
  }
  renderMilestones(keys.length, totalWords, streak, sealed);
}

function renderMilestones(entryCount, totalWords, streak, sealed) {
  const grid = $("milestoneGrid");
  if (!grid) return;
  const defs = [
    { id: "e1", icon: "🌱", label: "First entry", ok: entryCount >= 1 },
    { id: "e10", icon: "📖", label: "10 entries", ok: entryCount >= 10 },
    { id: "s3", icon: "🔥", label: "3-day streak", ok: streak >= 3 },
    { id: "s7", icon: "⚡", label: "7-day streak", ok: streak >= 7 },
    { id: "w1k", icon: "✍️", label: "1,000 words", ok: totalWords >= 1000 },
    { id: "seal1", icon: "🕯️", label: "First seal", ok: sealed >= 1 }
  ];
  const earned = new Set(state.earnedMilestones);
  defs.forEach((d) => {
    if (d.ok && !earned.has(d.id)) {
      earned.add(d.id);
      toast(`Milestone unlocked: ${d.label}`);
    }
  });
  state.earnedMilestones = [...earned];
  grid.innerHTML = defs.map((d) => `<div class="milestone ${d.ok ? "earned" : ""}"><span class="m-icon">${d.icon}</span><span class="m-label">${escapeHTML(d.label)}</span></div>`).join("");
}

function applyTheme(theme) {
  const resolved = theme === "system"
    ? ((window.matchMedia && window.matchMedia("(prefers-color-scheme: dark)").matches) ? "dark" : "parchment")
    : theme;
  document.documentElement.setAttribute("data-theme", resolved);
  localStorage.setItem("cq-theme", theme);
  const meta = document.querySelector('meta[name="theme-color"]');
  const dark = resolved === "dark" || resolved === "midnight";
  if (meta) meta.setAttribute("content", dark ? "#12141a" : "#f6efe2");
  const btn = $("themeToggle");
  if (btn) { btn.textContent = dark ? "\u2600\ufe0f" : "\u{1f319}"; btn.setAttribute("aria-label", dark ? "Switch to light mode" : "Switch to dark mode"); }
}
function applyFontSize(pct) {
  document.documentElement.style.setProperty("--fs", (pct / 100).toFixed(2));
  localStorage.setItem("cq-fs", pct);
}
function loadSettings() {
  if ($("goalEdit")) $("goalEdit").value = state.wordGoal;
  const theme = localStorage.getItem("cq-theme") || (window.matchMedia && window.matchMedia("(prefers-color-scheme: dark)").matches ? "dark" : "parchment");
  applyTheme(theme);
  if ($("themeSelect")) $("themeSelect").value = theme;
  const fs = localStorage.getItem("cq-fs") || "100";
  applyFontSize(Number(fs));
  if ($("fontSizeEdit")) $("fontSizeEdit").value = fs;
  if ($("appVersion")) $("appVersion").textContent = "Chronicle & Quill v" + APP_VERSION;
}

function exportEntries() {
  const blob = new Blob([JSON.stringify(state.entries, null, 2)], { type: "application/json" });
  const url = URL.createObjectURL(blob);
  const a = document.createElement("a"); a.href = url; a.download = `chronicle-quill-${todayKey()}.json`; a.click();
  URL.revokeObjectURL(url);
}

function importEntries(file) {
  const reader = new FileReader();
  reader.onload = async () => {
    try {
      const data = JSON.parse(reader.result);
      if (typeof data !== "object" || Array.isArray(data) || data === null) throw new Error("bad format");
      let added = 0;
      Object.entries(data).forEach(([k, e]) => {
        if (!/^\d{4}-\d{2}-\d{2}$/.test(k) || !e) return;
        const safeHtml = sanitizeHTML(e.html || "", true);
        const tmp = document.createElement("div"); tmp.innerHTML = safeHtml;
        const plain = (tmp.innerText || e.text || "").trim();
        state.entries[k] = { date: k, title: plain.split("\n")[0].slice(0, 60) || "Untitled", html: safeHtml, text: plain, words: countWords(plain), sealed: Boolean(e.sealed), updatedAt: Date.now() };
        state.dirtyEntryKeys.add(k);
        added++;
      });
      cacheLocal();
      await pushToCloud([...state.dirtyEntryKeys]);
      hydrateEditorForToday();
      toast(`Imported ${added} entries.`);
    } catch (e) { toast("Import failed — invalid file."); }
  };
  reader.readAsText(file);
}

function renderCountdown() {
  const pill = $("countdownPill"), label = $("countdownLabel");
  if (!pill || !label) return;
  if (!state.countdownTarget) { pill.classList.add("hidden"); return; }
  pill.classList.remove("hidden");
  const diff = state.countdownTarget - Date.now();
  label.textContent = diff <= 0 ? "The moment has arrived." : `${Math.floor(diff/864e5)}d ${Math.floor((diff%864e5)/36e5)}h ${Math.floor((diff%36e5)/6e4)}m`;
}

function isAdmin() {
  return state.user && ADMIN_EMAILS.includes((state.user.email || "").toLowerCase());
}
async function renderAdmin() {
  const list = $("adminList");
  if (!list) return;
  if (!isAdmin()) { list.innerHTML = `<p class="muted">Not authorized.</p>`; return; }
  const snap = await db.collection("users").get();
  const rows = [];
  snap.forEach((doc) => {
    const d = doc.data() || {}, entries = d.entries || {}, keys = Object.keys(entries);
    rows.push({ uid: doc.id, email: d.email || "", count: keys.length, totalWords: keys.reduce((s, k) => s + (entries[k].words || 0), 0) });
  });
  list.innerHTML = rows.map((r) => `<div class="admin-row"><span class="uid">${escapeHTML(r.email || r.uid)}</span><span>${r.count} entries · ${r.totalWords} words</span></div>`).join("");
}

function showAuth() { $("authScreen")?.classList.remove("hidden"); $("app")?.classList.add("hidden"); loader.hide(); }
async function showApp(user) {
  state.user = user; state.booted = true;
  $("authScreen")?.classList.add("hidden"); $("app")?.classList.remove("hidden");
  if ($("userName")) $("userName").textContent = user.displayName || "Friend";
  if ($("userEmail")) $("userEmail").textContent = user.email || "";
  $$(".admin-only").forEach((el) => el.classList.toggle("hidden", !isAdmin()));
  loader.set(100, "Welcome back."); loader.hide();
  await loadFromCloud();
  hydrateEditorForToday(); loadSettings(); renderCountdown(); newPrompt(); renderMoods(); renderStats();
  showView("write"); startSession();
}

function wireEvents() {
  $("menuBtn")?.addEventListener("click", openDrawer);
  $("drawerScrim")?.addEventListener("click", closeDrawer);
  $$(".nav-item[data-view]").forEach((b) => b.addEventListener("click", () => showView(b.dataset.view)));
  $("googleSignInBtn")?.addEventListener("click", () => auth.signInWithPopup(new firebase.auth.GoogleAuthProvider()).catch(() => {}));
  $("signOutBtn")?.addEventListener("click", () => forceFullJournalFlush().finally(() => auth.signOut()));
  const editor = $("editor");
  editor?.addEventListener("input", () => { updateWordCount(); setSaveStatus("Unsaved"); });
  editor?.addEventListener("paste", (e) => {
    e.preventDefault();
    const raw = (e.clipboardData || window.clipboardData).getData("text/html");
    const plain = (e.clipboardData || window.clipboardData).getData("text/plain");
    const html = raw ? sanitizeHTML(raw, true) : escapeHTML(plain).replace(/\n/g, "<br>");
    document.execCommand("insertHTML", false, html);
  });
  $("saveEntryBtn")?.addEventListener("click", saveCurrentEntry);
  $("newEntryBtn")?.addEventListener("click", () => { hydrateEditorForToday(); showView("write"); editor?.focus(); startSession({ force: true }); });
  $$(".editor-toolbar button").forEach((b) => b.addEventListener("click", () => { document.execCommand(b.dataset.cmd, false, b.dataset.arg || null); updateWordCount(); }));
  $("journalSearch")?.addEventListener("input", debounce(() => renderJournal(), 200));
  $("journalList")?.addEventListener("click", (e) => {
    const del = e.target.closest("[data-del]");
    if (del) { e.stopPropagation(); deleteEntry(del.dataset.del); return; }
    const card = e.target.closest(".journal-card");
    if (card) openJournalEntry(card.dataset.key);
  });
  $$(".journal-filters .chip").forEach((chip) => chip.addEventListener("click", () => {
    $$(".journal-filters .chip").forEach((c) => c.classList.remove("active"));
    chip.classList.add("active"); state.currentFilter = chip.dataset.filter; renderJournal();
  }));
  $("newPromptBtn")?.addEventListener("click", newPrompt);
  $("usePromptBtn")?.addEventListener("click", usePrompt);
  $("moodGrid")?.addEventListener("click", (e) => {
    const card = e.target.closest(".mood-card"); if (!card) return;
    state.editingKey = todayKey();
    $("editor").innerHTML = `<p><em>Today I feel ${escapeHTML(card.dataset.mood.toLowerCase())}…</em></p><p><br></p>`;
    showView("write"); refreshWriteHeader(); startSession({ force: true });
  });
  $("sealBtn")?.addEventListener("click", runSealCeremony);
  armSealCeremony();
  $("sealWax")?.addEventListener("click", runSealCeremony);
  $("goalEdit")?.addEventListener("change", async (e) => { state.wordGoal = Math.max(0, Number(e.target.value) || 0); cacheLocal(); await pushToCloud(); updateGoalRing(); });
  $("themeSelect")?.addEventListener("change", (e) => applyTheme(e.target.value));
  $("themeToggle")?.addEventListener("click", () => {
    const cur = document.documentElement.getAttribute("data-theme");
    const isDark = cur === "dark" || cur === "midnight";
    applyTheme(isDark ? "parchment" : "dark");
    if ($("themeSelect")) $("themeSelect").value = isDark ? "parchment" : "dark";
  });
  $("fontSizeEdit")?.addEventListener("input", (e) => applyFontSize(Number(e.target.value)));
  $("exportBtn")?.addEventListener("click", exportEntries);
  $("importBtn")?.addEventListener("click", () => $("importFile")?.click());
  $("importFile")?.addEventListener("change", (e) => { const f = e.target.files?.[0]; if (f) importEntries(f); e.target.value = ""; });
  $("clearLocalBtn")?.addEventListener("click", () => { localStorage.removeItem("cq-entries"); localStorage.removeItem("cq-meta"); toast("Local cache cleared."); });
  document.addEventListener("visibilitychange", () => { if (document.visibilityState === "hidden" && state.dirtyEntryKeys.size) pushToCloud([...state.dirtyEntryKeys]); });
  window.addEventListener("beforeunload", () => { if (state.dirtyEntryKeys.size) cacheLocal(); });
  window.addEventListener("beforeinstallprompt", (e) => { e.preventDefault(); state.deferredPrompt = e; $("installBtn")?.classList.remove("hidden"); });
  $("installBtn")?.addEventListener("click", async () => { if (!state.deferredPrompt) return; state.deferredPrompt.prompt(); await state.deferredPrompt.userChoice; state.deferredPrompt = null; $("installBtn")?.classList.add("hidden"); });
}

function registerSW() {
  if (!("serviceWorker" in navigator)) return;
  window.addEventListener("load", () => navigator.serviceWorker.register("sw.js").catch(() => {}));
}

function boot() {
  armLoaderFailsafe();
  loader.set(20, "Waking the quill…");
  try { initFirebase(); } catch (err) { loader.hide(); showAuth(); return; }
  wireEvents();
  armSealCeremony();
  registerSW();
  auth.onAuthStateChanged(async (user) => {
    state.authResolved = true;
    loader.set(80, user ? "Opening your chronicle…" : "Ready when you are.");
    if (user) await showApp(user); else showAuth();
  });
}

if (document.readyState === "loading") document.addEventListener("DOMContentLoaded", boot); else boot();
