// Thin JavaScript face of the WebAssembly engine. Runs in the worker and in Node tests.
import createModule from './wasm/mercury.js';

export const RATE = 48000;

// Everything that shapes the sound. Corners are catalogue indices in the engine's
// order: 0 bottom-left, 1 bottom-right, 2 top-left, 3 top-right (-1 = empty).
export const defaultState = () => ({
  corners: [-1, -1, -1, -1],
  x: 0.5, y: 0.5, smooth: 18, slerp: true,
  stage: 'core', core: [0, 0, 0, 0], eq: [0, 0, 0, 0],
  input: 0, output: 0, cabOn: true,
});

// Downloads the model and starts an engine; for the workers.
export async function loadEngine() {
  const get = async (name, as) => {
    const res = await fetch(new URL(`./models/${name}`, import.meta.url));
    if (!res.ok) throw new Error(`Could not download ${name} (${res.status})`);
    return res[as]();
  };
  const [bundle, knobs, bin, catalogue] = await Promise.all([
    get('bundle.json', 'text'), get('knobs.json', 'text'), get('profiles.bin', 'arrayBuffer'), get('profiles.json', 'json')]);
  return Engine.create({ bundle, knobs, embeddings: new Float32Array(bin), count: catalogue.names.length });
}

export class Engine {
  // files: { bundle: string, knobs: string, embeddings: Float32Array, count: number }
  static async create(files) {
    const m = await createModule();
    const engine = new Engine(m);
    const bundle = m.stringToNewUTF8(files.bundle);
    const knobs = m.stringToNewUTF8(files.knobs);
    const emb = m._malloc(files.embeddings.byteLength);
    m.HEAPF32.set(files.embeddings, emb >> 2);
    const n = m._mercury_load(bundle, knobs, emb, files.count);
    m._free(bundle); m._free(knobs); m._free(emb);
    if (n < 0) throw new Error(m.UTF8ToString(m._mercury_error()));
    return engine;
  }

  constructor(m) {
    this.m = m;
    this.block = m._mercury_block_size();
    this.buf = m._malloc(this.block * 4);
    this.args = m._malloc(8 * 4);
  }

  set(state) {
    const { m, args } = this;
    state.corners.forEach((p, i) => m._mercury_corner(i, p));
    m._mercury_params(state.input, state.output, state.x, state.y, state.smooth, +state.slerp, +state.cabOn);
    m.HEAPF32.set([...state.core, ...state.eq], args >> 2);
    m._mercury_tone(+(state.stage === 'core'), args, args + 16);
  }

  // Where the blend sits on Drive / Bass / Mid / Treble before any offset, 0..1.
  progress() {
    this.m._mercury_progress(this.args);
    return Array.from(this.m.HEAPF32.subarray(this.args >> 2, (this.args >> 2) + 4));
  }

  // samples: mono 48 kHz Float32Array, or null for no cab. False if it is silent.
  setCab(samples) {
    const { m } = this;
    if (!samples) return m._mercury_cab(0, 0) === 0;
    const p = m._malloc(samples.length * 4);
    m.HEAPF32.set(samples, p >> 2);
    const taps = m._mercury_cab(p, samples.length);
    m._free(p);
    return taps > 0;
  }

  // Clears history and jumps all smoothing to its target.
  prepare() {
    if (this.m._mercury_prepare() !== 0) throw new Error(this.m.UTF8ToString(this.m._mercury_error()));
  }

  // Renders input[from, from + out.length) into out; reads past the end are silence.
  render(input, from, out) {
    const { m, buf, block } = this;
    for (let i = 0; i < out.length; i += block) {
      const n = Math.min(block, out.length - i);
      const heap = m.HEAPF32.subarray(buf >> 2, (buf >> 2) + n);
      heap.fill(0);
      heap.set(input.subarray(Math.min(from + i, input.length), Math.min(from + i + n, input.length)));
      m._mercury_process(buf, n);
      out.set(m.HEAPF32.subarray(buf >> 2, (buf >> 2) + n), i); // memory may have grown: re-view
    }
  }
}
