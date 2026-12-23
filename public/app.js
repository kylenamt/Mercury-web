import { Live, RATE, decodeAudio, decodeIr, encodeWav, renderFile } from './audio.js';
import { CORNERS, Knob, Pad, fitCanvas, weights } from './controls.js';
import { CEILING } from './level.js';
import { sampleRiff, syntheticCab } from './samples.js';

const $ = (id) => document.getElementById(id);

// Core knob positions the engine allows, in progress units (Knobs::min/maxProgress).
const CORE_MIN = 0.2, CORE_SPAN = 0.6;
const START = ['64 Princeton Sweet Spot - Vol 7, Tone 4', 'EvH - 5150 III (50W 6L6) - CH2 - high gain',
  'JCM800 Lo P6 B8 M4 T7 G10', 'Fender 94 Evil Twin G10 T7.5 B7.5 M3 V3 P7'];

const state = {
  corners: [-1, -1, -1, -1], x: 0.5, y: 0.75, smooth: 18, slerp: true,
  stage: 'core', core: [0, 0, 0, 0], eq: [0, 0, 0, 0], input: 0, output: 0, cabOn: true,
};
let names = [], audio, fileName = '', cab, pos = 0, exporting = false, ready = false;
let progress = [0.5, 0.5, 0.5, 0.5];
const live = new Live();

function say(text) { $('message').textContent = text ?? ''; $('message').hidden = !text; }
const attempt = async (fn) => { try { say(); await fn(); } catch (e) { say(e.message); } };

// ---- engine state -------------------------------------------------------
let queued = false;
function changed() { // at most one update per frame, however fast the drag
  if (queued) return;
  queued = true;
  requestAnimationFrame(() => {
    queued = false;
    if (ready) live.set(state);
    drawCorners();
    drawKnobs();
  });
}

// ---- pad and corners ----------------------------------------------------
const pad = new Pad($('pad'), (x, y) => { state.x = x; state.y = y; changed(); });
pad.y = state.y;

const cards = CORNERS.map(({ id, colour }, i) => {
  const el = document.createElement('div');
  el.className = 'card corner';
  el.style.setProperty('--c', `rgb(${colour})`);
  el.innerHTML = `<span class="id">${id}</span><span class="pct"></span><button class="clear" aria-label="Clear ${id}">✕</button>`
    + '<button class="name"></button><span class="bar"><b></b></span>';
  el.querySelector('.clear').onclick = () => { state.corners[i] = -1; changed(); };
  el.querySelector('.name').onclick = () => openLibrary(i);
  return el;
});
$('corners').append(...[2, 3, 0, 1].map((i) => cards[i]));

function drawCorners() {
  const w = weights(state.x, state.y).map((v, i) => (state.corners[i] < 0 ? 0 : v));
  const sum = w.reduce((a, b) => a + b, 0);
  const share = w.map((v) => (sum > 1e-12 ? v / sum : 0));
  cards.forEach((el, i) => {
    const used = state.corners[i] >= 0;
    const name = used ? names[state.corners[i]] : 'Choose an amp…';
    el.querySelector('.name').textContent = name;
    el.querySelector('.name').title = name;
    el.querySelector('.clear').hidden = !used;
    el.querySelector('.pct').textContent = used ? `${Math.round(share[i] * 100)}%` : '';
    el.querySelector('.bar b').style.width = `${Math.min(100, Math.max(0, share[i] * 100))}%`;
    el.classList.toggle('lead', used && share[i] === Math.max(...share));
  });
}

// ---- amp library ----------------------------------------------------------
let choosing = 0;
function openLibrary(corner) {
  choosing = corner;
  $('libraryTitle').textContent = `Amp for ${CORNERS[corner].id}`;
  $('search').value = '';
  listAmps();
  $('library').showModal();
  $('search').focus();
  $('list').querySelector('[aria-current]')?.scrollIntoView({ block: 'center' });
}

