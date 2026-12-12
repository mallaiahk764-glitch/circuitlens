# Secure shared AI setup

Shared AI is **off by default**. The static build contains no provider key. Enabling shared use requires the CircuitLens Vercel app, Firebase Google sign-in, and a server-only Google AI Studio key. The built-in library and solver remain available without any of those services; a student's own key continues to take precedence and is used directly from that student's browser.

## No-billing key policy

Create the shared Gemini key in **Google AI Studio** and keep it on the free tier. Do not attach billing, enable a paid plan, or use a paid Vertex AI credential. Put the key only in Vercel's server-side environment variable `GOOGLE_AI_STUDIO_API_KEY`; never add it to `src/`, `dev/index.html`, a checked-in `.env` file, or `CL_DEFAULT_KEY`. The build deliberately refuses a non-empty `CL_DEFAULT_KEY` because any key embedded in a public HTML file is extractable.

The API uses an available Gemini **Flash** model by default. A **Pro** model is considered only when the student explicitly chooses the deeper explanation/tutor action. If the free-tier key has no available Pro model, that explicit request fails with a clear message; the server does not silently spend on Pro.

## Required setup

1. Configure Firebase Google sign-in and Firestore as described in [`google-sign-in.md`](google-sign-in.md). Use the same Firebase project ID in the browser configuration and on the server. Firebase ID-token emails must be verified.
2. Create a Google Cloud service account for the API and grant it the least privilege practical for reading and writing Firestore documents (`Cloud Datastore User`, or a custom equivalent). Create a key for that service account and keep the JSON private. The API uses it only to atomically update one usage-counter document per Firebase UID; Firestore client rules still deny access to that collection.
3. Deploy the site and its `api/` functions together on Vercel. Shared AI does not work on GitHub Pages by itself because GitHub Pages cannot run `/api/ai`. Keep it disabled in a static-only build.
4. In the Vercel project's server environment, set:

   | Variable | Value |
   |---|---|
   | `GOOGLE_AI_STUDIO_API_KEY` | The free-tier Google AI Studio key; mark it sensitive/server-only. |
   | `FIREBASE_PROJECT_ID` | The Firebase project's exact project ID. |
   | `FIREBASE_SERVICE_ACCOUNT_JSON` | The full service-account JSON object, stored as a sensitive environment value. |
   | `CIRCUITLENS_ALLOWED_ORIGINS` | Exact HTTPS origins allowed to call this deployment, comma-separated and without paths or trailing slashes. Example: `https://circuitlens.example,https://circuitlens.vercel.app`. |
   | `CL_SHARED_AI_ENABLED` | `1` in the **build environment** to add the public on/off flag. This contains no credential. |

   Do not use `*` in the origin list. Add only the actual Vercel production domain and any owned custom domain serving the app. A Vercel preview origin must be added explicitly if you intend to test shared AI there.
5. Rebuild and deploy. Run `npm run check` first. If the API secrets or origin allowlist are missing at runtime, the server fails closed and no shared key is spent.

## Server protections

- `/api/ai`, `/api/explain`, and `/api/read-circuit` use the same handler. It rejects requests from origins outside the exact allowlist and requires a signed, unexpired Firebase ID token for a verified email.
- The shared credential is read only from `GOOGLE_AI_STUDIO_API_KEY`; the endpoints do not accept or proxy an arbitrary client-supplied provider key and do not fall back to other provider secrets.
- A Firestore transaction enforces **40 requests per Firebase UID per UTC day** and a burst ceiling of **8 per UID per minute** across server instances. The limit is authoritative on the server; the browser count is only a display aid. A request consumes one count before contacting Google, including a provider failure.
- Photo input is limited to JPEG, PNG, or WebP and 5 MB. Images and prompts are not stored by the app. API responses are marked `no-store`.
- Students can still use their own keys without a Firebase account; those keys never go through the shared-key endpoint. Library simulation remains usable even if all AI services are off.

## Disable shared AI

Set `CL_SHARED_AI_ENABLED=0` (or remove it) in the Vercel build environment and redeploy. You can also remove `GOOGLE_AI_STUDIO_API_KEY` from Vercel. Never disable the API checks as a workaround for an origin, Firebase, or quota configuration error.
