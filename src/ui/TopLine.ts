import { h } from './dom';
import { sceneMarble } from './marbles';
import type { ToolManager } from '../tools/ToolManager';

export interface MenuItem {
  label: string | (() => string);
  key?: string;
  run: () => void;
  /** Leave out when it doesn't apply. */
  when?: () => boolean;
}

/** Two words at the top: where you are (left) and what your hand does (right). */
export class TopLine {
  readonly el: HTMLElement;
  private sceneImg = h('img', { alt: '', draggable: 'false' });
  private sceneText = h('span', { class: 'tl-name' });
  private scene: HTMLButtonElement;
  private tool: HTMLButtonElement;
  private menu = h('div', { class: 'tl-menu', role: 'menu', hidden: true });
  private sceneName = '';
  private building = false;
  private testing = false;

  constructor(private tools: ToolManager, private items: MenuItem[], private cb: { onScenes(): void; onTool(id: string): void }) {
    this.scene = h('button', { class: 'tl-scene', title: 'Choose a scene', onclick: () => cb.onScenes() }, this.sceneImg, this.sceneText);
    this.tool = h('button', { class: 'tl-tool', 'aria-haspopup': 'menu', 'aria-expanded': 'false', title: 'Choose a tool', onclick: () => this.toggle() }, tools.active.label);
    this.el = h('div', { class: 'topline' }, this.scene, h('div', { class: 'tl-right' }, this.tool, this.menu));
    tools.onChange(() => this.nameTool());
    document.addEventListener('pointerdown', (e) => {
      if (this.isOpen && !this.el.contains(e.target as Node)) this.toggle(false);
    }, true);
    this.el.addEventListener('keydown', (e) => {
      if (!this.isOpen) return;
      const list = [...this.menu.querySelectorAll<HTMLElement>('button')];
      const i = list.indexOf(document.activeElement as HTMLElement);
      if (e.key === 'Escape') {
        this.toggle(false);
        this.tool.focus();
      } else if (e.key === 'ArrowDown') list[(i + 1) % list.length]?.focus();
      else if (e.key === 'ArrowUp') list[(i - 1 + list.length) % list.length]?.focus();
      else return;
      e.preventDefault();
      e.stopPropagation();
    });
  }

  get isOpen(): boolean {
    return !this.menu.hidden;
  }

  toggle(open = !this.isOpen): void {
    if (open) this.fill();
    this.menu.hidden = !open;
    this.tool.setAttribute('aria-expanded', String(open));
    this.el.classList.toggle('open', open);
  }

  /** On the workbench there is nothing to pick a tool for until the model is being tried out. */
  private get toolless(): boolean {
    return this.building && !this.testing;
  }

  private nameTool(): void {
    this.tool.textContent = this.toolless ? 'More' : this.tools.active.label;
    this.tool.title = this.toolless ? 'More' : 'Choose a tool';
  }

  private fill(): void {
    const item = (label: string, key: string | undefined, run: () => void, cls = '') => h('button', {
      class: `tl-item ${cls}`, role: 'menuitem',
      onclick: () => {
        this.toggle(false);
        run();
      },
    }, h('kbd', {}, key ?? ''), h('span', {}, label));
    this.menu.replaceChildren(
      ...(this.toolless ? [] : [
        ...this.tools.tools.filter((t) => t !== this.tools.active).map((t) => item(t.label, t.key, () => this.cb.onTool(t.id))),
        h('div', { class: 'tl-gap', role: 'separator' }),
      ]),
      ...this.items.filter((x) => x.when?.() ?? true).map((x) => item(typeof x.label === 'string' ? x.label : x.label(), x.key, x.run, 'quiet')),
    );
  }

  setScene(id: string, name: string): void {
    this.sceneName = name;
    this.sceneImg.src = sceneMarble(id);
    if (!this.building) this.sceneText.textContent = name;
  }

  setTesting(on: boolean): void {
    this.testing = on;
    this.nameTool();
  }

  setBuilding(on: boolean): void {
    this.building = on;
    this.testing = false;
    this.nameTool();
    this.sceneText.textContent = on ? `Back to ${this.sceneName}` : this.sceneName;
    this.scene.title = on ? 'Back to the scene (Esc)' : 'Choose a scene';
  }
}