function listAmps() {
  const words = $('search').value.toLowerCase().split(/\s+/).filter(Boolean);
  const items = [];
  let last;
  names.forEach((name, i) => {
    if (!words.every((w) => name.toLowerCase().includes(w))) return;
    const [group, ...rest] = name.split(' — ');
    if (group !== last) {
      items.push(Object.assign(document.createElement('li'), { className: 'group', textContent: group }));
      last = group;
    }
    const li = document.createElement('li');
    const b = Object.assign(document.createElement('button'), { textContent: rest.join(' — ') || group });
    if (state.corners[choosing] === i) b.setAttribute('aria-current', 'true');
    b.onclick = () => { state.corners[choosing] = i; $('library').close(); changed(); };
    li.append(b);
    items.push(li);
  });
  if (!items.length) items.push(Object.assign(document.createElement('li'), { className: 'group', textContent: 'No amps match.' }));
  $('list').replaceChildren(...items);
}
$('search').oninput = listAmps;
$('search').onkeydown = (e) => { if (e.key === 'Enter') { e.preventDefault(); $('list').querySelector('button')?.click(); } };
$('library').onclick = (e) => { if (e.target === $('library')) $('library').close(); };

// ---- knobs ----------------------------------------------------------------
const db = (v) => `${v.toFixed(1)} dB`;
const gainKnob = (label, key) => new Knob({
  label, min: -24, max: 24, step: 0.5, format: db,
  onInput: (v) => { state[key] = v; changed(); }, onReset: () => { state[key] = 0; changed(); },
});
const input = gainKnob('Input', 'input'), output = gainKnob('Output', 'output');
const eq = ['Bass', 'Mid', 'Treble', 'Presence'].map((label, i) => new Knob({
  label, min: -12, max: 12, step: 1, format: db,
  onInput: (v) => { state.eq[i] = v; changed(); }, onReset: () => { state.eq[i] = 0; changed(); },
}));
// A core dial shows where the tone sits; the state holds the offset from there.
const core = ['Drive', 'Bass', 'Mid', 'Treble'].map((label, i) => new Knob({
  label, min: 0, max: 10, step: 0.1, format: (v) => v.toFixed(1),
  onInput: (v) => { state.core[i] = CORE_MIN + (v / 10) * CORE_SPAN - progress[i]; changed(); },
  onReset: () => { state.core[i] = 0; changed(); },
}));
$('knobs').prepend(input.el, ...eq.map((k) => k.el), ...core.map((k) => k.el));
$('knobs').append(output.el);

function drawKnobs() {
  const useCore = state.stage === 'core';
  input.show(state.input);
  output.show(state.output);
  eq.forEach((k, i) => { k.el.hidden = useCore; k.show(state.eq[i]); });
  core.forEach((k, i) => {
    k.el.hidden = !useCore;
    if (!k.turning) k.show(Math.min(10, Math.max(0, ((progress[i] + state.core[i] - CORE_MIN) / CORE_SPAN) * 10)));
  });
  $('reset').disabled = state[state.stage].every((v) => v === 0);
}
$('stage').onchange = (e) => { state.stage = e.target.checked ? 'core' : 'eq'; changed(); };
$('reset').onclick = () => { state[state.stage].fill(0); changed(); };

$('range').oninput = (e) => {
  pad.r = +e.target.value;
  $('rangeOut').textContent = `±${pad.r.toFixed(2)}`;
  pad.move(pad.x, pad.y); // bring the dot back inside a smaller field
  pad.draw();
};
$('smooth').oninput = (e) => { state.smooth = +e.target.value; $('smoothOut').textContent = `${state.smooth} ms`; changed(); };
$('slerp').onchange = (e) => { state.slerp = e.target.checked; changed(); };
$('range').oninput({ target: $('range') });
$('smoothOut').textContent = '18 ms';

