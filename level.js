// Auto level and the safety limiter. No page or Node dependencies: used by the
// workers, the audio thread and the tests.
export const TARGET = -18;               // LUFS
export const MAX_BOOST = 18, MAX_CUT = -40; // dB
export const CEILING = 10 ** (-1 / 20);  // the limiter keeps peaks under -1 dBFS
const RATE = 48000;

export const toGain = (db) => 10 ** (db / 20);

function biquad(x, b0, b1, b2, a1, a2) {
  let s1 = 0, s2 = 0;
  for (let i = 0; i < x.length; i++) {
    const v = x[i], y = b0 * v + s1;
    s1 = b1 * v - a1 * y + s2;
    s2 = b2 * v - a2 * y;
    x[i] = y;
  }
}

// Integrated loudness of mono 48 kHz audio (ITU-R BS.1770: K-weighting, then gating
// so that pauses do not count). -Infinity if it is silent. `from` skips a run-in.
export function loudness(samples, from = 0) {
  const x = Float64Array.from(samples);
  biquad(x, 1.53512485958697, -2.69169618940638, 1.19839281085285, -1.69065929318241, 0.73248077421585);
  biquad(x, 1, -2, 1, -1.99004745483398, 0.99007225036621);
  const size = Math.min(0.4 * RATE, x.length - from), blocks = [];
  for (let i = from; size > 0 && i + size <= x.length; i += 0.1 * RATE) {
    let e = 0;
    for (let k = i; k < i + size; k++) e += x[k] * x[k];
    blocks.push(e / size);
  }
  const db = (power) => -0.691 + 10 * Math.log10(power);
  const mean = (a) => (a.length ? a.reduce((s, v) => s + v, 0) / a.length : 0);
  const loud = blocks.filter((p) => db(p) > -70);
  const gate = db(mean(loud)) - 10;
  return db(mean(loud.filter((p) => db(p) > gate)));
}

const RUN_IN = 0.15 * RATE; // lets the amp model and cab settle before measuring

// The loudest second of a clip plus its run-in: enough to predict the whole clip's
// loudness to within a decibel or two, and quick to render.
export function makeProbe(audio) {
  const size = RATE, step = RATE / 20, blocks = [];
  for (let i = 0; i < audio.length; i += step) {
    let e = 0;
    for (let k = i; k < Math.min(i + step, audio.length); k++) e += audio[k] * audio[k];
    blocks.push(e);
  }
  let best = 0, most = -1;
  for (let i = 0; i === 0 || i + size / step <= blocks.length; i++) {
    const e = blocks.slice(i, i + size / step).reduce((a, b) => a + b, 0);
    if (e > most) { most = e; best = i * step; }
  }
  const probe = new Float32Array(RUN_IN + Math.min(size, audio.length - best));
  const from = Math.max(0, best - RUN_IN);
  probe.set(audio.subarray(from, best + size), RUN_IN - (best - from));
  return probe;
}

// Decibels that bring these settings to TARGET. Leaves the engine on the given state
// with the Output knob at 0, so that knob still works on top.
export function measureLevel(engine, state, probe) {
  engine.set({ ...state, output: 0 });
  engine.prepare();
  const out = new Float32Array(probe.length);
  engine.render(probe, 0, out);
  const l = loudness(out, RUN_IN);
  return Number.isFinite(l) ? Math.min(MAX_BOOST, Math.max(MAX_CUT, TARGET - l)) : 0;
}

// Look-ahead peak limiter. Delays the signal by `delay` samples; below the ceiling it
// changes nothing else.
export class Limiter {
  constructor(size = 96) {
    this.size = size;
    this.delay = size - 1;
    this.line = new Float32Array(size);  // the last `size` samples
    this.need = new Float64Array(size);  // the gain each of them needs
    this.env = new Float64Array(size);   // held gain, averaged below for a smooth ramp
    this.release = 1 - Math.exp(-1 / (0.08 * RATE));
    this.reset();
  }

  reset() {
    this.line.fill(0); this.need.fill(1); this.env.fill(1);
    this.i = 0; this.low = 1; this.age = 0; this.gain = 1; this.sum = this.size; this.open = this.size;
  }

  next(x) {
    const { size, line, need, env, i } = this;
    const a = Math.abs(x), g = a > CEILING ? CEILING / a : 1;
    line[i] = x;
    need[i] = g;
    if (g <= this.low) { this.low = g; this.age = 0; }
    else if (++this.age >= size) { // the lowest gain has left the window: find the next
      this.low = 1;
      for (let k = 1; k <= size; k++) { // oldest to newest
        const v = need[(i + k) % size];
        if (v <= this.low) { this.low = v; this.age = size - k; }
      }
    }
    this.gain = Math.min(this.low, this.gain + (1 - this.gain) * this.release);
    if (this.gain > 0.99999 && this.low === 1) this.gain = 1;
    this.sum += this.gain - env[i];
    env[i] = this.gain;
    this.open = this.gain === 1 ? this.open + 1 : 0;
    if (this.open >= size) this.sum = size; // exactly transparent, and clears rounding drift
    this.i = (i + 1) % size;
    return line[this.i] * (this.sum / size);
  }
}

// Whole-file version, with the delay removed.
export function limit(samples) {
  const limiter = new Limiter(), out = new Float32Array(samples.length);
  for (let i = 0; i < samples.length + limiter.delay; i++) {
    const v = limiter.next(samples[i] ?? 0);
    if (i >= limiter.delay) out[i - limiter.delay] = v;
  }
  return out;
}
