# Turning on accounts (Firebase) — 10 minutes, free

CircuitLens ships with accounts **off**: the site works fully as a guest, and
the sign-in sheet says so honestly. To switch Google sign-in and cloud saving
on, do this once.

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

    // Admin read-all. The admin email is the one hard-coded in src/auth.js
    // (ADMIN_EMAILS). Uncomment ONLY if you accept that the email is asserted
    // by Google at sign-in — it is, for the token — and that a page cannot
    // list other users' sub-collections without knowing their uid, which is
    // why the admin panel in the app reports counts only.
    //
    // match /users/{uid}/circuits/{circuitId} {
    //   allow read: if request.auth != null
    //               && request.auth.token.email == 'mallaiahk764@gmail.com';
    // }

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

Then rebuild and publish:

```bash
# rebuild the single page
rm -rf /tmp/min3 && mkdir -p /tmp/min3
for f in solver netlist flow schematic three plot analyses library ai \
         store auth accounts ui; do
  node node_modules/.bin/terser src/$f.js -c -m --comments false -o /tmp/min3/$f.js
done
python3 tools/build.py
python3 tools/inline.py

# publish (needs your GitHub token)
GH_TOKEN=github_pat_xxx python3 tools/publish.py --all
```

## 7. Make yourself the admin

Already done — `src/auth.js` lists:

```js
const ADMIN_EMAILS = ['mallaiahk764@gmail.com'];
```

Sign in with that Google account and the header shows a gold **ADMIN** badge,
and the dashboard grows an admin panel. To add another admin, put their email
in that array (and publish). The Firestore rules above are what actually
protect data; the app's admin badge only controls what the interface offers.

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
