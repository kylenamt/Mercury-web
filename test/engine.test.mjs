import assert from 'node:assert/strict';
import { test } from 'node:test';
import { defaultState } from '../public/engine.js';
import { sampleRiff, syntheticCab } from '../public/samples.js';
import { catalogue, files, newEngine, profile } from './load.mjs';
import { Engine } from '../public/engine.js';
import { CEILING, Limiter, TARGET, limit, loudness, makeProbe, measureLevel, toGain } from '../public/level.js';

const clean = profile('64 Princeton Clean - Vol 4, Tone 4'), lead = profile('CH2 - high gain');
const input = sampleRiff().subarray(0, 48000);
const state = (change = {}) => ({ ...defaultState(), corners: [clean, -1, lead, -1], x: 0, y: 0.5, ...change });
const engine = await newEngine();
const render = (s, cab = null, audio = input) => {
  engine.set(s);
  engine.setCab(cab);
  engine.prepare();
  const out = new Float32Array(audio.length);
  engine.render(audio, 0, out);
  return out;
};
const rms = (a) => Math.sqrt(a.reduce((s, v) => s + v * v, 0) / a.length);
const diff = (a, b) => rms(a.map((v, i) => v - b[i])) / rms(b);

test('the catalogue is complete and unmangled', () => {
  assert.equal(catalogue.names.length, 760);
  assert.equal(files.embeddings.length, 760 * catalogue.dim);
  assert.ok(files.embeddings.every(Number.isFinite));
});

test('output is finite, audible and repeatable', () => {
  const a = render(state());
  assert.ok(a.every(Number.isFinite));
  assert.ok(rms(a) > 1e-3);
  assert.deepEqual(render(state()), a);
});

test('the pad, the corners, the core knobs, the EQ and the cab all change the sound', () => {
  const base = render(state());
  assert.ok(diff(render(state({ y: 0 })), base) > 0.05);
  assert.ok(diff(render(state({ corners: [lead, -1, lead, -1] })), base) > 0.05);
  assert.ok(diff(render(state({ core: [0.2, 0, 0, 0] })), base) > 0.05);
  assert.ok(diff(render(state({ stage: 'eq', eq: [0, 0, 9, 0] })), base) > 0.05);
  assert.ok(diff(render(state(), syntheticCab()), base) > 0.05);
});

test('only the selected tone stage is applied', () => {
  const base = render(state());
  assert.ok(diff(render(state({ eq: [9, 9, 9, 9] })), base) < 1e-6);
  assert.ok(diff(render(state({ stage: 'eq', core: [0.3, 0.3, 0.3, 0.3] })), base) < 1e-6);
});

test('switching the cab off bypasses it', () => {
  assert.ok(diff(render(state({ cabOn: false }), syntheticCab()), render(state())) < 1e-6);
});

test('a high-gain amp reads higher on Drive than a clean one', () => {
  engine.set(state({ y: 0 }));
  const [low] = engine.progress();
  engine.set(state({ y: 1 }));
  assert.ok(engine.progress()[0] > low + 0.05);
});

test('splitting the render into pieces does not change it', () => {
  const whole = render(state(), syntheticCab());
  engine.prepare();
  const parts = new Float32Array(input.length);
  for (let i = 0; i < parts.length; i += 512) engine.render(input, i, parts.subarray(i, Math.min(i + 512, parts.length)));
  assert.ok(diff(parts, whole) < 1e-6);
});

test('bad input is reported, not played', async () => {
  assert.equal(engine.setCab(new Float32Array(100)), false);
  await assert.rejects(Engine.create({ ...files, bundle: '{}' }), /./);
});

test('loudness matches the BS.1770 reference tone and ignores pauses', () => {
  const tone = Float32Array.from({ length: 96000 }, (_, i) => Math.sin((2 * Math.PI * 997 * i) / 48000));
  assert.ok(Math.abs(loudness(tone) + 3.01) < 0.05); // full-scale sine, one channel
  const paused = new Float32Array(480000);
  paused.set(tone);
  assert.ok(Math.abs(loudness(paused) - loudness(tone)) < 1);
  assert.equal(loudness(new Float32Array(48000)), -Infinity);
});

test('auto level brings different amps to the same loudness', () => {
  const probe = makeProbe(input);
  engine.setCab(null);
  for (const amp of [clean, lead]) {
    const s = state({ corners: [amp, -1, -1, -1], y: 0 });
    const gain = toGain(measureLevel(engine, s, probe));
    assert.ok(Math.abs(loudness(render(s).map((v) => v * gain)) - TARGET) < 1.5);
  }
  assert.equal(measureLevel(engine, state(), new Float32Array(20000)) <= 18, true);
  assert.equal(makeProbe(new Float32Array(10)).length, 7210);
});

test('the limiter holds the ceiling and leaves quieter audio alone', () => {
  let seed = 1;
  const noise = Float32Array.from({ length: 48000 }, (_, i) => {
    seed = (seed * 1664525 + 1013904223) >>> 0;
    return (seed / 2147483648 - 1) * (i % 9000 < 3000 ? 6 : 0.5);
  });
  assert.ok(limit(noise).every((v) => Math.abs(v) <= CEILING + 1e-6));
  const quiet = noise.map((v) => v * 0.1);
  assert.deepEqual(limit(quiet), quiet);
  const l = new Limiter(); // transparent again once a peak has passed
  l.next(5);
  for (let i = 0; i < 96000; i++) l.next(0.1);
  assert.equal(l.next(0.1), Math.fround(0.1));
});
