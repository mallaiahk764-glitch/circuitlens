# CircuitLens — build & verify

**Live:** https://mallaiahk764-glitch.github.io/circuitlens/

## Publishing

GitHub Pages serves the **built** page at the repo root, so the root
`index.html` must be the inlined bundle, not the dev template.

1. Build:
   ```
   node node_modules/.bin/terser src/{solver,netlist,flow,schematic,three,plot,analyses,library,ai,ui}.js -c -m -o /tmp/min3/NAME.js
   python3 /tmp/build3.py            # inlines CSS + gzipped JS bundle -> /tmp/sa4/index.html
   python3 /tmp/inline.py            # copies /tmp/sa4/index.html over dist/ and site/
   ```
2. Publish `site/index.html` to the repo root `index.html`.

**The PAT is a fine-grained token.** `git push` over HTTPS is rejected
("Invalid username or token") even though the token is valid; the REST API
accepts it. Publish through the Contents API (`PUT /repos/:r/contents/:path`)
one file at a time, passing the existing `sha` for updates. Creating
trees/blobs returns 422 — do not retry that route.

**The built page must land on the repository root `index.html`.** That is the
path Pages serves. Publishing `dev/index.html` there (or anywhere) replaces the
app with a template that only links to `/src/*.js`, and those absolute paths
404 on a project-site URL — the site loads, logs no error, and is an empty
shell. `tools/publish.py` therefore maps `dist/index.html -> index.html` and
never publishes the template; `tests/browser_check.py` fails unless the page
ships its stylesheet inline, has no external `/src` script and exposes
`CL.ui`. Run the live variant before believing a deploy:

```
CL_LIVE=https://mallaiahk764-glitch.github.io/circuitlens/ python3 tests/browser_check.py
curl -s -o /tmp/l.html -w '%{size_download}' https://mallaiahk764-glitch.github.io/circuitlens/
python3 -c "import hashlib,io;print(hashlib.sha1(io.open('/tmp/l.html','rb').read()).hexdigest()[:10])"
# must equal the sha12 printed by tools/inline.py
```

`tools/publish.py` does this: `GH_TOKEN=github_pat_... python3
tools/publish.py --all` uploads the page, sources, tests and tools, skipping
any file whose git blob sha already matches the remote. Passing the token in
the environment means it is never written into the workspace.

`dev/index.html` holds the source template so it can never be mistaken for
the deployed page again.

## Rebuild

```
mkdir -p /tmp/min3 && for f in solver netlist flow schematic three plot analyses library ai \
         store auth accounts ui; do node node_modules/.bin/terser src/$f.js \
  -c -m --comments false -o /tmp/min3/$f.js; done
python3 tools/build.py     # wraps bundle + css into /tmp/sa4/index.html
python3 tools/inline.py    # -> dist/, site/, deploy/ ; prints size + sha12
```

`tools/build.py` pins the gzip mtime to 0, so a rebuild of unchanged source
is byte-identical (**84,971 B `c620c51b11`**). Any change in size or hash
means the tree really changed.

## Verification (both must pass before publishing)

```
node tests/assignment1.test.js          # 26 checks: solver, topology, flow, story
node tests/accounts.test.js             # 50 checks: saved circuits, local accounts, admin, curve freeze
python3 tests/browser_check.py          # 53 checks against dist/
CL_LIVE=https://mallaiahk764-glitch.github.io/circuitlens/ python3 tests/browser_check.py
```

The Assignment-1 circuit is the permanent regression case: V3 5 V DC
n_top→gnd, I1 10 mA n_top→nB, R2 1k, R5 10k nB→nA, R7 10k nB→nC,
R4 20k ∥ R6 5.1k nA→nC, R3 100 gnd→nC.

Verified operating point: V(n_top)=5, V(nB)=59.4437, V(nA)=17.8874,
V(nC)=1.0000 V; I(V3)=−15 mA (delivering), I(I1)=+10 mA, I(R2)=+5 mA,
I(R5)=+4.156 mA, I(R7)=+5.844 mA, I(R4)=+0.844 mA, I(R6)=+3.311 mA,
I(R3)=−10 mA. KCL residual 8.3e-11 A.

## Accounts

