# CircuitLens

CircuitLens turns a circuit description or textbook photo into a readable schematic, an interactive 3D board, solver readings, curves, and a guided explanation. Its built-in library and circuit solver work without an AI key.

## Run locally

Requirements: Node.js, Python 3, and npm.

```sh
npm ci
npm run build
npm run preview
```

Open `http://localhost:8080`. The preview serves the self-contained production build from `dist/`. To edit the source page while developing, serve the repository root and open `/dev/`; the source template loads the modules in `src/` directly.

## Verify changes

```sh
npm run check
```

This rebuilds the static page, runs the Node unit suites, checks page structure and output parity, then runs the Playwright browser suite. The browser tests cover the library circuits, solver output, copper and electron paths, account/tutor flows, accessibility names, and mobile layout.

## Project map

- `dev/index.html` — editable page template.
- `src/` — browser application: solver, netlist/layout, schematic, 3D board, AI client, accounts, tutor, and UI.
- `api/` — optional Vercel serverless AI handlers. They are not called by the current static browser client; review the security note in `AUDIT.md` before configuring provider secrets.
- `tests/` — unit, browser, and static-structure regression checks.
- `tools/build.py` — deterministic static build; no temporary `/tmp` artifacts are required.
- `dist/index.html` — standalone built app used by the local preview.
- `index.html`, `site/index.html`, `deploy/index.html` — byte-identical output copies for the existing static-host workflows.
- `docs/` — deployment and sign-in notes.

## AI and account configuration

Students can add their own provider key in the app; their key always takes precedence and remains in the browser-to-provider path. Gemini Flash is the default model; the explicit deeper-tutor action may select Pro. Without a key, circuit simulation and the full built-in library remain available.

A shared key is never embedded in the standalone HTML. If enabled, a same-origin Vercel API verifies a Google/Firebase ID token and atomically enforces a 40-request daily and 8-request-per-minute account limit in Firestore. Configure only a free-tier Google AI Studio Gemini key with no billing; Flash is used by default and Pro only for an explicit deep request. This backend is disabled in the current build. GitHub Pages is static and cannot serve `/api/ai`; shared AI requires the configured Vercel deployment described in `docs/shared-ai.md`.

Local email/password profiles and saved circuits stay in the browser on that device. They are not verified identities, do not receive the admin role, and cannot unlock shared AI. Google sign-in and cloud storage require Firebase configuration; see `docs/google-sign-in.md`.

## Deployment

The static GitHub Pages build is `dist/index.html`; `tools/publish.py` maps it to the repository root `index.html`. Publishing requires repository write credentials supplied through `GH_TOKEN` or `GITHUB_TOKEN`; never commit a token or provider key. Follow `BUILD.md` for release checks.
