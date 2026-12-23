// Measures how loud the current settings are, on its own thread and its own engine so
// playback never waits for it. Only the newest settings are measured.
import { loadEngine } from './engine.js';
import { measureLevel } from './level.js';

let engine, state, cab, probe, key, queued = false, quietUntil = 0;

function measure() {
  queued = false;
  if (!engine || !state || !probe) return;
  const wait = quietUntil - performance.now();
  if (wait > 0) { queue(wait); return; }
  postMessage({ type: 'level', db: measureLevel(engine, state, probe) });
}
function queue(delay = 0) {
  if (!queued) { queued = true; setTimeout(measure, delay); }
}

const handlers = {
  set(d) {
    const next = JSON.stringify({ ...d.state, output: 0, smooth: 0 }); // these two do not change the level
    if (next === key) return;
    key = next;
    state = d.state;
    queue();
  },
  cab(d) { cab = d.samples; if (engine?.setCab(cab)) queue(); },
  audio(d) { probe = d.probe; queue(); },
  busy() { quietUntil = performance.now() + 1000; }, // playback is struggling: leave it the processor
};
const fail = (e) => postMessage({ type: 'error', message: e.message ?? String(e) });
onmessage = ({ data }) => { try { handlers[data.type](data); } catch (e) { fail(e); } };

try {
  engine = await loadEngine();
  if (cab) engine.setCab(cab);
  queue();
} catch (e) { fail(e); }