// ---- cabinet --------------------------------------------------------------
const DEFAULT_CAB = {
  file: '_Marshall JCM 800 lead _1960 - 4x12 - 1985 - G12T-75 + Jbl 2130 Airsong.wav',
  name: 'Marshall JCM 800 Lead 1960 4x12, G12T-75 + JBL 2130 (Airsong)',
};
// The synthetic speaker stands in only if the file cannot be loaded.
const defaultCab = (async () => {
  try {
    const res = await fetch(`audio/${encodeURIComponent(DEFAULT_CAB.file)}`);
    if (!res.ok) throw new Error('Could not download the default cab.');
    return { samples: await decodeIr(await res.blob()), name: DEFAULT_CAB.name };
  } catch { return { samples: syntheticCab(), name: 'Synthetic speaker (not a real cab)' }; }
})();
$('cabName').textContent = 'Loading cab…';
async function useCab(samples, name) {
  if (!(await live.setCab(samples))) {
    if (cab) await live.setCab(cab);
    throw new Error('That impulse response is silent, so the previous one was kept.');
  }
  cab = samples;
  $('cabName').textContent = name;
  $('cabDefault').hidden = samples === (await defaultCab).samples;
}
$('ir').onchange = (e) => attempt(async () => {
  const [file] = e.target.files;
  e.target.value = '';
  if (file) await useCab(await decodeIr(file), file.name);
});
$('cabDefault').onclick = () => attempt(async () => { const d = await defaultCab; await useCab(d.samples, d.name); });
$('cabOn').onchange = (e) => { state.cabOn = e.target.checked; changed(); };

// ---- source and transport ---------------------------------------------------
let bars = [];
function setAudio(samples, name) {
  if (!samples.length) throw new Error('That file has no audio in it.');
  if (live.playing) togglePlay();
  audio = samples; fileName = name; pos = 0;
  $('fileName').textContent = name;
  const n = 400, size = samples.length / n;
  bars = Array.from({ length: n }, (_, i) => {
    let p = 0;
    for (let k = Math.floor(i * size); k < (i + 1) * size && k < samples.length; k++) p = Math.max(p, Math.abs(samples[k]));
    return p;
  });
  live.setAudio(samples);
  drawWave();
}

const clock = (n) => { const s = Math.floor(n / RATE); return `${Math.floor(s / 60)}:${String(s % 60).padStart(2, '0')}`; };
function drawWave() {
  if (!audio) return;
  const { g, w, h } = fitCanvas($('wave'));
  const top = Math.max(...bars, 1e-6), at = pos / audio.length;
  bars.forEach((p, i) => {
    g.fillStyle = i / bars.length < at ? '#2fbfc9' : '#4a575a';
    const bh = Math.max(1, (p / top) * (h - 10));
    g.fillRect((i / bars.length) * w, (h - bh) / 2, Math.max(1, w / bars.length - 0.6), bh);
  });
  g.fillStyle = '#dbe3e5';
  g.fillRect(at * w, 0, 1.5, h);
  $('time').textContent = `${clock(pos)} / ${clock(audio.length)}`;
  $('wave').setAttribute('aria-valuemax', Math.round(audio.length / RATE));
  $('wave').setAttribute('aria-valuenow', Math.round(pos / RATE));
}
new ResizeObserver(drawWave).observe($('wave'));

function showPlaying() {
  $('play').textContent = live.playing ? 'Pause' : 'Play';
  if (!live.playing) $('meter').style.transform = 'scaleX(0)';
}
function togglePlay() {
  if (live.playing) live.pause();
  else attempt(() => live.play(pos >= audio.length ? 0 : pos));
  showPlaying();
}
$('play').onclick = togglePlay;
function seek(to) {
  pos = Math.min(audio.length - 1, Math.max(0, Math.round(to)));
  drawWave();
  if (live.playing) attempt(() => live.play(pos));
}
$('wave').onclick = (e) => audio && seek((e.offsetX / $('wave').clientWidth) * audio.length);
$('wave').onkeydown = (e) => {
  const d = { ArrowRight: 1, ArrowLeft: -1 }[e.key];
  if (d && audio) { e.preventDefault(); seek(pos + d * RATE); }
};
addEventListener('keydown', (e) => {
  if (e.code === 'Space' && !e.target.closest('button, input, dialog, label') && ready) { e.preventDefault(); togglePlay(); }
});
$('loop').onchange = (e) => live.setLoop(e.target.checked);
$('amp').onchange = (e) => live.setMix(e.target.checked ? 1 : 0);

$('autoLevel').onchange = (e) => live.setAutoLevel(e.target.checked);
live.addEventListener('level', ({ detail }) => {
  $('levelLabel').title = `Evens out the volume between amps. Now ${detail.db > 0 ? '+' : ''}${detail.db.toFixed(1)} dB.`;
});

