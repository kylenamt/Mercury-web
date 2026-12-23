// Compiles the engine sources in parallel, then links. Shared by the WebAssembly
// build and the native reference build.
import { execFile } from 'node:child_process';
import { mkdirSync, readdirSync } from 'node:fs';
import { availableParallelism } from 'node:os';
import { basename, dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

export const root = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const nam = join(root, '.deps', 'nam');

const run = (cmd, args) => new Promise((ok, fail) =>
  execFile(cmd, args, { maxBuffer: 32 << 20 }, (err, stdout, stderr) =>
    err ? fail(new Error(`${basename(cmd)} failed\n${stderr || err.message}`)) : ok(stdout)));

const cpp = (dir, skip = () => false) =>
  readdirSync(dir).filter((f) => f.endsWith('.cpp') && !skip(f)).map((f) => join(dir, f));

export async function build({ cxx, name, flags, extra = [], link, out }) {
  const obj = join(root, 'build', name);
  mkdirSync(obj, { recursive: true });
  mkdirSync(dirname(out), { recursive: true });
  const sources = [
    join(root, 'engine', 'mercury_web.cpp'),
    ...cpp(join(root, 'engine', 'vendor')),
    ...cpp(join(nam, 'NAM')),
    // As in the plugin: the generic WaveNet only, so weights can be swapped live.
    ...cpp(join(nam, 'NAM', 'wavenet'), (f) => f === 'a2_fast.cpp'),
    ...extra,
  ];
  const include = [join(root, 'engine', 'vendor'), nam, join(nam, 'Dependencies', 'nlohmann'), join(nam, 'Dependencies', 'eigen')]
    .flatMap((d) => ['-I', d]);
  const common = ['-std=c++20', '-DNAM_SAMPLE_FLOAT', '-D_USE_MATH_DEFINES', '-DNDEBUG', ...flags];
  const objects = sources.map((_, i) => join(obj, `${i}.o`));
  const queue = sources.map((src, i) => [src, objects[i]]);
  await Promise.all(Array.from({ length: Math.max(1, Math.min(8, availableParallelism() - 2)) }, async () => {
    for (let job; (job = queue.shift());) await run(cxx, [...common, ...include, '-c', job[0], '-o', job[1]]);
  }));
  await run(cxx, [...common, ...objects, ...link, '-o', out]);
}
