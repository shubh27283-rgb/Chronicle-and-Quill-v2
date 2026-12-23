# Chronicle & Quill (Firebase Edition)

Crafted by shubh · [@shubham_29051](https://instagram.com/shubham_29051)

## Files included
- `index.html` — Single-file web app with Email, Anonymous, and Google Sign-In, Firestore cloud sync, and an Admin view.
- `firestore.rules` — Firestore security rules supporting user isolation and multi-admin read access.

## Quick Deploy Checklist
1. **Firebase Config**: Open `index.html` and paste your `firebaseConfig` object at the marked spot.
2. **Enable Auth Providers**: In Firebase Console -> **Authentication -> Sign-in method**, enable:
   - Email/Password
   - Anonymous
   - Google
3. **Set Admin UID(s)**: Copy your admin UID from **Authentication -> Users** and paste it into:
   - `ADMIN_UIDS` in `index.html`
   - `request.auth.uid in [...]` in `firestore.rules`
4. **Publish Rules**: Paste `firestore.rules` into **Firestore Database -> Rules** and click **Publish**.
5. **Authorized Domains**: Add your deployed domain (e.g., Vercel or custom domain) under **Authentication -> Settings -> Authorized domains** (Firebase Hosting `*.web.app` is added automatically).
6. **Deploy**: Upload `index.html` to Vercel, Netlify, GitHub Pages, or Firebase Hosting (`public/index.html`).

## Post-Deploy Smoke Tests
1. **Offline initial load**: Reload offline -> no writes to Firestore, reconnect reloads cleanly.
2. **Offline retry & sign-out**: Save offline, come back online (confirms flush); sign out offline and confirm no retry fires afterward.
3. **Cross-device erase**: Erase from one session and verify subcollection docs don't linger.
4. **Admin reader**: Open an entry with formatting/image and confirm it renders safely.
