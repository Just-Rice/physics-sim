import { h, isTouch } from './dom';
import { sceneMarble } from './marbles';
import { duration } from '../app/story';
import { SCENARIOS } from '../scenes/scenarios';

export interface SceneChoice {
  id: string;
  name: string;
  description: string;
}

export interface ScenePickerOptions {
  current: string;
  /** Scenes opened from a file, shown after the built-in ones. */
  extra: SceneChoice[];
  /** Seconds into the scene when it was last left, or null if it hasn't been visited. */
  leftAt(id: string): number | null;
  onEnter(id: string, fromStart: boolean): void;
  onOpenFile(): void;
  onSaveFile(): void;
  onBuild(): void;
}

/** Every scene as a glass marble. The big one says where you left it. */
export function showScenePicker(o: ScenePickerOptions): { close(): void } {
  const scenes: SceneChoice[] = [...SCENARIOS, ...o.extra];
  let picked = scenes.find((s) => s.id === o.current) ?? scenes[0];
  const before = document.activeElement as HTMLElement | null;

  const big = h('img', { class: 'sp-big', alt: '' });
  const name = h('h1', {});
  const desc = h('p', {});
  const enter = h('button', { class: 'pill sp-enter', onclick: () => go(false) });
  const again = h('button', { class: 'mb-link', onclick: () => go(true) }, 'From the start');
  const marbles = scenes.map((s) => h('button', {
    class: 'sp-scene', 'data-id': s.id,
    onclick: () => {
      // A second click on the same marble steps inside.
      if (picked === s && shownByClick) return go(false);
      shownByClick = true;
      show(s);
    },
  }, h('img', { src: sceneMarble(s.id), alt: '', loading: 'lazy' }), h('span', {}, s.name)));
  let shownByClick = false;

  const layer = h('div', { class: 'scenes', role: 'dialog', 'aria-modal': 'true', 'aria-label': 'Choose a scene' },
    h('div', { class: 'sp-now' }, big, h('div', { class: 'sp-shadow' }), h('div', { class: 'sp-words' }, name, desc, h('div', { class: 'sp-do' }, enter, again))),
    h('div', { class: 'sp-side' },
      h('div', { class: 'sp-grid' }, ...marbles),
      h('div', { class: 'sp-foot' },
        h('button', { class: 'mb-link', onclick: () => { close(); o.onOpenFile(); } }, 'Open a saved scene'),
        h('button', { class: 'mb-link', onclick: () => { close(); o.onSaveFile(); } }, 'Save this one'),
        h('button', { class: 'mb-link', onclick: () => { close(); o.onBuild(); } }, 'Build something new'))));

  function show(s: SceneChoice): void {
    picked = s;
    const t = o.leftAt(s.id);
    big.src = sceneMarble(s.id);
    name.textContent = s.name;
    desc.textContent = t ? `${s.description} You left it at ${duration(t)}.` : s.description;
    enter.textContent = t !== null && (t > 0 || s.id === o.current) ? 'Carry on' : 'Step inside';
    again.style.visibility = t ? 'visible' : 'hidden';
    for (const b of marbles) b.setAttribute('aria-pressed', String(b.dataset.id === s.id));
  }

  let closed = false;
  function close(): void {
    if (closed) return;
    closed = true;
    window.removeEventListener('keydown', onKey, true);
    layer.classList.add('leaving');
    setTimeout(() => layer.remove(), 260);
    before?.focus?.();
    (document.activeElement as HTMLElement | null)?.blur?.();
  }
  function go(fromStart: boolean): void {
    close();
    o.onEnter(picked.id, fromStart);
  }
  function onKey(e: KeyboardEvent): void {
    if (e.key === 'Escape') close();
    else if (e.key.startsWith('Arrow')) {
      const i = marbles.indexOf(document.activeElement as HTMLButtonElement);
      if (i < 0) return;
      const cols = getComputedStyle(layer.querySelector('.sp-grid')!).gridTemplateColumns.split(' ').length;
      const to = i + ({ ArrowLeft: -1, ArrowRight: 1, ArrowUp: -cols, ArrowDown: cols }[e.key] ?? 0);
      if (marbles[to]) {
        marbles[to].focus();
        show(scenes[to]);
        shownByClick = true;
      }
    } else if (e.key === 'Tab') {
      // Keep the focus inside.
      const all = [...layer.querySelectorAll<HTMLElement>('button')].filter((b) => b.style.visibility !== 'hidden');
      const i = all.indexOf(document.activeElement as HTMLElement);
      const to = e.shiftKey ? i - 1 : i + 1;
      all[(to + all.length) % all.length].focus();
    } else return;
    e.preventDefault();
    e.stopPropagation();
  }
  window.addEventListener('keydown', onKey, true);
  show(picked);
  document.getElementById('ui')!.append(layer);
  if (!isTouch()) enter.focus();
  return { close };
}
