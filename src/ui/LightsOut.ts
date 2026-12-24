import { h } from './dom';
import picture from '../assets/lights-out.webp';

export interface LightsOutInfo {
  /** "Domino Run is held at 0.8 seconds, with 7 of 20 dominoes down, exactly as you left it." */
  held: string;
  rayTracing: boolean;
  onRetry(): void;
  onSave(): void;
}

/** The graphics dropped out. The scene is safe: say so, and offer both ways on. */
export function showLightsOut(info: LightsOutInfo): { close(): void } {
  const next = h('p', {}, info.rayTracing
    ? 'The picture is on its way back, and ray tracing will switch itself on again.'
    : 'The picture is on its way back.');
  const retry = h('button', { class: 'pill solid', onclick: () => info.onRetry() }, 'Try again now');
  const el = h('div', { class: 'lights-out', role: 'alertdialog', 'aria-label': 'The lights went out. Your scene didn’t.' },
    h('img', { src: picture, alt: '' }),
    h('div', { class: 'lo-words' },
      h('h1', {}, 'The lights went out. Your scene didn’t.'),
      h('p', {}, `The browser switched off 3D graphics for a moment. ${info.held}`),
      next,
      h('div', { class: 'lo-do' }, retry, h('button', { class: 'pill', onclick: () => info.onSave() }, 'Save a copy to be safe'))));
  document.getElementById('ui')!.append(el);
  // Most browsers bring the graphics back within a second or two.
  const slow = window.setTimeout(() => {
    next.textContent = 'This is taking longer than usual. Trying again reloads the page and puts the scene back where it was.';
  }, 8000);
  retry.focus();
  return {
    close() {
      clearTimeout(slow);
      el.classList.add('leaving');
      setTimeout(() => el.remove(), 600);
    },
  };
}
