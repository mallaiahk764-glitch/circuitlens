/* ============================================================================
 * CircuitLens — built-in circuit library
 * Textbook circuits that work with no API key at all. Each entry carries a
 * real netlist, worked explanation, key points and equations.
 * Global: window.CL
 * ==========================================================================*/
(function () {
  const CL = (window.CL = window.CL || {});

  const L = [
    {
      id: 'half-wave',
      title: 'Half-wave rectifier with capacitor filter',
      topic: 'Rectifiers and power supplies',
      tags: ['half wave', 'rectifier', 'diode', 'dc supply', 'filter', 'ripple', 'ac to dc'],
      circuit: { components: [
        { id: 'V1', type: 'vsource', from: 'ac_in', to: 'gnd', wave: 'sine', amp: 12, freq: 50 },
        { id: 'D1', type: 'diode', from: 'ac_in', to: 'vout', n: 1.05, is: 1e-14, rs: 0.5 },
        { id: 'C1', type: 'capacitor', from: 'vout', to: 'gnd', value: 470e-6 },
        { id: 'RL', type: 'resistor', from: 'vout', to: 'gnd', value: 1000 }
      ]},
      explanation: {
        working: [
          'The AC source swings the input node alternately positive and negative about ground.',
          'On the positive half-cycle the diode is forward biased. Current flows from the source, through D1, into the load RL and charges C1.',
          'The capacitor charges up to almost the peak of the input, roughly 12 V minus the 0.7 V the diode itself needs, so about 11.3 V.',
          'On the negative half-cycle the input falls below the capacitor voltage, so the diode becomes reverse biased and switches off.',
          'With the diode off, C1 now acts as the source and slowly discharges through RL, holding the output up.',
          'The result is a nearly steady DC output with a small sawtooth ripple riding on it — the load never sees the negative half-cycles at all.'
        ],
        keyPoints: [
          'Only half of each input cycle reaches the load, which is why it is called half-wave.',
          'The diode drop of about 0.7 V is a permanent loss from the peak voltage.',
          'The capacitor holds charge between peaks; a bigger C or lighter load gives less ripple.',
          'Ripple frequency equals the supply frequency, 50 Hz here.'
        ],
        equations: [
          'Vdc ≈ Vpeak − Vdiode − Vripple/2',
          'Ripple voltage ≈ Idc / (f × C)',
          'Peak inverse voltage across the diode = Vpeak'
        ],
        analogy: 'It works like a one-way valve on a bicycle pump: air can only move one way, and a small tank smooths out the pulsing.',
        examTip: 'Exam questions almost always ask you to draw the input and output waveforms together and then compute the ripple for a given C and RL.'
      }
    },
    {
      id: 'bridge',
      title: 'Full-wave bridge rectifier',
      topic: 'Rectifiers and power supplies',
      tags: ['bridge', 'full wave', 'rectifier', 'four diode', 'ac to dc'],
      circuit: { components: [
        { id: 'V1', type: 'vsource', from: 's1', to: 's2', wave: 'sine', amp: 15, freq: 50 },
        { id: 'D1', type: 'diode', from: 's1', to: 'vp', n: 1.05, is: 1e-14, rs: 0.5 },
        { id: 'D2', type: 'diode', from: 's2', to: 'vp', n: 1.05, is: 1e-14, rs: 0.5 },
        { id: 'D3', type: 'diode', from: 'vm', to: 's1', n: 1.05, is: 1e-14, rs: 0.5 },
        { id: 'D4', type: 'diode', from: 'vm', to: 's2', n: 1.05, is: 1e-14, rs: 0.5 },
        { id: 'GNDref', type: 'vsource', from: 'vm', to: 'gnd', value: 0 },
        { id: 'C1', type: 'capacitor', from: 'vp', to: 'gnd', value: 1000e-6 },
        { id: 'RL', type: 'resistor', from: 'vp', to: 'gnd', value: 470 }
      ]},
      explanation: {
        working: [
          'Four diodes are arranged so that whichever way the AC input swings, one pair conducts and steers current the same way through the load.',
          'When s1 is positive, D1 conducts into the output and D3 carries the return path from the load through to the negative supply terminal.',
          'On the next half cycle the roles swap: D2 and D4 conduct, but current through RL still flows in the same direction.',
          'Because both halves of the cycle are used, the output pulses at twice the supply frequency, 100 Hz for a 50 Hz mains.',
          'Two diode drops are lost instead of one, about 1.4 V, but the output is far smoother and the transformer could be smaller for the same power.'
        ],
        keyPoints: [
          'Uses four diodes and no centre-tapped transformer.',
          'Output ripple frequency is twice the input frequency.',
          'Two diodes conduct in series in each path, so the loss is 2 × 0.7 V.',
          'Peak inverse voltage per diode is about Vpeak, not 2×Vpeak as in a centre-tapped design.'
        ],
        equations: [
          'Vdc ≈ Vpeak − 1.4 V',
          'Ripple frequency = 2f',
          'Ripple ≈ Idc / (2f × C)'
        ],
        analogy: 'Like a team of four traffic wardens at a crossing — whichever direction traffic arrives from, they always send it down the same one-way street.',
        examTip: 'Be ready to state which two diodes conduct during each half cycle, and why the ripple frequency doubles.'
      }
    },
    {
      id: 'zener',
      title: 'Zener diode voltage regulator',
      topic: 'Voltage regulation',
      tags: ['zener', 'regulator', 'voltage reference', 'breakdown', 'stabiliser'],
      circuit: { components: [
        { id: 'V1', type: 'vsource', from: 'vin', to: 'gnd', value: 15 },
        { id: 'Rs', type: 'resistor', from: 'vin', to: 'vout', value: 470 },
        { id: 'DZ', type: 'zener', from: 'vout', to: 'gnd', vbr: 6.2, rz: 5, is: 1e-14 },
        { id: 'RL', type: 'resistor', from: 'vout', to: 'gnd', value: 1000 }
      ]},
      explanation: {
        working: [
          'Rs drops the difference between the unregulated input and the voltage we want at the output.',
          'The Zener is mounted the "wrong" way round on purpose: it is reverse biased and operating in its breakdown region.',
          'In breakdown the Zener holds nearly a constant voltage across itself no matter how the current through it changes — that is the whole trick.',
          'If the input voltage rises, the Zener conducts harder and soaks up the extra current, keeping the output almost unchanged.',
          'If the load draws more current, the Zener conducts less to compensate, so the total current through Rs stays roughly constant.',
          'The regulator can only hold the output as long as some current still flows through the Zener; if the load pulls too much, regulation is lost.'
        ],
        keyPoints: [
          'The Zener is deliberately reverse biased; forward bias would just behave like a normal diode.',
          'Rs is essential — connecting a Zener directly across a supply destroys it.',
          'Regulation is lost if the load current exceeds (Vin − Vz)/Rs.',
          'The breakdown is not damage; it is reversible once the current is limited.'
        ],
        equations: [
          'Vout ≈ Vz',
          'Is = (Vin − Vz) / Rs',
          'Is = Iz + IL, so the Zener absorbs whatever the load does not take',
          'Pz = Vz × Iz (must stay below the diode rating)'
        ],
        analogy: 'A pressure relief valve: when the pressure rises, it opens more to dump the extra and holds the line pressure steady.',
        examTip: 'The usual exam problem gives Vin, Vz, Rs and a load, and asks for Iz and the power dissipated — always check the Zener survives.'
      }
    },
    {
      id: 'rc-lowpass',
      title: 'RC low-pass filter',
      topic: 'Filters and frequency response',
      tags: ['filter', 'low pass', 'rc', 'capacitor', 'cutoff', 'bode', 'frequency'],
      circuit: { components: [
        { id: 'V1', type: 'vsource', from: 'vin', to: 'gnd', wave: 'sine', amp: 1, freq: 1000, ac: 1 },
        { id: 'R1', type: 'resistor', from: 'vin', to: 'vout', value: 1000 },
        { id: 'C1', type: 'capacitor', from: 'vout', to: 'gnd', value: 159.155e-9 }
      ]},
      explanation: {
        working: [
          'At low frequencies the capacitor has plenty of time to charge and discharge each cycle, so it follows the input closely and the output equals the input.',
          'As frequency rises, the capacitor has less time per cycle to charge, so it cannot keep up and the output amplitude falls.',
          'The capacitor behaves like a frequency-dependent resistor: its reactance Xc = 1/(2πfC) gets smaller as f grows.',
          'At the cutoff frequency fc the reactance exactly equals R, and the output is 1/√2 of the input, which is −3 dB.',
          'Above fc the output falls at 20 dB per decade — a tenfold frequency increase gives a tenfold smaller output.',
          'The same network also delays the signal: the output lags the input by 45° at fc, approaching 90° at high frequency.'
        ],
        keyPoints: [
          'Cutoff frequency fc = 1/(2πRC).',
          'At fc, output is 70.7% of input (−3 dB) and phase shift is −45°.',
          'Slope beyond cutoff is −20 dB per decade for a single RC section.',
          'This is the same math as a capacitor charging: the filter is just charging and discharging in step with the input.'
        ],
        equations: [
          'fc = 1 / (2πRC)',
          'Xc = 1 / (2πfC)',
          '|Vout/Vin| = 1 / √(1 + (f/fc)²)',
          'Phase = −arctan(f / fc)'
        ],
        analogy: 'Like a sponge that absorbs quick changes but lets slow, steady flow straight through.',
        examTip: 'Expect to compute fc from R and C, then sketch the Bode plot marking the −3 dB point and the −20 dB/decade slope.'
      }
    },
    {
      id: 'ce-amp',
      title: 'Common-emitter amplifier (fixed bias)',
      topic: 'BJT amplifiers',
      tags: ['amplifier', 'common emitter', 'transistor', 'bjt', 'npn', 'gain', 'ce'],
      circuit: { components: [
        { id: 'VCC', type: 'vsource', from: 'vcc', to: 'gnd', value: 12 },
        { id: 'RC', type: 'resistor', from: 'vcc', to: 'collector', value: 2200 },
        { id: 'RB', type: 'resistor', from: 'vcc', to: 'base', value: 470000 },
        { id: 'Q1', type: 'bjt', polarity: 'npn', pins: { c: 'collector', b: 'base', e: 'gnd' }, beta: 100, is: 1e-15 }
      ]},
      explanation: {
        working: [
          'RB allows a small base current to flow from the supply into the base of the transistor.',
          'The base-emitter junction behaves like a forward-biased diode, so it sits at about 0.7 V while the base current flows.',
          'The transistor amplifies that base current: the collector current is β times larger, so a few microamps of base current become milliamps in the collector.',
          'That collector current flows through RC, dropping a voltage across it, so the collector voltage settles well below VCC.',
          'The circuit is arranged so the transistor sits in its active region, halfway between saturation and cutoff, which is where it can swing both up and down.',
          'Because the emitter is grounded, the input (base) and output (collector) share it — hence "common emitter" — and the output is inverted relative to the input.'
        ],
        keyPoints: [
          'Collector current is set by base current: IC = β IB.',
          'Output at the collector is inverted with respect to the input at the base.',
          'Voltage gain is roughly −RC/re, where re ≈ 26 mV/IE.',
          'Sitting near mid-supply (VCE ≈ VCC/2) gives the largest undistorted swing.',
          'Fixed bias is simple but drifts with temperature and β.'
        ],
        equations: [
          'IB = (VCC − VBE) / RB',
          'IC = β IB',
          'VCE = VCC − IC RC',
          'Voltage gain Av ≈ −RC / re, with re = 26 mV / IE'
        ],
        analogy: 'A small tap on a valve controls a large flow of water — your tiny effort at the base meters the big current at the collector.',
        examTip: 'Standard question: find IB, then IC, then VCE, and confirm the transistor is actually in the active region (not saturated).'
      }
    },
    {
      id: 'inv-amp',
      title: 'Inverting operational amplifier',
      topic: 'Operational amplifiers',
      tags: ['op amp', 'opamp', 'inverting', 'amplifier', 'gain', 'virtual ground'],
      circuit: { components: [
        { id: 'V1', type: 'vsource', from: 'vin', to: 'gnd', wave: 'sine', amp: 0.2, freq: 1000 },
        { id: 'Rin', type: 'resistor', from: 'vin', to: 'ninv', value: 1000 },
        { id: 'Rf', type: 'resistor', from: 'ninv', to: 'vout', value: 10000 },
        { id: 'U1', type: 'opamp', pins: { 'in+': 'gnd', 'in-': 'ninv', out: 'vout' }, gain: 1e6, vcc: 15, vee: -15 }
      ]},
      explanation: {
        working: [
          'The non-inverting input is tied to ground, and negative feedback through Rf forces the op-amp to keep the inverting input at the same potential — a virtual ground.',
          'The input voltage appears across Rin, so the current through it is I = Vin / Rin.',
          'Because the op-amp input itself draws virtually no current, that same current has nowhere to go but through Rf.',
          'The voltage across Rf is therefore I × Rf, and since one end sits at virtual ground the output must be −I Rf.',
          'Dividing the two expressions gives the gain: Vout/Vin = −Rf/Rin. The ratio of two resistors sets the gain, and the minus sign means inversion.',
          'Increasing Rf raises the gain; the op-amp automatically adjusts its output to whatever voltage keeps the two inputs equal.'
        ],
        keyPoints: [
          'Gain = −Rf / Rin, set only by resistor values, not by the op-amp itself.',
          'The inverting input is a virtual ground — held at 0 V without being connected to ground.',
          'Input impedance equals Rin, so small Rin loads the source.',
          'The output saturates if the demanded voltage exceeds the supply rails (±15 V here).'
        ],
        equations: [
          'Vout = −(Rf / Rin) × Vin',
          'I = Vin / Rin (through both resistors)',
          'Virtual ground: V− ≈ V+ = 0 V',
          'Maximum gain before clipping = Vsupply / Vin'
        ],
        analogy: 'A balance scale: whatever weight you add on the input side, the op-amp moves the output side until the beam is level again.',
        examTip: 'They will give you Rin and Rf and ask for Vout for a stated input — then ask what happens if Vin is too large (answer: clipping at the rail).'
      }
    },
    {
      id: 'rlc-series',
      title: 'Series RLC resonance',
      topic: 'Resonance and tuned circuits',
      tags: ['rlc', 'resonance', 'series', 'tuned', 'q factor', 'bandwidth', 'inductor'],
      circuit: { components: [
        { id: 'V1', type: 'vsource', from: 'vin', to: 'gnd', wave: 'sine', amp: 1, freq: 1591.55, ac: 1 },
        { id: 'R1', type: 'resistor', from: 'vin', to: 'na', value: 22 },
        { id: 'L1', type: 'inductor', from: 'na', to: 'vout', value: 10e-3 },
        { id: 'C1', type: 'capacitor', from: 'vout', to: 'gnd', value: 1e-6 },
        { id: 'RL', type: 'resistor', from: 'vout', to: 'gnd', value: 1e6 }
      ]},
      explanation: {
        working: [
          'The inductor and capacitor store energy in opposite ways: the inductor in a magnetic field, the capacitor in an electric field.',
          'Below resonance the capacitor dominates — its reactance is large, so it limits the current and the circuit looks capacitive.',
          'Above resonance the inductor dominates and the circuit looks inductive.',
          'At the resonant frequency the two reactances are exactly equal and opposite, so they cancel. Only R is left to limit the current, which is why current peaks sharply there.',
          'Energy sloshes back and forth between L and C at resonance; the resistor is the only thing removing energy each cycle.',
          'The quality factor Q = (1/R)√(L/C) measures how sharp the peak is — a big L and small C with a small R give a narrow, selective response.'
        ],
        keyPoints: [
          'Resonance when XL = XC, giving f0 = 1/(2π√(LC)).',
          'At resonance impedance is purely resistive and current is maximum.',
          'Q = (1/R)√(L/C) = f0/bandwidth.',
          'Higher Q means a narrower passband and sharper tuning.',
          'Below f0 the circuit is capacitive, above it inductive.'
        ],
        equations: [
          'f0 = 1 / (2π√(LC))',
          'XL = 2πfL, XC = 1/(2πfC)',
          'At resonance Z = R, I = V/R',
          'Q = (1/R)√(L/C), bandwidth = f0/Q'
        ],
        analogy: 'A swing pushed at exactly its natural rhythm — small pushes build a big motion, but push at the wrong rhythm and nothing happens.',
        examTip: 'Compute f0 from L and C, then Q, then bandwidth; and be ready to say what happens to the current at resonance.'
      }
    },
    {
      id: 'led',
      title: 'LED with series resistor',
      topic: 'Diodes and indication',
      tags: ['led', 'resistor', 'indicator', 'series resistor', 'diode'],
      circuit: { components: [
        { id: 'V1', type: 'vsource', from: 'vcc', to: 'gnd', value: 5 },
        { id: 'R1', type: 'resistor', from: 'vcc', to: 'na', value: 330 },
        { id: 'D1', type: 'led', from: 'na', to: 'gnd', color: 'red', n: 1.8, is: 1e-21, rs: 8 }
      ]},
      explanation: {
        working: [
          'The LED is a diode: it conducts only when forward biased, and then it drops a fairly fixed voltage of about 2 V for a red one.',
          'With 5 V available and about 2 V lost across the LED, roughly 3 V must be dropped somewhere else.',
          'The series resistor does that job. With 330 Ω the current settles near 9 mA, which is a comfortable brightness without overheating the LED.',
          'Without the resistor the LED would try to take enormous current, overheat and fail within seconds.',
          'Changing the resistor changes the brightness: swapping 330 Ω for 220 Ω increases the current and the glow.'
        ],
        keyPoints: [
          'The series resistor sets the LED current — the LED itself cannot limit it.',
          'R = (Vsupply − Vled) / Idesired.',
          'Colour matters: red ≈ 2 V, green ≈ 2.2 V, blue/white ≈ 3.2 V.',
          'Most indicator LEDs want 5–20 mA.'
        ],
        equations: [
          'R = (Vs − Vf) / If',
          'If = (Vs − Vf) / R',
          'Power in resistor = If² × R'
        ],
        analogy: 'The LED is a narrow pipe; the resistor is the tap you set so the flow is just right.',
        examTip: 'Very common numerical: given supply, LED colour and desired current, calculate the resistor value and pick the nearest standard.'
      }
    },
    {
      id: 'divider',
      title: 'Resistive voltage divider',
      topic: 'Basic circuit laws',
      tags: ['divider', 'voltage divider', 'resistors', 'ohm', 'potential divider'],
      circuit: { components: [
        { id: 'V1', type: 'vsource', from: 'vin', to: 'gnd', value: 12 },
        { id: 'R1', type: 'resistor', from: 'vin', to: 'vout', value: 1000 },
        { id: 'R2', type: 'resistor', from: 'vout', to: 'gnd', value: 2000 }
      ]},
      explanation: {
        working: [
          'The two resistors are in series, so the same current flows through both.',
          'The total resistance is R1 + R2, so the current is V / (R1 + R2).',
          'The voltage across each resistor is that current times its own resistance — the larger resistor takes the larger share.',
          'The output is taken across R2, so it gets the fraction R2/(R1 + R2) of the input.',
          'With 12 V, 1 kΩ and 2 kΩ the output is 12 × 2000/3000 = 8 V.',
          'This only holds while nothing is connected to the output. A load in parallel with R2 changes the ratio.'
        ],
        keyPoints: [
          'Vout = Vin × R2/(R1 + R2) — the resistor you measure across goes on top.',
          'Both resistors carry the same current (series circuit).',
          'A load connected to the output pulls the voltage down.',
          'Bigger resistors waste less current but make the output more sensitive to loading.'
        ],
        equations: [
          'Vout = Vin × R2 / (R1 + R2)',
          'I = Vin / (R1 + R2)',
          'Any ratio is possible by choosing R1 and R2'
        ],
        analogy: 'Two steps on a staircase: the height of each step depends on how tall that step is compared with the staircase.',
        examTip: 'Check whether the question mentions a load — if it does, you must combine the load with R2 first.'
      }
    },
    {
      id: 'scr-latch',
      title: 'SCR gate-controlled switch and latch',
      topic: 'Thyristors and controlled switching',
      tags: ['scr circuit', 'scr', 'thyristor', 'gate trigger', 'latching current', 'holding current', 'controlled rectifier'],
      circuit: { components: [
        { id: 'V1', type: 'vsource', from: 'vcc', to: 'gnd', value: 12 },
        { id: 'RL', type: 'resistor', from: 'vcc', to: 'anode', value: 330 },
        { id: 'T1', type: 'scr', pins: { anode: 'anode', cathode: 'gnd', gate: 'gate' },
          igt: 0.005, il: 0.02, ih: 0.01, von: 1, ron: 0.05, rg: 10, vbo: 400 },
        { id: 'RG', type: 'resistor', from: 'trigger', to: 'gate', value: 470 },
        { id: 'VG', type: 'vsource', from: 'trigger', to: 'gnd', value: 0,
          wave: 'pulse', amp: 5, offset: 0, freq: 2, duty: 0.05 }
      ]},
      explanation: {
        working: [
          'V1 forward-biases the SCR anode-to-cathode path, but the SCR blocks current until its gate receives enough positive current.',
          'VG sends a short 5 V trigger pulse through RG into the gate; when gate current passes IGT, T1 switches on.',
          'Current then flows from V1 through RL and T1. The load current is above the latching current IL, so T1 remains on after the short gate pulse ends.',
          'The SCR turns off only when its anode current falls below the holding current IH, for example when the supply is interrupted or the load current is reduced.'
        ],
        keyPoints: [
          'The gate triggers the SCR; it does not continuously control the load current.',
          'IGT is the minimum gate current for triggering, IL is the current needed to latch, and IH is the current needed to stay on.',
          'The gate and cathode form a diode-like junction; RG limits the gate current.',
          'This model uses an approximately 1 V on-state drop and 0.05 Ω on resistance.'
        ],
        equations: [
          'IG ≈ (VG − VGK) / RG',
          'Trigger when IG ≥ IGT and VAK > 0',
          'Latch when IA ≥ IL; remain on while IA ≥ IH',
          'IA,on ≈ (V1 − VON) / (RL + RON)'
        ],
        analogy: 'A SCR is like a push-button latch: a brief tap on the gate switches the main path on, and it stays on until the load current falls too low.',
        examTip: 'Do not confuse the gate trigger current with the load current. Once latched, removing gate drive does not turn the SCR off.'
      }
    }
  ];

  function all() { return L; }
  function byId(id) { return L.find((x) => x.id === id) || null; }

  /* Match a typed or spoken description to the library. */
  function match(text) {
    const q = String(text || '').toLowerCase();
    if (!q.trim()) return null;
    let best = null, bestScore = 0;
    for (const item of L) {
      let score = 0;
      for (const t of item.tags) {
        if (q.includes(t)) score += t.length;           // longer tag = more specific
      }
      const titleWords = item.title.toLowerCase().split(/\W+/).filter((w) => w.length > 3);
      for (const w of titleWords) if (q.includes(w)) score += 3;
      if (score > bestScore) { bestScore = score; best = item; }
    }
    return bestScore >= 4 ? best : null;
  }

  CL.library = { all, byId, match };
})();