Google sign-in through Firebase, off by default. `auth/FIREBASE_SETUP.md` is the
whole recipe: create the project, enable Google and Firestore, paste the rules,
put the four config values into `src/auth.js`, rebuild. Until then the page is a
clean guest experience and says so once in the ribbon.

- `src/store.js` — saved circuits. A record is keyed by a canonical hash of the
  netlist, so the same circuit is never stored twice and a repeat open is a map
  lookup. Thumbnails are re-encoded to 240 px; the original photo is never kept.
- `src/auth.js` — Firebase auth wrapper + Firestore driver. Loads the SDK only
  when someone actually signs in; with no config it still reports `ready` and
  `canSave: false`, and `cloudDriver().put()` rejects instead of throwing, so an
  offline boot cannot break a save path.
- `src/accounts.js` — the header menu, sign-in sheet, dashboard and the single
  write path `saveCircuit()`. `ui.adoptCircuit` calls it for every circuit that
  reaches the screen, which is what makes saving automatic.
- Admin is `ADMIN_EMAILS` in `src/auth.js` (currently mallaiahk764@gmail.com).
  It only controls the interface; the Firestore rules are what protect data.

## Local accounts (work today, no setup)

The sign-in sheet has two paths:

- **Email + password** — registers on the spot, works with no Firebase project.
  The password is never stored: only a random 16-byte salt and
  SHA-256(salt + password) via WebCrypto, in `localStorage` under
  `cl_accounts_v1`. A session token (`cl_session_v1`) survives a reload.
  `changePassword()` exists so a forgotten password is recoverable.
- **Continue with Google** — needs `auth/FIREBASE_SETUP.md`; until then it says
  so instead of failing silently.

`mallaiahk764@gmail.com` is in `ADMIN_EMAILS` (`src/auth.js`), so registering
with that address immediately yields the gold **ADMIN** badge and the dashboard
admin panel, which lists the device's accounts and can reset their passwords.

Limits, stated plainly: these accounts live in one browser. Another device is a
different account list, and the admin cannot see another person's library. Both
limits disappear once Firebase is configured — the same admin email then applies
to the cloud library too.

Local mutations publish through `CL.auth.onChange()`; without it, signing out
repointed nothing and the header kept the old name (that was a real bug).

## Speed

Three changes, all measured:

| Change | Before | After |
|---|---|---|
| `dcSweep` per-point clone + cold Newton | 252 ms transfer curve | 24 ms |
| Chart results memoised by netlist hash | 133 ms re-render | 0.37 ms |
| Photo downscaled to 1600 px before upload | 4 MB camera photo | ~300 KB |

`tests/accounts.test.js` freezes the curve data: a future "optimisation" that
moves a plotted number fails the suite instead of shipping.

## Rendering gotchas that cost hours

- The painter's sort in `three.js` must be **ascending in view z** with the
  board pinned first; getting it backwards hides every component behind the
  PCB.
- `cyl()` must build an orthogonal basis and wind faces the same way `box()`
  does, or backface culling slices the body in half.
- `rgbOf()` must accept `rgb()`/`rgba()` as well as hex; otherwise `tint()`
  returns `rgb(NaN,…)` and bodies render black.
- `nodeAt` must be keyed by each part's own drawn endpoints, not only the
  contracted net name, or parts sharing a net collapse onto one point.
- **Never size the PCB from `leadA`/`leadB` while placing bodies by
  `a`/`b`.** Those are two different layout frames. `layout.extent` is the
  bounding box over all four and is the only thing `three.js` may use to size
  the slab, route copper or map a part onto the board. Sizing the board from
  the net points made it 207 px wide while the bodies spanned 283 px, so V1,
  D1, C1 and RL hung off the left edge with their traces still on the copper.
  `browser_check.py` now asserts, on two circuits, that every body's projected
  footprint lies inside the slab and that no two bodies are closer than 44 px.

## The tutor runs beside the simulator, never inside it

The tutor is a drawer pinned to the right edge (`body.tutor-open .wrap`
gains a 430 px right margin above 1100 px). It is deliberately *not* a
modal: the animation loop, the sliders and the plots keep running while an
answer streams in, because the student is watching the circuit while
reading. Anything that pauses the sim to show an answer is wrong.

