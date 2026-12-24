import { h } from './dom';
import { marbleEl } from './marbles';
import { duration } from '../app/story';

export interface MarbleCallbacks {
  /** The button in the middle: let go, hold, or go back to the start. */
  onGo(): void;
  /** The person took hold of the marble. */
  onGrab(): void;
  onRelease(): void;
  /** Arrow keys on the rail: move by this many seconds. */
  onNudge(seconds: number): void;
  onStart(): void;
  onLatest(): void;
}

export interface Moment {
  /** Where the present is on the tape, and how much has been recorded. */
  position: number;
  length: number;
  time: number;
  marks: number[];
}

export interface SayOptions {
  /** Something went wrong: it stays until it has been read. */
  error?: boolean;
  action?: { label: string; run: () => void };
}

/** Seconds of tape the rail shows before it starts to compress. */
const FIRST_SPAN = 8;
/** While time runs the marble comes to rest here, and the rail behind it compresses. */
const RESTING = 0.8;

/**
 * The bottom of the screen: what just happened, one button, what to do next,
 * and the marble on its rail. The marble is time: rolling it left takes things
 * back, rolling it right carries on.
 */
export class MarbleBar {
  readonly el: HTMLElement;
  private status = h('span', { class: 'mb-status-text' });
  private action = h('button', { class: 'mb-link', hidden: true });
  private go: HTMLButtonElement;
  private hint = h('span', { class: 'mb-hint-text' });
  private rail: HTMLElement;
  private past = h('i', { class: 'mb-past' });
  private future = h('i', { class: 'mb-future' });
  private dots = h('div', { class: 'mb-dots' });
  private marble = marbleEl('mb-marble');
  private span = FIRST_SPAN;
  private x = 0;
  private angle = 0;
  private lastPosition = 0;
  private grab: { id: number; dx: number; clientX: number } | null = null;
  private message: { text: string; until: number; opts: SayOptions } | null = null;
  private resting = '';
  private dotKey = '';
  private spoken = 0;

  constructor(cb: MarbleCallbacks, extras: HTMLElement[] = []) {
    this.go = h('button', { class: 'pill mb-go', onclick: () => cb.onGo() }, 'Let go');
    this.rail = h('div', {
      class: 'mb-rail', role: 'slider', tabindex: 0, 'aria-label': 'Time. Roll left to go back',
      'aria-valuemin': 0, 'aria-valuemax': 0, 'aria-valuenow': 0,
    }, h('i', { class: 'mb-line' }), this.past, this.future, this.dots, this.marble.el);
    this.el = h('div', { class: 'marble-bar' },
      h('div', { class: 'mb-row' },
        h('div', { class: 'mb-status', role: 'status', 'aria-live': 'polite' }, this.status, this.action),
        this.go,
        h('div', { class: 'mb-hint' }, this.hint, ...extras)),
      this.rail);

    this.rail.addEventListener('pointerdown', (e) => {
      if (e.button !== 0) return;
      const at = e.clientX - this.rail.getBoundingClientRect().left - this.size / 2;
      const onMarble = Math.abs(at - this.x) <= this.size / 2;
      this.grab = { id: e.pointerId, dx: onMarble ? at - this.x : 0, clientX: e.clientX };
      this.rail.setPointerCapture(e.pointerId);
      this.el.classList.add('rolling');
      cb.onGrab();
      e.preventDefault();
      this.rail.focus({ preventScroll: true });
    });
    this.rail.addEventListener('pointermove', (e) => {
      if (this.grab?.id === e.pointerId) this.grab.clientX = e.clientX;
    });
    const end = (e: PointerEvent) => {
      if (this.grab?.id !== e.pointerId) return;
      this.grab = null;
      this.el.classList.remove('rolling');
      cb.onRelease();
    };
    this.rail.addEventListener('pointerup', end);
    this.rail.addEventListener('pointercancel', end);
    this.rail.addEventListener('keydown', (e) => {
      const step = e.shiftKey ? 1 : 0.1;
      switch (e.key) {
        case 'ArrowLeft': case 'ArrowDown': cb.onNudge(-step); break;
        case 'ArrowRight': case 'ArrowUp': cb.onNudge(step); break;
        case 'PageDown': cb.onNudge(-2); break;
        case 'PageUp': cb.onNudge(2); break;
        case 'Home': cb.onStart(); break;
        case 'End': cb.onLatest(); break;
        default: return;
      }
      e.preventDefault();
      e.stopPropagation();
    });
  }

