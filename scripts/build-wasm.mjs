// Builds public/wasm/mercury.{js,wasm}. Run `npm run setup` once first.
import { statSync } from 'node:fs';
import { join } from 'node:path';
import { build, root } from './toolchain.mjs';

const exe = process.platform === 'win32' ? '.exe' : '';
const out = join(root, 'public', 'wasm', 'mercury.js');
await build({
  cxx: join(root, '.deps', 'emsdk', 'upstream', 'emscripten', `em++${exe}`),
  name: 'wasm',
  // -msse4.1 is what turns on Eigen's vectorised kernels; Emscripten maps them to WebAssembly SIMD.
  flags: ['-O3', '-msimd128', '-msse4.1', '-fwasm-exceptions', ...(process.env.EXTRA?.split(' ') ?? [])],
  link: [
    '-sMODULARIZE', '-sEXPORT_ES6', '-sENVIRONMENT=worker,node', '-sALLOW_MEMORY_GROWTH',
    '-sINITIAL_MEMORY=64MB', '-sSTACK_SIZE=1MB', '-sEXPORTED_FUNCTIONS=_malloc,_free',
    '-sEXPORTED_RUNTIME_METHODS=HEAPF32,UTF8ToString,stringToNewUTF8',
  ],
  out,
});
console.log(`Built ${out} (${Math.round(statSync(out.replace('.js', '.wasm')).size / 1024)} KB wasm)`);