It answers from the student's own numbers, not from theory. `context()`
sends the parts, the rounded node voltages and branch currents, the sim
waveform/frequency/amplitude, and what the student last did; question
suggestions are generated from those live values ("Why is vin at 12 V?"),
and each reading card carries a small ask chip that asks about that exact
reading. `TUTOR_HINT` tells the model to quote those values, predict what
the simulator will do next, and never invent a part.

- **Streaming is the latency story.** Answers append token by token through
  `readSse` (Gemini `:streamGenerateContent?alt=sse`, OpenAI and Claude
  `stream:true`). The first words land in a few hundred ms instead of after
  the whole reply.
- **Bounded model fallback.** `geminiStream` widens through the key's model
  list exactly once, excludes ids it has already tried, and rethrows the
  last error. An early version re-seeded the list after an empty answer and
  looped forever — a page-fatal bug that a real test caught after hanging
  for two minutes. Never allow an unbounded widen-retry.
- **Every failure names a next step** (`explainFailure`): refused key →
  press Clear and paste again; rate limit → wait a minute; network → the
  simulation still works offline; no usable model → use Test in the main
  panel.
- **No key is a supported state.** The drawer explains that the simulation
  is fully usable without it and where to paste one; nothing else changes.
- **History is per circuit**, keyed `cl_tutor_<circuitId>` in localStorage,
  last 30 turns, so coming back to a circuit resumes the conversation.
- **The ask chip is absolutely positioned**, not flexed: `.rd` cards are
  column-flex, and the first version with `margin-left:auto` stacked the
  chip onto its own line. It is `opacity:0` until hover on pointer devices
  and always visible at 26 px under `hover:none` so a phone can tap it.
- **Clear `streaming` on the DOM too, not just on the model.** The success
  path originally repainted only when nothing had streamed, so the caret
  blinked forever under a finished answer. `paintLog()` is now unconditional
  at the end of a turn.

Nine checks in `accounts.test.js` cover the three wire formats, a refused
key (403 kept on the error), a SAFETY block, and the bounded-fallback bug.
A separate browser harness stubs `fetch` with a delayed `ReadableStream` to
prove the bubble really grows mid-answer — a mocked body delivered all at
once would pass even if the UI only painted once at the end.

### The tutor handle: one control, one place

The drawer's close ✕ was always in the header. What the student saw was a
chat bubble: the floating button moved to the header when the drawer
opened, landed on the exact same pixel as the ✕ and kept a higher
z-index, so it covered the very control it was duplicating. Any two
controls that share space will do this eventually — the fix is layout,
not z-index roulette.

There is now a single handle on the right edge, labelled **Tutor** when
the drawer is shut and **Close** when it is open, sliding with the
drawer. The header keeps its own Close button (word plus X). Escape
closes the drawer too, because that is the shortcut people try first.

On a phone the drawer covers the screen, so the handle hides and the
header's Close is the way out. That exposed a second bug: the header
stayed one row, pushing the layout viewport to 470 px on a 390 px
screen. The page scrolled sideways 80 px and every fixed element landed
off screen. The header now wraps under 720 px, and the suite asserts
`scrollWidth <= clientWidth` on a phone.

## Keys: one shared, one private, and who pays

The site runs with no key at all — the library simulates fully without
one. Online features (photo, describe, deep explain, tutor) need a model,
and there are two ways to get one.

**The shared key.** `tools/build.py` accepts `CL_DEFAULT_KEY` and writes
`window.CL_DEFAULT_KEY` into the page. Every online feature falls back to
it, so a signed-in student can use the site with nothing pasted. The
precedence lives in `ai.resolveKey`: the student's own key always wins,
then the shared key, then nothing.

A key in a public page is readable by anyone — that is not hidden, just
accepted. What actually protects the quota:

- **Sign-in required.** `CL.ui.aiBlocked()` returns `'signin'` for guests
  when the shared key would be spent, and the caller opens the sheet.
- **Daily cap per account**, counted in this browser (`cl_ai_day`, 40
  uses). Clearing storage resets it; the cap is a classroom speed bump,
  not a security boundary. Say that plainly rather than implying more.
- **Own key bypasses both.** A student who pastes their own key spends
  their own quota and works signed out.

