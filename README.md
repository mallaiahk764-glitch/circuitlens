# CircuitLens

Photograph a circuit diagram from a textbook (or type its name) and CircuitLens rebuilds it as a
schematic and a draggable 3D board, simulates it with a real in-browser circuit solver, animates the
waveforms, draws the characteristic curves from the simulation, and explains it step by step.

- Every reading and every curve is computed by the solver — nothing is hand-drawn or hardcoded.
- 9 built-in library circuits work with no API key.
- Optional: paste your own Gemini / OpenAI / Claude key ("Use my key") to read photos of circuits.
  The key is stored only in your own browser (`localStorage`), never sent anywhere except that provider.

The whole app is the single self-contained file `index.html`. `chunks/` holds the same app split into
small text pieces, used by the belt-and-braces loader needed on hosts that cap single-file uploads.
