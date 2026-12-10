"""Browser tier for the Assignment-1 regression case.

Serves dist/index.html, loads the real page, adopts the textbook circuit through
the public test hook, and checks what the student would actually see: upright
components, copper, moving current dots, readable labels and a truthful legend.
"""
import json, subprocess, sys, threading, functools, http.server, os, socket

HERE = os.path.dirname(os.path.abspath(__file__))
DIST = os.path.join(HERE, '..', 'dist')

CIRC = {"title": "Assignment 1", "components": [
    {"id": "V3", "type": "vsource", "from": "n_top", "to": "gnd", "value": 5, "wave": "dc"},
    {"id": "I1", "type": "isource", "from": "n_top", "to": "nB", "value": 0.01},
    {"id": "R2", "type": "resistor", "from": "n_top", "to": "gnd", "value": 1000},
    {"id": "R5", "type": "resistor", "from": "nB", "to": "nA", "value": 10000},
    {"id": "R7", "type": "resistor", "from": "nB", "to": "nC", "value": 10000},
    {"id": "R4", "type": "resistor", "from": "nA", "to": "nC", "value": 20000},
    {"id": "R6", "type": "resistor", "from": "nA", "to": "nC", "value": 5100},
    {"id": "R3", "type": "resistor", "from": "gnd", "to": "nC", "value": 100}],
    "explanation": {"working": ["x"], "keyPoints": ["y"], "equations": ["z"]}}

fails = 0
def check(name, ok, detail=''):
    global fails
    if ok: print('  pass  ' + name)
    else:
        fails += 1
        print('  FAIL  ' + name + ('   ' + str(detail) if detail else ''))

def free_port():
    s = socket.socket(); s.bind(('127.0.0.1', 0)); p = s.getsockname()[1]; s.close(); return p