**The split that matters.** Reading whether AI is available must be
PURE (`aiBlocked`); only actually spending may open dialogs (`spendAi`).
An early version called `spendAi` from the tutor's boot to word its empty
state, so loading the page threw the sign-in sheet over the simulator at
68 ms. The browser suite now asserts the sheet is shut on load.

**Flash and Deep.** The tutor's depth button picks the model list:
Flash first for normal answers, Pro first (`GEMINI_PREF_PRO`) when Deep
is on. The cached-model shortcut only outranks the list when no depth was
requested — a Deep answer that silently used cached Flash would be the
wrong model with the right label. The keyless build and the keyed build
are both exercised: with a key the gate is asserted, without one the
suite asserts there is no gate and the simulation still runs.

## Electrons follow the copper, or they are not drawn

The current dots are the part of the 3D panel that carries the physics, so
they are built from solved values and drawn on the metal. Four separate
faults stopped that from being true.

**A shared timer.** Every part animated against a clock whose length was
the LONGEST part's path. A 57-unit part on a 129-unit clock spent 56% of
each cycle past the end of its own path: its dots disappeared and
reappeared elsewhere. That, precisely, is "electrons revolving randomly".
Each flow now wraps at its own `len`, so a dot cannot leave the wire it
is on.

**Pins taken from the wrong frame.** `layout.leadA`/`leadB` look like the
right thing to use — they are called leads — but they are the
schematic's net anchors, which sit outside the board. V1's leads map to
(−111, 99) while its body, pads and traces are at (−68, 64). Every dot
floated in green laminate beside the copper. Pins now come from
`layout.a`/`layout.b`, the same frame the pads are placed from.

**An op-amp that could not amplify.** `stampOpamp` wrote `A·(vp−vm)`
into the right-hand side *and* stamped the same dependence into the
matrix, so the gain was counted twice: a 0.2 V input demanded 400 kV,
the rail clamp caught it, the linearisation switched itself off, and
the row degenerated to "V(out) = what it already was". The inverting
amplifier solved to 1e-19 A and drew no electrons at all. A VCVS is one
equation, `V(out) − A·(V+ − V−) = 0`, and nothing in B. It now gives
vout = −9.9999 V for a 1 V input with Rf/Rin = 10.

**Two solutions mixed.** For a driven circuit `annotateAc` took
`currents` from the transient but left `nodeV` at the DC operating
point, which is 0 V for a sine at t=0. The table could show hundreds of
volts at one node and 0 mA in the branch feeding it. Both now come from
the same settled sample.

Chaining every part into one grand loop was tried and abandoned: where
current splits, walking branch A forward then branch B backwards to
close the ring animates half the dots against their own current. One
flow per part, each with the copper tail that leads to the next, keeps
both the direction and the continuity.

`browser_check.py` now walks all nine library circuits and fails if any
one of them draws no current, if a flow is a bare stub between two pins,
or if any point of a flow lies off the board. It also checks the
inverting amplifier's gain, virtual ground and current, and that the two
are consistent — the checks that found the op-amp bug.


## A connection a student cannot trace is not a connection

The report was "traces are cut off and merge at different places". Both halves
of that sentence turned out to be real, and they had different causes.

**Merging** came from drawing each net as one horizontal bus in a spare "gap"
row. That is only correct for row-aligned schematics. The bridge rectifier's
`s1` pins sit at x = -182, -109 and -36, so the bus swept most of the board and
ran through other nets' territory. A net is a star, not a bus: every pin runs to
that net's single node, and the node gets a junction pad. That change alone took
the crossing count to zero on seven of the nine library circuits.

**Cutting off** was two bugs. First, `leadA`/`leadB` are `{x, y}` objects, not
arrays; indexing them as `[0]`/`[2]` produced NaN, and `Math.hypot(NaN) < 0.4`
is false, so every trace was built and then projected to nothing — the whole
copper layer vanished silently. `seg()` now refuses a non-finite point out loud.
Second, an L-bend on every lead looks tidy on a ladder and is wrong on anything
with a diamond in it: the bridge's `D3` body and its `s1` node put the bend
along the bottom edge and up the left edge, which read as two extra rails.

