// Renders the sample riff through the WebAssembly engine and a native build of the
// same sources, and compares them. Needs g++ on PATH and `npm run setup`.
import { execFileSync } from 'node:child_process';
import { readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { defaultState } from '../public/engine.js';
import { sampleRiff, syntheticCab } from '../public/samples.js';
import { newEngine, profile } from '../test/load.mjs';
import { build, root } from './toolchain.mjs';

const dir = join(root, 'build');
const exe = join(dir, 'native.exe');
await build({
  cxx: 'g++', name: 'native', flags: ['-O3', '-march=x86-64-v2'],
  extra: [join(root, 'engine', 'native_main.cpp')], link: ['-static'], out: exe,
});

const input = sampleRiff();
const cab = syntheticCab();
const f32 = (name, a) => { const p = join(dir, name); writeFileSync(p, Buffer.from(a.buffer)); return p; };
const inPath = f32('in.f32', input), cabPath = f32('cab.f32', cab);
const clean = profile('64 Princeton Clean - Vol 4, Tone 4'), lead = profile('CH2 - high gain');
const corners = [clean, profile('JCM800 Lo P6 B8 M4 T7 G10'), lead, profile('Evil Twin G10 T7.5 B7.5 M3')];

const cases = {
  'single clean amp, no cab': { corners: [clean, -1, -1, -1], x: 0, y: 0, cab: false },
  'single high-gain amp + cab': { corners: [-1, -1, lead, -1], x: 0, y: 1, cab: true },
  'linear blend + EQ + cab': { corners, slerp: false, stage: 'eq', eq: [3, -4, 2, 5], x: 0.3, y: 0.7, cab: true },
  'spherical blend + core knobs + cab': { corners, x: 0.5, y: 0.75, core: [0.1, -0.05, 0.1, 0.05], cab: true },
};
const engine = await newEngine();
let ok = true;
for (const [name, { cab: useCab, ...change }] of Object.entries(cases)) {
  const s = { ...defaultState(), ...change };
  engine.set(s);
  engine.setCab(useCab ? cab : null);
  engine.prepare();
  const out = new Float32Array(input.length);
  const t0 = performance.now();
  engine.render(input, 0, out);
  const wasm = (performance.now() - t0) / 1000;
  const args = [join(root, 'public', 'models'), inPath, join(dir, 'out.f32'), useCab ? cabPath : '-',
    ...s.corners, s.x, s.y, +s.slerp, +(s.stage === 'core'), ...s.core, ...s.eq].map(String);
  const native = +execFileSync(exe, args).toString();
  const b = readFileSync(join(dir, 'out.f32'));
  const ref = new Float32Array(b.buffer.slice(b.byteOffset, b.byteOffset + b.byteLength));
  let err = 0, sig = 0, peak = 0;
  ref.forEach((r, i) => { err += (r - out[i]) ** 2; sig += r * r; peak = Math.max(peak, Math.abs(r)); });
  const db = 10 * Math.log10(err / sig);
  const pass = sig > 0 && db < -80;
  ok &&= pass;
  const sec = input.length / 48000;
  console.log(`${pass ? 'ok  ' : 'FAIL'} ${name}: difference ${db.toFixed(1)} dB, peak ${peak.toFixed(2)}, `
    + `speed wasm ${(sec / wasm).toFixed(1)}x / native ${(sec / native).toFixed(1)}x real time`);
}
process.exit(ok ? 0 : 1);
