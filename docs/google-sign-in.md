# Turning on accounts (Firebase) — 10 minutes, free

CircuitLens ships with Google sign-in and cloud saving **unconfigured**. The
library and browser solver work as a guest; optional email/password profiles
remain local to one browser. To enable Google identity and per-user cloud
saving, configure Firebase once:

Everything here happens in a **Firebase project you own**. Nobody else has a
key to it, and the web config you paste into the page is public by design — it
identifies the project, it is not a secret. What actually protects the data is
the rules in step 5.

---

## 1. Create the project

1. Go to <https://console.firebase.google.com> and sign in with the Google
   account that should own the app (the one you want as admin).
2. **Add project** → name it `circuitlens` → Google Analytics can stay off →
   **Create project**.

## 2. Register the web app

1. On the project home, click the **`</>`** (web) icon.
2. Nickname: `CircuitLens web`. **Do not** tick Firebase Hosting — GitHub Pages
   already serves the site.
3. Firebase shows a `firebaseConfig = { apiKey: …, authDomain: …, projectId: …,
   appId: … }` block. Keep it open; you need four of those values in step 6.

## 3. Enable Google sign-in

1. Left menu → **Build → Authentication → Get started**.
2. **Sign-in method** tab → **Google** → toggle **Enable**.
3. Set the *support email* to your own address → **Save**.
4. Stay on this page and find **Authorized domains** (it is on the
   *Settings* tab → *Authorized domains*). Add:

   ```
   mallaiahk764-glitch.github.io
   ```

   Without this the popup fails with `auth/unauthorized-domain` on the live
   site. `localhost` is already there for testing.

## 4. Enable Firestore

1. Left menu → **Build → Firestore Database → Create database**.
2. Choose **Production mode** (the rules below replace the defaults anyway).
3. Pick a region near you, e.g. `asia-south1` (Mumbai). **Create**.

## 5. Paste the security rules

This is the part that makes the data private. In **Firestore → Rules**, replace
everything with:

```
rules_version = '2';
service cloud.firestore {
  match /databases/{database}/documents {

    // A user document is only ever touched by that same user.
    match /users/{uid} {
      allow read, write: if request.auth != null && request.auth.uid == uid;

      // Saved circuits live under the owner's uid. Nobody else can read,
      // write, list or even learn that a document exists.
      match /circuits/{circuitId} {
        allow read, write: if request.auth != null && request.auth.uid == uid;
      }
    }

    // Optional admin read-all. The browser's admin badge is only a UI role;
    // Firestore rules remain the actual data boundary. If you later add a
    // server-side admin feature, require a verified Firebase email here too.
    //
    // match /users/{uid}/circuits/{circuitId} {
    //   allow read: if request.auth != null
    //               && request.auth.token.email_verified == true
    //               && request.auth.token.email == 'mallaiahk764@gmail.com';
    // }

    // Shared-AI usage counters are written only by the server service account.
    match /circuitlensAiQuotas/{uid} {
      allow read, write: if false;
    }

    match /{document=**} {
      allow read, write: if false;
    }
  }
}
```

Press **Publish**.

## 6. Paste the config into the app

Open `src/auth.js` and fill in the four values from step 2:

```js
const CONFIG = {
  apiKey: 'AIza…',
  authDomain: 'circuitlens-xxxxx.firebaseapp.com',
  projectId: 'circuitlens-xxxxx',
  appId: '1:1234567890:web:abcdef123456'
};
```

Then rebuild, run the quality gate, and publish:

```bash
npm ci
npm run check

# Requires a repository write token supplied through the environment.
GH_TOKEN=... python3 tools/publish.py --all
```

## 7. Admin role

`src/auth.js` currently lists the owner email in `ADMIN_EMAILS`. Only a
**verified Firebase identity** with that email receives the admin badge and
local-profile management panel. An email/password profile created in the
browser—even with the same address—never receives that role. To add another
owner, add their verified Google email and publish.

The panel only manages local profiles in the current browser; it is not a
cloud user-management or authorization system. Firestore security rules remain
the actual data boundary. Any future server-side admin feature must authorize
against verified server-validated identity and explicit server-side policy.

## 8. Try it

1. Open the site, click **Sign in** in the header.
2. **Continue with Google** → pick your account.
3. Open any library circuit. Reload the page: it is still in **My saved
   circuits**, and it now exists in Firestore under
   `users/<your-uid>/circuits/`.
4. Open the same site in a second browser, sign in with the same account, and
   the circuit is there too.
5. Sign out → you are a guest again; the local list stays on that device.

---

## What is stored, and what is not

| Stored | Where | Not stored |
|---|---|---|
| The netlist (parts, nodes, values) | Firestore `users/{uid}/circuits` | Your pasted AI key (browser only) |
| Title, topic, explanation | same document | The original photo (only a 240 px thumbnail) |
| A 240 px JPEG thumbnail | same document | Anything readable by other users |

## Common failures

| Message | Cause | Fix |
|---|---|---|
| `auth/unauthorized-domain` | the live host is not in Authorized domains | step 3.4, add `mallaiahk764-glitch.github.io` |
| `auth/popup-blocked` | the browser blocked the popup | allow popups for the site, or use a normal tab |
| `auth/operation-not-allowed` | Google sign-in not enabled | step 3 |
| `Missing or insufficient permissions` | rules not published | step 5 |
| "Accounts are not configured on this copy" | `src/auth.js` still has empty strings | step 6, then rebuild |

## Cost

Firebase's free Spark plan covers this comfortably: Google sign-in is free,
and Firestore's free tier allows 50,000 reads and 20,000 writes per day. A
saved circuit is one write; opening the dashboard is one read.