**The fix that finally held** is to choose each lead's shape rather than fixing
one shape for all of them. Straight, horizontal-first, and vertical-first are
each scored against the runs already placed, counting crossings on *other* nets
only, and the cheapest wins with straight breaking ties. On the bridge this
flips exactly one lead — `D3 -> s1` — and the last crossing disappears:

    before: run#1 (-182, 38.5)->(0, -38.5)  X  run#5 (-36, 65)->(-218, -38.5)
    after:  17 runs, 0 crossings

Two dead ends are worth recording so they are not tried again. Moving each net's
node to the centroid of its pins *increased* bridge crossings 1 -> 3, because a
junction in the middle of the components drags leads through bodies instead of
around them. Detouring individual runs around component bodies produced three
real crossings, trading a wire hidden under a body (readable — the body visibly
straddles its own two pads) for two nets merging (not readable at all).

Crossings are now a permanent browser check, measured on the runs that were
actually drawn rather than on a recomputation of what should have been drawn:
the first version of that test reported zero while the board had seven, because
it re-derived the paths instead of reading `scene.runs`.


## The board was drawn by code that never ran

Two reports, "electrons are not following the copper" and "connections are
undisciplined, rough", turned out to share one root cause, and it was not in the
router at all.

`layoutNet` threw a `ReferenceError` on every circuit containing a transistor or
an op-amp. `chooseLayout` caught it and fell back to the legacy ladder layout,
which understands only two-terminal parts: `if (c.type === 'bjt' || c.type ===
'opamp') continue;`. So on ce-amp the transistor was never placed, its collector
and base nets ended at no copper, and the circuit on the board was a supply and
two resistors into nowhere. On inv-amp the op-amp was simply absent. The throw
was a temporal-dead-zone error — my new placement code read `W`/`Hh` before
their `const` declarations later in the function.

**The fix** is to place multi-terminal devices for real. `TERMINALS` lists each
type's pins, `terminalsOf` resolves them through the same aliases the solver
accepts, and a placement pass drops each device near the centroid of its
terminals, spiralling out of the way of existing bodies. Each terminal gets its
own point on the body, so the copper router and the electron layer need no
special case: a transistor is three pins like a resistor is two.

### Electrons walk the metal or they do not move

`copperBetween` used to *recompute* a path (an L-bend through the net node)
while the copper layer drew something else. As the router changed, the two
drifted apart and the dots walked through empty laminate — visible as a ring of
dots floating in the green with no trace under them. The router now records each
lead's polyline as it lays the copper, and the dot layer replays those points and
nothing else. There is no second opinion about where the metal is. Measured
worst-case distance from a sampled dot to the nearest drawn run: **0.0 px on all
nine library circuits.**

### A net is a spanning tree, not a star

Every earlier version routed each pin to one "net node". That node is the
schematic's label anchor and can sit far from the parts: the divider's `vout`
anchor is at (61,-135) while the pins it joins are at (18,18) and (40,-18), 150
units away. Routing to it drew long diagonals sweeping empty laminate to a point
with nothing on it. A net only has to connect all its pins, so each net is now a
minimum spanning tree over its own pins — shortest total copper, every trace
local, no phantom node. Pins that three leads share get a junction pad; nothing
else does.

### 45 degrees, and a dogleg when that is not enough

Real copper runs at 0, 45 and 90 degrees. Each lead tries those shapes in order
of preference and takes the one that crosses the fewest other nets' runs. When no
simple shape is clear it tries a dogleg waypoint off the direct line — that is
what finally cleared the ce-amp collector-to-RC edge, which has to cross the
supply rail. Because each lead scores against copper already placed, the drawing
ORDER matters; the router lays the board out for several deterministic orderings
(rotations of the net list) and keeps the best. Zero crossings, all nine
circuits.

### Three bugs that all looked like "a broken connection"

A stray 7.2-radius junction pad sat on the `ninv` label anchor at (0,-135), 158
units from the three pins it claimed to join — a copper disc on bare laminate
with nothing touching it. The `uf.find(c.from)` call for a transistor (which has
`pins`, not `from`) returned a net that does not exist, putting another pad at
the board origin. And the ce-amp transistor's placement walked off the right edge
in a +26,+26 loop with no bound, leaving an emitter pin past the last trace. All
three read to a student as "a connection that goes nowhere", which is the worst
thing a drawing of a circuit can say.