  private get size(): number {
    return this.marble.el.offsetWidth || 84;
  }

  private get track(): number {
    return Math.max(1, this.rail.clientWidth - this.size);
  }

  /** While the marble is held: the tape position under the pointer. */
  get wanted(): number | null {
    if (!this.grab) return null;
    const x = this.grab.clientX - this.rail.getBoundingClientRect().left - this.size / 2 - this.grab.dx;
    return (Math.max(0, Math.min(this.track, x)) / this.track) * this.span;
  }

  setGo(label: string): void {
    if (this.go.textContent !== label) this.go.textContent = label;
  }

  setHint(text: string): void {
    if (this.hint.textContent !== text) this.hint.textContent = text;
  }

  /** What is true right now. Shown whenever there is no fresher news. */
  setStatus(text: string): void {
    this.resting = text;
    if (this.message && performance.now() > this.message.until) this.hush();
    if (this.message) return;
    // Counts change many times a second: read them out at a calmer pace.
    const now = performance.now();
    this.status.parentElement!.setAttribute('aria-live', now - this.spoken > 2500 ? 'polite' : 'off');
    if (this.status.textContent !== text) {
      if (now - this.spoken > 2500) this.spoken = now;
      this.status.textContent = text;
    }
  }

  /** What just happened, or what went wrong. */
  say(text: string, opts: SayOptions = {}): void {
    const ms = opts.error || opts.action ? 9000 : Math.max(3200, text.length * 65);
    this.message = { text, until: performance.now() + ms, opts };
    this.status.parentElement!.setAttribute('aria-live', opts.error ? 'assertive' : 'polite');
    this.status.textContent = text;
    this.el.classList.toggle('trouble', !!opts.error);
    this.action.hidden = !opts.action;
    if (opts.action) {
      const { label, run } = opts.action;
      this.action.textContent = label;
      this.action.onclick = () => {
        this.hush();
        run();
      };
    }
  }

  hush(): void {
    this.message = null;
    this.action.hidden = true;
    this.el.classList.remove('trouble');
    this.status.textContent = this.resting;
  }

  /** Move the marble to the present moment. Called every frame. */
  update(m: Moment, dt: number): void {
    const track = this.track, size = this.size;
    const held = !!this.grab;
    if (!held) {
      // Glide to a new scale instead of jumping when the marble is let go.
      const span = Math.max(FIRST_SPAN, m.length / RESTING);
      const jump = m.length === 0 || Math.abs(span - this.span) < 1e-3;
      this.span = jump ? span : this.span + (span - this.span) * (1 - Math.exp(-dt * 7));
      if (this.span < m.length) this.span = m.length;
    }
    const x = Math.min(1, m.position / this.span) * track;
    const r = size / 2;
    // Held, it turns exactly as far as it travels. Otherwise it turns with time,
    // so it keeps rolling on the spot while the rail compresses.
    this.angle += held ? (x - this.x) / r : ((m.position - this.lastPosition) * (track / FIRST_SPAN)) / r;
    this.lastPosition = m.position;
    if (Math.abs(x - this.x) > 0.01 || !this.marble.el.style.transform) this.marble.el.style.transform = `translateX(${x}px)`;
    this.x = x;
    this.marble.turn(this.angle);
    const head = Math.min(1, m.length / this.span) * track + r;
    this.past.style.width = `${x + r}px`;
    this.future.style.left = `${x + r}px`;
    this.future.style.width = `${Math.max(0, head - x - r)}px`;

    const key = `${m.marks.map((k) => k.toFixed(2)).join()}|${this.span.toFixed(2)}|${track}`;
    if (key !== this.dotKey) {
      this.dotKey = key;
      while (this.dots.children.length > m.marks.length) this.dots.lastChild!.remove();
      while (this.dots.children.length < m.marks.length) this.dots.append(h('i'));
      m.marks.forEach((k, i) => ((this.dots.children[i] as HTMLElement).style.left = `${(k / this.span) * track + r}px`));
    }
    const now = m.time.toFixed(1);
    if (this.rail.getAttribute('aria-valuenow') !== now) {
      this.rail.setAttribute('aria-valuenow', now);
      this.rail.setAttribute('aria-valuemax', Math.max(m.time, m.length).toFixed(1));
      this.rail.setAttribute('aria-valuetext', duration(m.time));
    }
  }
}
