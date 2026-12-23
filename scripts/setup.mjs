// Fetches the pinned build dependencies into .deps/ (not needed to run the site).
import { execFileSync } from 'node:child_process';
import { existsSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const deps = join(resolve(dirname(fileURLToPath(import.meta.url)), '..'), '.deps');
const EMSDK = '7.0.5';
const NAM = '3cde95c354d5ba6da01316cad90b05cfc4855053'; // same commit as the plugin's CMakeLists.txt
const run = (cmd, ...args) => execFileSync(cmd, args, { stdio: 'inherit' });

const nam = join(deps, 'nam');
if (!existsSync(nam)) run('git', 'clone', '--no-checkout', 'https://github.com/sdatkinson/NeuralAmpModelerCore.git', nam);
run('git', '-C', nam, 'checkout', '-q', NAM);
run('git', '-C', nam, 'submodule', 'update', '--init', '--depth', '1', 'Dependencies/eigen');

const emsdk = join(deps, 'emsdk');
if (!existsSync(emsdk)) run('git', 'clone', '--depth', '1', 'https://github.com/emscripten-core/emsdk.git', emsdk);
const python = process.platform === 'win32' ? 'python' : 'python3';
run(python, join(emsdk, 'emsdk.py'), 'install', EMSDK);
run(python, join(emsdk, 'emsdk.py'), 'activate', EMSDK);
