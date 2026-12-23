import { makeProbe, toGain } from './level.js';

// Decoding, live playback and export. Knows nothing about the page.
export const RATE = 48000;
export const MAX_MINUTES = 10;

// The browser decodes and resamples to 48 kHz in one go.
async function decode(file) {
  try {
    return await new OfflineAudioContext(1, 1, RATE).decodeAudioData(await file.arrayBuffer());
  } catch {
    throw new Error(`Your browser could not read ${file.name}. Try a WAV, MP3 or FLAC file.`);
  }
}

export async function decodeAudio(file) {
  const b = await decode(file);
  if (b.duration > MAX_MINUTES * 60) throw new Error(`That file is longer than ${MAX_MINUTES} minutes. Trim it and try again.`);
  const mono = b.getChannelData(0).slice();
  for (let c = 1; c < b.numberOfChannels; c++) b.getChannelData(c).forEach((v, i) => { mono[i] += v; });
  if (b.numberOfChannels > 1) for (let i = 0; i < mono.length; i++) mono[i] /= b.numberOfChannels;
  return mono;
}

// First channel only, as in the plugin: summing mic positions comb-filters them.
export const decodeIr = async (file) => (await decode(file)).getChannelData(0).slice(0, 2 * RATE);

export class Live extends EventTarget {
  #worker = new Worker(new URL('./worker.js', import.meta.url), { type: 'module' });
  #channel = new MessageChannel();
  #generation = 0;
  #cabId = 0;
  #cabs = new Map();
  #mix = 1;
  #leveler = new Worker(new URL('./level-worker.js', import.meta.url), { type: 'module' });
  #db = 0;
  #autoLevel = true;
  playing = false;

  constructor() {
    super();
    this.ready = new Promise((ok, fail) => {
      this.#worker.onmessage = ({ data }) => {
        if (data.type === 'ready') ok();
        else if (data.type === 'cab') { this.#cabs.get(data.id)?.(data.ok); this.#cabs.delete(data.id); }
        else {
          if (data.type === 'error') fail(new Error(data.message));
          this.#emit(data);
        }
      };
      this.#worker.onerror = (e) => fail(new Error(e.message || 'The audio engine could not start in this browser.'));
    });
    // Settles on the first measurement. If measuring fails, playback goes on without it.
    this.levelled = new Promise((ok) => {
      this.#leveler.onmessage = ({ data }) => {
        ok();
        if (data.type === 'level') { this.#db = data.db; this.#sendLevel(); this.#emit(data); }
        else console.warn('Auto level:', data.message);
      };
      this.#leveler.onerror = () => ok();
    });
    this.#worker.postMessage({ type: 'init', port: this.#channel.port1 }, [this.#channel.port1]);
  }

  #emit(detail) { this.dispatchEvent(new CustomEvent(detail.type, { detail })); }

  set(state) {
    this.#worker.postMessage({ type: 'set', state });
    this.#leveler.postMessage({ type: 'set', state });
  }
  setAudio(samples) {
    this.#worker.postMessage({ type: 'audio', samples });
    this.#leveler.postMessage({ type: 'audio', probe: makeProbe(samples) });
  }
  setLoop(on) { this.#worker.postMessage({ type: 'loop', on }); }
  setCab(samples) {
    const id = ++this.#cabId;
    this.#worker.postMessage({ type: 'cab', id, samples });
    this.#leveler.postMessage({ type: 'cab', samples });
    return new Promise((ok) => this.#cabs.set(id, ok));
  }
  setMix(value) { this.#mix = value; this.node?.port.postMessage({ type: 'mix', value }); }

  setAutoLevel(on) { this.#autoLevel = on; this.#sendLevel(); }
  #sendLevel() { this.node?.port.postMessage({ type: 'level', value: this.#autoLevel ? toGain(this.#db) : 1 }); }

  // Browsers only allow sound after a click, so the audio context starts here.
  async #start() {
    this.ctx = new AudioContext({ sampleRate: RATE });
    await this.ctx.audioWorklet.addModule(new URL('./player.js', import.meta.url));
    this.node = new AudioWorkletNode(this.ctx, 'mercury-player', { numberOfInputs: 0, outputChannelCount: [2] });
    this.node.port.postMessage({ type: 'worker', port: this.#channel.port2 }, [this.#channel.port2]);
    this.node.port.onmessage = ({ data }) => { 
      if (data.starved) this.#leveler.postMessage({ type: 'busy' });
      if (data.generation === this.#generation) this.#emit(data);
    };
    this.node.connect(this.ctx.destination);
    this.setMix(this.#mix);
    this.#sendLevel();
  }

  async play(pos) {
    this.playing = true;
    await (this.starting ??= this.#start());
    await this.ctx.resume();
    if (!this.playing) return this.ctx.suspend();
    const generation = ++this.#generation;
    this.node.port.postMessage({ type: 'reset', generation });
    this.#worker.postMessage({ type: 'play', pos, generation });
  }

  pause() {
    this.playing = false;
    this.#worker.postMessage({ type: 'stop' });
    this.ctx?.suspend();
  }
}

// Renders in a second worker, so playback carries on meanwhile.
export function renderFile(job, onProgress) {
  const worker = new Worker(new URL('./worker.js', import.meta.url), { type: 'module' });
  return new Promise((ok, fail) => {
    worker.onmessage = ({ data }) => {
      if (data.type === 'progress') onProgress(data.value);
      if (data.type === 'done') ok(data.audio);
      if (data.type === 'error') fail(new Error(data.message));
    };
    worker.onerror = (e) => fail(new Error(e.message || 'Rendering failed.'));
    worker.postMessage({ type: 'export', ...job });
  }).finally(() => worker.terminate());
}

// 24-bit mono WAV. Turned down only if it would clip; returns the gain used in dB.
export function encodeWav(samples) {
  let peak = 0;
  for (const v of samples) peak = Math.max(peak, Math.abs(v));
  const gain = peak > 0.999 ? 0.999 / peak : 1;
  const bytes = samples.length * 3;
  const view = new DataView(new ArrayBuffer(44 + bytes + (bytes & 1)));
  const text = (at, s) => [...s].forEach((c, i) => view.setUint8(at + i, c.charCodeAt(0)));
  text(0, 'RIFF'); view.setUint32(4, view.byteLength - 8, true); text(8, 'WAVEfmt ');
  view.setUint32(16, 16, true); view.setUint16(20, 1, true); view.setUint16(22, 1, true);
  view.setUint32(24, RATE, true); view.setUint32(28, RATE * 3, true);
  view.setUint16(32, 3, true); view.setUint16(34, 24, true);
  text(36, 'data'); view.setUint32(40, bytes, true);
  samples.forEach((v, i) => {
    const n = Math.round(v * gain * 8388607);
    view.setInt16(44 + i * 3, n & 0xffff, true);
    view.setInt8(46 + i * 3, n >> 16);
  });
  return { blob: new Blob([view], { type: 'audio/wav' }), gainDb: 20 * Math.log10(gain) };
}
