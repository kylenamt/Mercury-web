// Audio-thread end of the queue: plays the chunks the worker sends, crossfading
// between the dry and processed signal, applies auto level and the safety limiter, and tells the worker what it has used.
import { Limiter } from './level.js';

class Player extends AudioWorkletProcessor {
  constructor() {
    super();
    this.limiter = new Limiter();
    this.level = this.levelTarget = 1;
    this.reset(0);
    this.mix = this.mixTarget = 1;
    this.port.onmessage = ({ data }) => {
      if (data.type === 'worker') { this.worker = data.port; this.worker.onmessage = (e) => this.receive(e.data); }
      if (data.type === 'reset' && data.generation > this.generation) this.reset(data.generation);
      if (data.type === 'mix') this.mixTarget = data.value;
      if (data.type === 'level') this.levelTarget = data.value;
    };
  }

  reset(generation) {
    this.generation = generation;
    this.limiter.reset();
    this.level = this.levelTarget;
    this.queue = [];
    this.offset = this.consumed = this.reported = 0;
    this.started = this.ended = false;
    this.starved = false;
    this.peak = 0;
    this.pos = 0;
  }

  receive(d) {
    // The worker's first chunk can overtake the page's reset message.
    if (d.generation > this.generation) this.reset(d.generation);
    if (d.generation !== this.generation) return;
    if (d.type === 'end') this.ended = true;
    else this.queue.push(d);
  }

  process(_, [output]) {
    const out = output[0];
    let i = 0;
    while (i < out.length && this.queue.length) {
      const c = this.queue[0];
      this.started = true;
      const n = Math.min(out.length - i, c.wet.length - this.offset);
      for (let k = 0; k < n; k++) {
        this.mix += (this.mixTarget - this.mix) * 0.005;
        // Glide to a new level: about 15 ms down, 80 ms up.
        this.level += (this.levelTarget - this.level) * (this.levelTarget < this.level ? 0.0014 : 0.00026);
        const v = c.dry[this.offset + k] * (1 - this.mix) + c.wet[this.offset + k] * this.level * this.mix;
        out[i + k] = this.limiter.next(v);
        this.peak = Math.max(this.peak, Math.abs(v));
      }
      i += n;
      this.offset += n;
      this.consumed += n;
      this.pos = c.pos + this.offset;
      if (this.offset >= c.wet.length) { this.queue.shift(); this.offset = 0; }
    }
    for (let ch = 1; ch < output.length; ch++) output[ch].set(out);

    if (i < out.length && this.started) {
      if (this.ended) { this.port.postMessage({ type: 'ended', generation: this.generation }); this.started = false; }
      else this.starved = true;
    }
    if (this.consumed - this.reported >= 512 || (this.starved && this.started)) {
      this.worker?.postMessage({ generation: this.generation, consumed: this.consumed, starved: this.starved });
      this.port.postMessage({ type: 'meter', generation: this.generation, pos: this.pos, peak: this.peak, starved: this.starved });
      // After running dry, wait for the first new chunk before counting again.
      if (this.starved) this.started = false;
      this.reported = this.consumed;
      this.peak = 0;
      this.starved = false;
    }
    return true;
  }
}
registerProcessor('mercury-player', Player);
