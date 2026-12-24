import { h, isTouch, modal } from './dom';

const isMac = typeof navigator !== 'undefined' && /Mac|iPhone|iPad/.test(navigator.platform || navigator.userAgent);
const mod = isMac ? '⌘' : 'Ctrl';

const time: [string, string][] = [
  ['Roll it right', 'Time runs forward'],
  ['Roll it left', 'Time runs back, and anything you did is undone'],
  ['Tap it', 'Let go, or hold everything still'],
];

const keys: [string, string][] = [
  ['Space', 'Let go, or hold'],
  [',  and  .', 'A moment back, a moment forward'],
  [`${mod} Z  /  ${mod} ⇧ Z`, 'Take back the last thing you did, or put it back'],
  ['R', 'Back to the start'],
  ['1 – 6', 'Hand, Place, Cannon, Explode, Attract, Erase'],
  ['L  /  G', 'Add something, light and gravity'],
  ['T', 'Ray tracing on or off'],
  ['P', 'Save a picture'],
  ['F  /  Del', 'Look at the selected object, or erase it'],
  [`${mod} S  /  ${mod} O`, 'Save this scene, open a file'],
  ['B', 'Build something new'],
  ['H', 'This page'],
];

const mouse: [string, string][] = [
  ['Drag an object', 'Throw it'],
  ['Click an object', 'See what it is made of, and change it'],
  ['Drag the dark', 'Look around'],
  ['Right-drag', 'Move sideways'],
  ['Scroll', 'Closer or further. While holding something: push it or pull it.'],
  ['Alt and drag', 'Look around, even over an object'],
  ['Drop a file', 'Open a scene or a model: .glb .gltf .obj .stl'],
];

const touchRows: [string, string][] = [
  ['Drag an object', 'Throw it'],
  ['Tap an object', 'See what it is made of, and change it'],
  ['Drag the dark', 'Look around'],
  ['Two fingers', 'Pinch to come closer, drag to move and turn'],
  ['Hold a model', 'In the library: more things to do with it'],
];

export function showHelp(platformKind: 'web' | 'desktop', onTour?: () => void): void {
  const touch = isTouch();
  const grid = (rows: [string, string][]) => h('div', { class: 'help-grid' }, ...rows.flatMap(([k, d]) => [h('kbd', {}, k), h('div', {}, d)]));
  // Phones and tablets lead with gestures; the keyboard table is still there for a paired keyboard.
  const keyboard = touch
    ? h('details', { class: 'help-keys' }, h('summary', {}, 'With a keyboard'), grid(keys))
    : h('div', {}, h('h3', {}, 'The keyboard'), grid(keys));
  const body = h('div', {},
    h('h2', {}, 'Help'),
    h('div', { class: 'help-cols' },
      h('div', {},
        h('h3', {}, 'The marble'), grid(time),
        h('h3', {}, touch ? 'Your fingers' : 'The mouse'), grid(touch ? touchRows : mouse)),
      h('div', {}, keyboard,
        h('h3', {}, 'Ray tracing'),
        h('div', { class: 'insp-sub help-text' }, 'Real light, with soft shadows, reflections and glass. It is grainy while things move, and sharpens when you hold still.'),
        h('h3', {}, 'Your own models'),
        h('div', { class: 'insp-sub help-text' },
          'Build something new joins shapes with hinges, springs and motors. Models from Blender work too. ',
          platformKind === 'desktop' ? 'This app reloads a model every time Blender exports it into the watched folder.' : 'Naming tips and the Blender add-on are in docs/BLENDER.md.'),
      )),
    h('div', { class: 'footer' },
      onTour ? h('button', { class: 'btn', onclick: () => { m.close(); onTour(); } }, 'Show me around') : null,
      h('button', { class: 'btn primary', onclick: () => m.close() }, 'Got it')),
  );
  const m = modal(body);
}
