// The two custom controls: the morph pad and the rotary knob.
const clamp = (v, lo, hi) => Math.min(hi, Math.max(lo, v));

export const CORNERS = [ // engine order
  { id: 'BL', colour: [155, 123, 240] }, { id: 'BR', colour: [143, 209, 79] },
  { id: 'TL', colour: [232, 161, 60] }, { id: 'TR', colour: [47, 191, 201] }];

export const weights = (x, y) => [(1 - x) * (1 - y), x * (1 - y), (1 - x) * y, x * y];

function mixColour(x, y) {
  const w = weights(x, y).map((v) => Math.max(0, v));
  const total = w.reduce((a, b) => a + b, 0);
  return [0, 1, 2].map((c) => Math.round(w.reduce((sum, v, i) => sum + v * CORNERS[i].colour[c], 0) / total));
}

// Sizes a canvas to its box at the screen's pixel density; returns CSS-pixel units.
export function fitCanvas(canvas) {
  const { clientWidth: w, clientHeight: h } = canvas, d = devicePixelRatio || 1;
  if (canvas.width !== Math.round(w * d) || canvas.height !== Math.round(h * d)) {
    canvas.width = Math.round(w * d);
    canvas.height = Math.round(h * d);
  }
  const g = canvas.getContext('2d');
  g.setTransform(d, 0, 0, d, 0, 0);
  g.clearRect(0, 0, w, h);
  return { g, w, h };
}

export class Pad {
  constructor(canvas, onMove) {
    Object.assign(this, { canvas, onMove, x: 0.5, y: 0.5, r: 0.5 });
    const point = (e) => {
      const b = canvas.getBoundingClientRect(), span = 1 + 2 * this.r;
      this.move(((e.clientX - b.left) / b.width) * span - this.r, 1 + this.r - ((e.clientY - b.top) / b.height) * span);
    };
    canvas.addEventListener('pointerdown', (e) => { canvas.setPointerCapture(e.pointerId); point(e); });
    canvas.addEventListener('pointermove', (e) => { if (canvas.hasPointerCapture(e.pointerId)) point(e); });
    canvas.addEventListener('keydown', (e) => {
      const d = { ArrowLeft: [-0.05, 0], ArrowRight: [0.05, 0], ArrowUp: [0, 0.05], ArrowDown: [0, -0.05] }[e.key];
      if (d) { e.preventDefault(); this.move(this.x + d[0], this.y + d[1]); }
    });
    new ResizeObserver(() => this.draw()).observe(canvas);
  }

  move(x, y) { // snapped to 0.05, like the plugin
    const snap = (v) => clamp(Math.round(v * 20) / 20, -this.r, 1 + this.r);
    x = snap(x); y = snap(y);
    if (x === this.x && y === this.y) return;
    this.x = x; this.y = y;
    this.draw();
    this.onMove(x, y);
  }

  draw() {
    const { g, w, h } = fitCanvas(this.canvas), { r } = this, span = 1 + 2 * r;
    const px = (x) => ((x + r) / span) * w, py = (y) => ((1 + r - y) / span) * h;
    const cells = Math.round(span / (span > 2.2 ? 0.1 : 0.05));
    for (let i = 0; i < cells; i++) for (let j = 0; j < cells; j++) {
      const x = -r + ((i + 0.5) / cells) * span, y = -r + ((j + 0.5) / cells) * span;
      const inside = x > 0 && x < 1 && y > 0 && y < 1;
      g.fillStyle = `rgb(${mixColour(x, y).join(" ")} / ${inside ? 0.36 : 0.13})`;
      g.fillRect(px(x) - w / cells / 2, py(y) - h / cells / 2, w / cells - 1, h / cells - 1);
    }
    g.strokeStyle = '#ffffff40';
    g.strokeRect(px(0), py(1), px(1) - px(0), py(0) - py(1));

    g.font = '11px ui-monospace, Consolas, monospace';
    [[2, 0, 1, 8, 16], [3, 1, 1, -8, 16], [0, 0, 0, 8, -8], [1, 1, 0, -8, -8]].forEach(([c, x, y, dx, dy]) => {
      g.fillStyle = `rgb(${CORNERS[c].colour})`;
      g.textAlign = dx > 0 ? 'left' : 'right';
      g.fillText(CORNERS[c].id, px(x) + dx, py(y) + dy);
    });

    const cx = px(this.x), cy = py(this.y), colour = mixColour(this.x, this.y);
    g.fillStyle = '#ffffff2a';
    g.fillRect(0, cy, w, 1); g.fillRect(cx, 0, 1, h);
    const square = (s, fill) => { g.fillStyle = fill; g.fillRect(cx - s, cy - s, s * 2, s * 2); };
    square(22, `rgb(${colour.join(" ")} / .22)`); square(13, '#0b0d0f'); square(11, `rgb(${colour})`); square(3, '#0b0d0f99');
    const label = `${this.x.toFixed(2)} / ${this.y.toFixed(2)}`;
    const lx = clamp(cx, 48, w - 48), ly = cy + 48 > h ? cy - 46 : cy + 27;
    g.fillStyle = '#0d0f11';
    g.beginPath(); g.roundRect(lx - 46, ly, 92, 20, 6); g.fill();
    g.fillStyle = '#b6c4c6'; g.textAlign = 'center';
    g.fillText(label, lx, ly + 14);
  }
}

