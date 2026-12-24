import { h } from './dom';
import marble from '../assets/marble.webp';

const files = import.meta.glob<string>('../assets/marbles/*.webp', { eager: true, import: 'default', query: '?url' });

/** The swirled glass marble that stands for time. */
export const MARBLE = marble;

/** A scene seen inside a glass marble. Scenes opened from a file use the swirled one. */
export function sceneMarble(id: string): string {
  return files[`../assets/marbles/${id}.webp`] ?? marble;
}

/** The time marble. The glass turns; the light on it stays put. */
export function marbleEl(cls = ''): { el: HTMLElement; turn(angle: number): void } {
  const img = h('img', { src: MARBLE, alt: '', draggable: 'false' });
  const el = h('div', { class: `marble ${cls}`, 'aria-hidden': 'true' }, img);
  return { el, turn: (a) => (img.style.transform = `rotate(${a}rad)`) };
}