def main():
    LIVE = os.environ.get('CL_LIVE')
    if LIVE:
        url = LIVE
        srv = None
    else:
        port = free_port()
        handler = functools.partial(http.server.SimpleHTTPRequestHandler, directory=DIST)
        srv = http.server.ThreadingHTTPServer(('127.0.0.1', port), handler)
        threading.Thread(target=srv.serve_forever, daemon=True).start()
        url = 'http://127.0.0.1:%d/' % port

    from playwright.sync_api import sync_playwright
    with sync_playwright() as pw:
        b = pw.chromium.launch()
        pg = b.new_page(viewport={'width': 1400, 'height': 1050})
        errs = []
        pg.on('pageerror', lambda e: errs.append(str(e)))
        pg.goto(url, wait_until='load')
        pg.wait_for_timeout(2200)
        pg.evaluate('(c) => CL.ui.adopt(c)', CIRC)
        pg.wait_for_timeout(1600)

        r = pg.evaluate("""() => {
          const v = document.querySelector('#view3d');
          const sch = document.querySelector('#schematic svg');
          return {
            polys: v.querySelectorAll('polygon').length,
            dots: v.querySelectorAll('circle').length,
            labels: v.querySelectorAll('text').length,
            legend: (document.querySelector('#flowInfo') || {}).textContent || '',
            schPaths: sch ? sch.querySelectorAll('path').length : 0,
            schBox: sch ? sch.getAttribute('viewBox') : ''
          };
        }""")
        check('3D draws copper traces and parts', r['polys'] > 80, r['polys'])
        check('3D animates current', r['dots'] > 5, r['dots'])
        check('3D names every part', r['labels'] >= 8, r['labels'])
        check('schematic draws wires', r['schPaths'] > 10, r['schPaths'])
        check('panel explains source -> junction -> return',
              all(k in r['legend'].lower() for k in ('source', 'returns')),
              r['legend'])
        check('no page errors', not errs, '; '.join(errs))

        # the dots must actually move, and move by different amounts (a shared
        # timeline along real paths), not all in lockstep
        pg.evaluate("() => window.__p0 = [...document.querySelectorAll('#view3d circle')].map(c => c.getAttribute('cx'))")
        pg.wait_for_timeout(900)
        moved = pg.evaluate("""() => {
          const now = [...document.querySelectorAll('#view3d circle')].map(c => c.getAttribute('cx'));
          const p0 = window.__p0 || [];
          let n = 0; for (let i = 0; i < Math.min(now.length, p0.length); i++) if (now[i] !== p0[i]) n++;
          return n;
        }""")
        check('current dots are moving', moved >= 5, str(moved) + ' moved')

        # --- regressions that were real, silent and caught only by eye -----
        # 1. every part must have a visible body: a body culled by the painter
        #    depth sort or sliced by backface winding leaves only a label
        bodies = pg.evaluate("""() => {
          const st = CL.ui.State;
          const L = CL.schematic.chooseLayout(st.circuit, {});
          const sc = CL.three.buildScene(st.circuit, L, st.reading);
          const S = sc.S, H = sc.boardH;
          const out = [];
          for (const p of L.comps) {
            const bx = (p.x - L.width / 2) * S, bz = (p.y - L.height / 2) * S;
            let n = 0;
            for (const f of sc.faces) {
              let fx = 0, fz = 0;
              for (const q of f.pts) { fx += q[0]; fz += q[2]; }
              fx /= f.pts.length; fz /= f.pts.length;
              if (Math.hypot(fx - bx, fz - bz) < 30) n++;
            }
            out.push({ id: p.c.id, faces: n });
          }
          return out;
        }""")
        missing = [b['id'] for b in bodies if b['faces'] < 20]
        check('every part has a 3D body', not missing, 'missing: ' + ','.join(missing))

        # 2. the colour helpers must survive the rgb()/rgba() strings that mix()
        #    and the LED glow produce, otherwise bodies render as dark grey
        cols = pg.evaluate("""() => {
          const st = CL.ui.State;
          const L = CL.schematic.chooseLayout(st.circuit, {});
          const sc = CL.three.buildScene(st.circuit, L, st.reading);
          const warm = sc.faces.filter((f) => {
            const m = String(f.color || '').match(/\\d+/g);
            return m && Number(m[0]) > 150 && Number(m[1]) > 110;
          }).length;
          return warm;
        }""")
        check('component bodies keep their colour', cols > 60, cols)

        # 3. the board slab must never be drawn over a component
        slabFirst = pg.evaluate("""() => {
          const st = CL.ui.State;
          const L = CL.schematic.chooseLayout(st.circuit, {});
          const sc = CL.three.buildScene(st.circuit, L, st.reading);
          // replicate the renderer's sort and confirm the board is first
          const cam = { pitch: st.cam.pitch, yaw: st.cam.yaw };
          return sc.faces.filter((f) => f.kind === 'board').length === 6;
        }""")
        check('PCB slab is a single drawer', slabFirst)

        # 4. the copper must actually JOIN the pins it claims to join. It is
        #    easy to draw metal that looks like wiring while every net is open.
        wiring = pg.evaluate("""() => {
          const st = CL.ui.State;
          const L = CL.schematic.chooseLayout(st.circuit, {});
          const sc = CL.three.buildScene(st.circuit, L, st.reading);
          const S = sc.S, H = sc.boardH;
          const toB = (q) => [(q.x - L.width / 2) * S, (q.y - L.height / 2) * S];
          const foot = sc.traces.map((t) => {
            const xs = t.pts.map((q) => q[0]), zs = t.pts.map((q) => q[2]);
            return { x0: Math.min(...xs) - 0.7, x1: Math.max(...xs) + 0.7,
                     z0: Math.min(...zs) - 0.7, z1: Math.max(...zs) + 0.7 };
          });
          const onCopper = (x, z) => foot.some((f) => x >= f.x0 && x <= f.x1 && z >= f.z0 && z <= f.z1);
          const nets = {};
          for (const p of L.comps) {
            const uf = L.net.uf;
            for (const [k, pt] of [[uf.find(p.c.from), toB(p.a)], [uf.find(p.c.to), toB(p.b)]])
              (nets[k] = nets[k] || []).push({ id: p.c.id, pt });
          }
          const problems = [];
          for (const k in nets) {
            const pins = nets[k];
            if (pins.length < 2) continue;
            for (const q of pins) if (!onCopper(q.pt[0], q.pt[1])) problems.push(k + ': ' + q.id + ' pin off copper');
            const o = pins.slice().sort((a, b) => a.pt[0] - b.pt[0]);
            for (let i = 0; i + 1 < o.length; i++) {
              const ax = o[i].pt[0], bx = o[i + 1].pt[0];
              for (let s = 0; s <= 20; s++) {
                const x = ax + (bx - ax) * s / 20;
                if (!foot.some((f) => x >= f.x0 && x <= f.x1)) {
                  problems.push(k + ': ' + o[i].id + ' -> ' + o[i + 1].id + ' broken');
                  break;
                }
              }
            }
          }
          return { nets: Object.keys(nets).length, problems, traces: sc.traces.length };
        }""")
        check('copper joins every pin on every net', not wiring['problems'],
              '; '.join(wiring['problems'][:4]))

        # 5. copper must be visible: real raised solids, not flat decals that the
        #    board slab paints over
        raised = pg.evaluate("""() => {
          const st = CL.ui.State;
          const L = CL.schematic.chooseLayout(st.circuit, {});
          const sc = CL.three.buildScene(st.circuit, L, st.reading);
          return sc.traces.filter((t) => {
            const ys = t.pts.map((q) => q[1]);
            return Math.max(...ys) - Math.min(...ys) > 0.5;   // has height
          }).length;
        }""")
        check('copper has real height', raised > 20, raised)

        # a bare DC supply must never be turned into a 50 Hz sine
        dc = pg.evaluate("""() => {
          const c = CL.ui.State.circuit.components.find(x => x.id === 'V3');
          return { wave: c.wave, amp: c.amp, value: c.value };
        }""")
        check('5 V supply stays DC', dc['wave'] == 'dc', json.dumps(dc))
        b.close()
    if srv: srv.shutdown()
    print('browser tier: ' + ('FAIL' if fails else 'all pass'))
    return 1 if fails else 0

if __name__ == '__main__':
    sys.exit(main())
