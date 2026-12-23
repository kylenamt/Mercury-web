// Runs the engine off the main thread. Two uses, one file:
//  - live: keeps a short queue of rendered audio ahead of the player (player.js)
//  - export: renders the whole file once and sends it back
import { Engine } from './engine.js';

const CHUNK = 512;
let engine, input, player;
let ahead = 4096;          // frames kept rendered in front of the player (~85 ms)
let playing = false, loop = true;
let pos = 0, generation = 0, sent = 0, consumed = 0;

async function load() {
  const get = async (name, as) => {
    const res = await fetch(new URL(`./models/${name}`, import.meta.url));
    if (!res.ok) throw new Error(`Could not download ${name} (${res.status})`);
    return res[as]();
  };
  const [bundle, knobs, bin, catalogue] = await Promise.all([
    get('bundle.json', 'text'), get('knobs.json', 'text'), get('profiles.bin', 'arrayBuffer'), get('profiles.json', 'json')]);
  engine = await Engine.create({ bundle, knobs, embeddings: new Float32Array(bin), count: catalogue.names.length });
}

function fill() {
  if (!playing || !input) return;
  while (sent - consumed < ahead) {
    if (pos >= input.length) {
      if (!loop) { player.postMessage({ type: 'end', generation }); playing = false; return; }
      pos = 0;
    }
    const n = Math.min(CHUNK, input.length - pos);
    const wet = new Float32Array(n);
    const dry = input.slice(pos, pos + n);
    engine.render(input, pos, wet);
    player.postMessage({ type: 'chunk', generation, pos, wet, dry }, [wet.buffer, dry.buffer]);
    pos += n;
    sent += n;
  }
}

function onPlayer({ data }) {
  if (data.generation !== generation) return;
  consumed = data.consumed;
  if (data.starved) ahead = Math.min(ahead * 2, 32768); // slow machine: trade response for steadiness
  fill();
}

async function exportFile({ state, cab, audio }) {
  await load();
  engine.set(state);
  engine.setCab(cab);
  engine.prepare();
  const out = new Float32Array(audio.length);
  const step = 48000;
  for (let i = 0; i < out.length; i += step) {
    engine.render(audio, i, out.subarray(i, Math.min(i + step, out.length)));
    postMessage({ type: 'progress', value: Math.min(1, (i + step) / out.length) });
  }
  postMessage({ type: 'done', audio: out }, [out.buffer]);
}

const handlers = {
  async init(d) {
    player = d.port;
    player.onmessage = onPlayer;
    await load();
    postMessage({ type: 'ready' });
  },
  set(d) {
    engine.set(d.state);
    postMessage({ type: 'knobs', progress: engine.progress() });
  },
  cab(d) { postMessage({ type: 'cab', id: d.id, ok: engine.setCab(d.samples) }); },
  audio(d) { input = d.samples; pos = 0; },
  loop(d) { loop = d.on; },
  play(d) {
    generation = d.generation;
    pos = Math.min(d.pos, Math.max(0, (input?.length ?? 1) - 1));
    sent = consumed = 0;
    playing = true;
    engine.prepare();
    fill();
  },
  stop() { playing = false; },
  export: exportFile,
};

onmessage = async ({ data }) => {
  try { await handlers[data.type](data); }
  catch (e) { postMessage({ type: 'error', message: e.message ?? String(e) }); }
};
