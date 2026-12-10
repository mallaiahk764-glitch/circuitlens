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

`dev/index.html` holds the source template so it can never be mistaken for
the deployed page again.

## Verification (both must pass before publishing)

```
node tests/assignment1.test.js          # 26 checks: solver, topology, flow, story
python3 tests/browser_check.py          # 11 checks against dist/
CL_LIVE=https://mallaiahk764-glitch.github.io/circuitlens/ python3 tests/browser_check.py
```

The Assignment-1 circuit is the permanent regression case: V3 5 V DC
n_top→gnd, I1 10 mA n_top→nB, R2 1k, R5 10k nB→nA, R7 10k nB→nC,
R4 20k ∥ R6 5.1k nA→nC, R3 100 gnd→nC.

Verified operating point: V(n_top)=5, V(nB)=59.4437, V(nA)=17.8874,
V(nC)=1.0000 V; I(V3)=−15 mA (delivering), I(I1)=+10 mA, I(R2)=+5 mA,
I(R5)=+4.156 mA, I(R7)=+5.844 mA, I(R4)=+0.844 mA, I(R6)=+3.311 mA,
I(R3)=−10 mA. KCL residual 8.3e-11 A.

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
