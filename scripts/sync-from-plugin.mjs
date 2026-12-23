// Copies the JUCE-free DSP and the Delta A2 v2 model out of the plugin repo.
//   node scripts/sync-from-plugin.mjs [path-to-plugin-repo] [git-ref]
// Reads committed files only, so engine/vendor/SOURCE.json names exactly what is here.
import { execFileSync } from 'node:child_process';
import { mkdirSync, rmSync, writeFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const root = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const plugin = resolve(process.argv[2] ?? join(root, '..', 'AllAmpsOnMePlugin'));
const ref = process.argv[3] ?? 'HEAD';
const git = (...args) => execFileSync('git', ['-C', plugin, ...args], { maxBuffer: 64 << 20 });
const show = (path) => git('show', `${ref}:${path}`);

const vendor = join(root, 'engine', 'vendor');
rmSync(vendor, { recursive: true, force: true });
mkdirSync(vendor, { recursive: true });

const files = git('ls-tree', '-r', '--name-only', ref, 'projects/Mercury/dsp').toString().trim().split('\n')
  .concat(['Biquad.h', 'Biquad.cpp', 'ParametricEQ.h', 'ParametricEQ.cpp'].map((f) => `projects/DSP/${f}`));
for (const f of files) writeFileSync(join(vendor, f.split('/').pop()), show(f));

const run = 'delta_a2_tanh_r32_512_v2';
const src = `projects/Mercury/assets/delta_a2_v2/${run}`;
const models = join(root, 'public', 'models');
mkdirSync(models, { recursive: true });
writeFileSync(join(models, 'bundle.json'), show(`${src}_bundle.json`));
writeFileSync(join(models, 'knobs.json'), show(`${src}_knobs.json`));

// The catalogue as JSON text is 8.7 MB. Ship the embeddings as raw float32 (the
// precision the plugin keeps) with the names beside them, in the plugin's order.
const bundle = JSON.parse(show(`${src}_bundle.json`));
const profiles = JSON.parse(show(`${src}_profiles.json`))
  .filter((p) => p.run === bundle.run.sha8 && p.embedding.length === bundle.arch.embedding_dim)
  .sort((a, b) => a.name.localeCompare(b.name, 'en', { sensitivity: 'base' }));
writeFileSync(join(models, 'profiles.bin'), Buffer.from(Float32Array.from(profiles.flatMap((p) => p.embedding)).buffer));
writeFileSync(join(models, 'profiles.json'),
  JSON.stringify({ run: bundle.run.sha8, dim: bundle.arch.embedding_dim, names: profiles.map((p) => p.name) }));

const commit = git('rev-parse', ref).toString().trim();
writeFileSync(join(vendor, 'SOURCE.json'),
  JSON.stringify({ repository: 'https://github.com/kylenamt/AllAmpsOnMePlugin', commit, model: run }, null, 2) + '\n');
console.log(`Synced ${files.length} source files and ${profiles.length} profiles from ${commit.slice(0, 7)}`);
