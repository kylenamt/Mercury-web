import { readFileSync } from 'node:fs';
import { Engine } from '../public/engine.js';

const file = (f) => readFileSync(new URL(`../public/models/${f}`, import.meta.url));
export const catalogue = JSON.parse(file('profiles.json'));
const bin = file('profiles.bin');
export const files = {
  bundle: file('bundle.json').toString(),
  knobs: file('knobs.json').toString(),
  embeddings: new Float32Array(bin.buffer.slice(bin.byteOffset, bin.byteOffset + bin.byteLength)),
  count: catalogue.names.length,
};
export const newEngine = () => Engine.create(files);
export const profile = (name) => {
  const i = catalogue.names.findIndex((n) => n.includes(name));
  if (i < 0) throw new Error(`no profile matches ${name}`);
  return i;
};
