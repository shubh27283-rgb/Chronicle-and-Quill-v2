# 🎄 Chronicle &amp; Quill — Christmas Edition

> A private paper journal, synced across every device — now with a little snow on the windowsill.

Chronicle &amp; Quill is a single-page, offline-first journaling PWA (Firebase Auth + Firestore, hosted on Firebase Hosting).
This edition adds a **Christmas theme**, **falling snow**, a **festive banner** and a few seasonal touches — all
opt-in, all reversible, and none of it touching your entries.

---

## ✨ What the Christmas theme adds

| Feature | Where | Notes |
| --- | --- | --- |
| 🎄 **Christmas Eve theme** | Settings → *Appearance &amp; paper* | Deep pine canvas, candlelight gold, holly red accents |
| ❄️ **Snowfall** | Settings → *Snowfall* toggle, or the banner button | Canvas-based flakes, respects `prefers-reduced-motion` |
| 🕯️ **Festive banner** | Top of the *Today* view | Greets you by name and offers a one-tap Christmas prompt |
| 🎁 **Christmas prompts** | Banner → *Christmas prompt* | Seven seasonal writing nudges |
| 🎨 **Theme swatch &amp; quick toggle** | Settings card + left rail 🎄 button | One click in, one click out |

Everything is stored in `localStorage` under `cq-theme` and `cq-snow`, so your choice survives reloads and
syncs nowhere it shouldn't — themes are per-device, not per-account.

### Keyboard &amp; command palette

Open the palette with **Ctrl / ⌘ + K** and try:

- `Christmas theme` — toggle the seasonal theme
- `Toggle snowfall` — let it snow, or stop it

---

## 🚀 Quick start (local)

No build step. It is plain HTML/CSS/JS.

```bash
git clone https://github.com/<your-username>/chronicle-and-quill.git
cd chronicle-and-quill
npx serve .          # or: python3 -m http.server 5173
```

Then open <http://localhost:5173>.

> **Note:** Google sign-in requires an authorised domain. `localhost` is authorised by default in Firebase.

---

## 🔥 Firebase setup

1. Create a project at <https://console.firebase.google.com>.
2. Enable **Authentication → Google**.
3. Create a **Firestore** database.
4. Paste your web app config into `app.js` (the `firebaseConfig` object).
5. Deploy:

```bash
npm install -g firebase-tools
firebase login
firebase deploy
```

`firebase.json` already configures Hosting (SPA rewrites) and points at `firestore.rules` / `firestore.indexes.json`.

---

## 📁 Project structure

```
.
├── index.html              # App shell, all views, theme bootstrap script
├── styles.css              # Design tokens + themes (incl. [data-theme="christmas"])
├── app.js                  # Auth, Firestore sync, editor, themes, snowfall
├── sw.js                   # Service worker (offline cache)
├── manifest.webmanifest    # PWA metadata
├── firebase.json           # Hosting + Firestore config
├── firestore.rules         # Per-user security rules
├── firestore.indexes.json  # Composite indexes
└── icons/                  # PWA icons (192 / 512)
```

---

## 🎨 How the theme system works

Themes are CSS custom properties swapped by a single attribute on `<html>`:

```html
<html data-theme="christmas" data-snow="on">
```

- `data-theme` — `parchment` · `midnight` · `sepia` · `christmas` · `system`
- `data-snow` — `on` · `off` (independent, works with **any** theme)

A tiny inline script in `<head>` resolves the theme **before first paint**, so there is no flash of the wrong
colours. `applyTheme()` in `app.js` then keeps the `<meta name="theme-color">`, the toggle icons, the active
theme card, the banner and the snow layer in sync.

### Adding your own theme

1. Add a token block in `styles.css`:

```css
[data-theme="mytheme"]{
  --canvas:#…; --sheet:#…; --elevated:#…; --muted-bg:#…;
  --ink:#…; --ink-2:#…; --ink-3:#…;
  --accent:#…; --accent-soft:rgba(…);
  --rule:#…; --hair:rgba(…);
}
```

2. Add a card in `index.html`:

```html
<button class="theme-card" data-theme-pick="mytheme">
  <span class="tc-swatch" data-swatch="mytheme"></span>
  <strong>My Theme</strong><em>Short description</em>
</button>
```

3. Add a swatch rule and an entry to `META` inside `applyTheme()`. Done — the click handler is generic.

---

## ❄️ Accessibility notes

- Snowfall is disabled automatically under `prefers-reduced-motion: reduce`.
- The snow overlay is `aria-hidden` and `pointer-events: none` — it never blocks the editor.
- Every festive control is a real `<button>` with a label, reachable by keyboard.

---

## 🧪 Verified in this edition

- `app.js` parses cleanly (`node --check`).
- Theme tokens resolve for all four themes; `data-snow` toggles independently.
- Snow layer is created lazily and torn down on toggle-off (no orphaned timers).

---

## 📜 Licence

MIT — see `LICENSE`. Write freely. 🕯️

---

<p align="center"><em>“A page written by candlelight counts twice.”</em></p>