let starvedAt = [];
live.addEventListener('meter', ({ detail }) => {
  if (!live.playing) return;
  pos = detail.pos;
  drawWave();
  const level = Math.max(0, 1 + (20 * Math.log10(Math.max(detail.peak, 1e-6))) / 48);
  $('meter').style.transform = `scaleX(${Math.min(1, level)})`;
  $('meter').classList.toggle('clip', detail.peak >= CEILING);
  if (detail.starved) {
    const now = performance.now();
    starvedAt = [...starvedAt.filter((t) => now - t < 10000), now];
    if (starvedAt.length === 5) say('This device is struggling to play live, so you may hear gaps. Download WAV will still be clean.');
  }
});
live.addEventListener('ended', () => { live.pause(); pos = 0; drawWave(); showPlaying(); });
live.addEventListener('knobs', ({ detail }) => { progress = detail.progress; drawKnobs(); });
live.addEventListener('error', ({ detail }) => say(detail.message));

let request = 0; // the newest choice wins, however long an older one takes to load
const upload = (file) => attempt(async () => {
  if (!file) return;
  const id = ++request;
  try {
    const samples = await decodeAudio(file);
    if (id !== request) return;
    setAudio(samples, file.name);
    loaded = '';
  } finally { if (id === request) $('sample').value = loaded; }
});

// The option values name the files in audio/.
let loaded = ''; // the sample in use, or '' for the visitor's own file
async function loadSample() {
  const id = ++request, { value, text } = $('sample').selectedOptions[0];
  try {
    const res = await fetch(`audio/${value}.wav`);
    if (!res.ok) throw new Error(`Could not download the ${text} sample.`);
    const samples = await decodeAudio(await res.blob());
    if (id !== request) return;
    const resume = live.playing;
    setAudio(samples, text);
    loaded = value;
    if (resume) togglePlay();
  } finally { if (id === request) $('sample').value = loaded; }
}
$('sample').onchange = () => attempt(loadSample);
$('file').onchange = (e) => { const [f] = e.target.files; e.target.value = ''; upload(f); };
addEventListener('dragover', (e) => { e.preventDefault(); $('panel').classList.add('dragging'); });
addEventListener('dragleave', (e) => { if (!e.relatedTarget) $('panel').classList.remove('dragging'); });
addEventListener('drop', (e) => { e.preventDefault(); $('panel').classList.remove('dragging'); upload(e.dataTransfer.files[0]); });

$('download').onclick = () => attempt(async () => {
  if (exporting) return;
  exporting = true;
  $('download').disabled = true;
  const name = fileName.replace(/\.[^.]+$/, '');
  try {
    const out = await renderFile({ state: structuredClone(state), cab, audio, autoLevel: $('autoLevel').checked },
      (v) => { $('download').textContent = `Rendering ${Math.round(v * 100)}%`; });
    const { blob, gainDb } = encodeWav(out);
    const url = URL.createObjectURL(blob);
    Object.assign(document.createElement('a'), { href: url, download: `${name} - Mercury.wav` }).click();
    setTimeout(() => URL.revokeObjectURL(url), 60000);
    if (gainDb < 0) say(`The file was turned down ${(-gainDb).toFixed(1)} dB to avoid clipping.`);
  } finally {
    exporting = false;
    $('download').disabled = false;
    $('download').textContent = 'Download WAV';
  }
});

// ---- start ------------------------------------------------------------------
try {
  $('sample').value = 'mayer';
  const firstSample = loadSample().catch(() => {}).then(() => { if (!audio) setAudio(sampleRiff(), 'Sample riff'); });
  drawKnobs();
  const res = await fetch('models/profiles.json');
  if (!res.ok) throw new Error('Could not download the amp list.');
  names = (await res.json()).names;
  const [tl, tr, bl, br] = START.map((s) => names.findIndex((n) => n.endsWith(s)));
  state.corners = [bl, br, tl, tr];
  drawCorners();
  await live.ready;
  await firstSample;
  ready = true;
  const firstCab = await defaultCab;
  if (!cab) await useCab(firstCab.samples, firstCab.name); // unless the visitor already loaded one
  live.set(state);
  await live.levelled; // so the first note already plays at the right level
  $('status').textContent = 'DELTA A2 TANH 512 V2';
  $('play').disabled = $('download').disabled = false;
} catch (e) {
  $('status').textContent = 'Could not start';
  say(e.message);
}