const arc = (from, to) => { // fractions of a 270 degree sweep
  const at = (t) => { const a = ((t * 270 + 135) * Math.PI) / 180; return `${32 + 27 * Math.cos(a)} ${32 + 27 * Math.sin(a)}`; };
  return `M${at(from)}A27 27 0 ${(to - from) * 270 > 180 ? 1 : 0} 1 ${at(to)}`;
};

export class Knob {
  // o: { label, min, max, step, format, onInput(value), onReset() }
  constructor(o) {
    Object.assign(this, o);
    this.el = document.createElement('div');
    this.el.className = 'knob';
    this.el.tabIndex = 0;
    this.el.setAttribute('role', 'slider');
    this.el.setAttribute('aria-label', o.label);
    this.el.setAttribute('aria-valuemin', o.min);
    this.el.setAttribute('aria-valuemax', o.max);
    this.el.title = 'Drag up or down. Double-click to reset.';
    this.el.innerHTML = `<span></span><svg viewBox="0 0 64 64"><path stroke="#262c30" d="${arc(0, 1)}"/>`
      + '<path class="value" stroke="#2fbfc9"/><circle cx="32" cy="32" r="21" fill="#262b2f"/><circle class="dot" r="3" fill="#2fbfc9"/></svg><b></b>';
    this.el.firstChild.textContent = o.label;
    this.turning = false;
    let from, y0;
    this.el.addEventListener('pointerdown', (e) => {
      this.el.setPointerCapture(e.pointerId); this.turning = true; from = this.value; y0 = e.clientY;
    });
    this.el.addEventListener('pointermove', (e) => {
      if (this.turning) this.turn(from + ((y0 - e.clientY) / (e.shiftKey ? 800 : 180)) * (this.max - this.min));
    });
    const stop = () => { this.turning = false; };
    this.el.addEventListener('lostpointercapture', stop);
    this.el.addEventListener('dblclick', () => { stop(); this.onReset(); });
    this.el.addEventListener('keydown', (e) => {
      const d = { ArrowUp: 1, ArrowRight: 1, ArrowDown: -1, ArrowLeft: -1, PageUp: 10, PageDown: -10 }[e.key];
      if (d) { e.preventDefault(); this.turn(this.value + d * this.step); }
      if (e.key === 'Home') { e.preventDefault(); this.onReset(); }
    });
    this.show(o.min);
  }

  turn(v) {
    v = clamp(Math.round(v / this.step) * this.step, this.min, this.max);
    if (Math.abs(v - this.value) < 1e-6) return;
    this.show(v);
    this.onInput(v);
  }

  show(v) {
    this.value = v;
    const t = (v - this.min) / (this.max - this.min), a = ((t * 270 + 135) * Math.PI) / 180;
    this.el.querySelector('.value').setAttribute('d', t > 0.002 ? arc(0, t) : '');
    const dot = this.el.querySelector('.dot');
    dot.setAttribute('cx', 32 + 14 * Math.cos(a));
    dot.setAttribute('cy', 32 + 14 * Math.sin(a));
    this.el.lastChild.textContent = this.format(v);
    this.el.setAttribute('aria-valuenow', v.toFixed(2));
    this.el.setAttribute('aria-valuetext', this.format(v));
  }
}
