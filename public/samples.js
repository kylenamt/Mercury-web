// Audio made in code, so the demo works before the visitor has any files of their own.
const RATE = 48000;

// Small deterministic noise source: the same riff every time.
const noise = (seed) => () => {
  seed = (seed * 1664525 + 1013904223) >>> 0;
  return seed / 2147483648 - 1;
};

// A plucked string (Karplus-Strong), as a dry electric guitar pickup would hear it.
function pluck(out, at, midi, seconds, level, seed, muted) {
  const freq = 440 * 2 ** ((midi - 69) / 12);
  const period = RATE / freq - 0.5;
  const size = Math.floor(period);
  const frac = period - size;
  const line = new Float32Array(size + 1);
  const rnd = noise(seed);
  let lp = 0;
  const pick = Math.max(1, Math.round(size * 0.14));
  const burst = Float32Array.from({ length: size + 1 }, () => (lp += 0.45 * (rnd() - lp)));
  for (let i = 0; i <= size; i++) line[i] = burst[i] - burst[(i - pick + size + 1) % (size + 1)];
  const decay = muted ? 0.965 : 0.9985;
  const n = Math.floor(seconds * RATE);
  const start = Math.floor(at * RATE);
  let prev = 0;
  for (let i = 0, p = 0; i < n && start + i < out.length; i++) {
    const a = line[p], b = line[(p + 1) % line.length];
    const v = a + frac * (b - a);
    line[p] = decay * 0.5 * (v + prev);
    prev = v;
    p = (p + 1) % line.length;
    const fade = Math.min(1, (n - i) / 480);
    out[start + i] += v * level * fade;
  }
}

export function sampleRiff() {
  const out = new Float32Array(RATE * 8);
  const beat = 0.5;
  let seed = 1;
  const chord = (at, root, len, shape = [0, 7, 12], level = 0.3) =>
    shape.forEach((s, i) => pluck(out, at * beat + i * 0.006, root + s, len * beat, level, seed++, false));
  const chug = (at) => [0, 7].forEach((s) => pluck(out, at * beat, 40 + s, 0.22, 0.42, seed++, true));
  for (const [bar, root] of [[0, 40], [4, 43]]) {
    chord(bar, root, 1);
    chug(bar + 1); chug(bar + 1.5);
    chord(bar + 2, root + 3, 0.95);
    chord(bar + 3, root + 5, 0.95);
  }
  [64, 67, 69, 71, 74, 71, 69, 67].forEach((n, i) => pluck(out, (8 + i * 0.5) * beat, n, 0.45, 0.5, seed++, false));
  chord(12, 40, 4, [0, 7, 12, 16, 19, 24], 0.17);
  let peak = 0;
  for (const v of out) peak = Math.max(peak, Math.abs(v));
  return out.map((v) => (v * 0.5) / peak);
}

// A rough guitar-speaker response built from filters. Not a capture of any cabinet;
// it is only here so an amp-only capture does not play back raw and fizzy.
export function syntheticCab() {
  const ir = new Float64Array(2048);
  ir[0] = 1;
  const filter = (b0, b1, b2, a0, a1, a2) => {
    let x1 = 0, x2 = 0, y1 = 0, y2 = 0;
    for (let i = 0; i < ir.length; i++) {
      const x = ir[i];
      const y = (b0 * x + b1 * x1 + b2 * x2 - a1 * y1 - a2 * y2) / a0;
      x2 = x1; x1 = x; y2 = y1; y1 = y;
      ir[i] = y;
    }
  };
  const w = (f, q) => { const o = (2 * Math.PI * f) / RATE; return [Math.cos(o), Math.sin(o) / (2 * q)]; };
  const low = (f, q) => { const [c, a] = w(f, q); filter((1 - c) / 2, 1 - c, (1 - c) / 2, 1 + a, -2 * c, 1 - a); };
  const high = (f, q) => { const [c, a] = w(f, q); filter((1 + c) / 2, -1 - c, (1 + c) / 2, 1 + a, -2 * c, 1 - a); };
  const peak = (f, q, db) => {
    const [c, a] = w(f, q), A = 10 ** (db / 40);
    filter(1 + a * A, -2 * c, 1 - a * A, 1 + a / A, -2 * c, 1 - a / A);
  };
  high(75, 0.9);
  peak(115, 1.2, 4);
  peak(420, 0.8, -4);
  peak(2600, 1.1, 6);
  low(4800, 0.9);
  low(5600, 0.7);
  return Float32Array.from(ir);
}
