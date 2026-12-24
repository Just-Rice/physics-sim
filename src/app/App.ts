import * as THREE from 'three';
import { SettingsStore, defaultSettings, RT_PRESETS, type Settings } from './settings';
import type { AppContext, ParticleTools, PickResult } from './context';
import { ACTIONS, duration, tally } from './story';
import { initRapier, RAPIER } from '../physics/RigidWorld';
import { Simulation } from '../sim/Simulation';
import { Timeline, compactTape, tapeTime, type SoftStore, type Tape } from '../sim/Timeline';
import { RasterRenderer } from '../render/RasterRenderer';
import { device } from './device';
import { PathTracer, pathTracingUnsupportedReason } from '../render/PathTracer';
import { Flashes, SelectionBox, Trails } from '../render/effects';
import { ModelLibrary } from '../models/library';
import { ThumbnailRenderer } from '../models/thumbnails';
import { registerProceduralAssets } from '../models/assets';
import type { ModelDef } from '../models/schema';
import type { Entity, PartInstance } from '../sim/types';
import { ToolManager } from '../tools/ToolManager';
import type { ToolPointer } from '../tools/Tool';
import { TopLine } from '../ui/TopLine';
import { LibraryPanel, MODEL_DRAG_TYPE } from '../ui/LibraryPanel';
import { MarbleBar, type SayOptions } from '../ui/MarbleBar';
import { Inspector } from '../ui/Inspector';
import { SettingsPanel } from '../ui/SettingsPanel';
import { confirmDialog, h, isTouch, prefs } from '../ui/dom';
import { showHelp } from '../ui/help';
import { maybeShowWelcome, startTour, type TourStep } from '../ui/onboarding';
import { showScenePicker } from '../ui/ScenePicker';
import { showLightsOut } from '../ui/LightsOut';
import { SCENARIOS } from '../scenes/scenarios';
import { isSavedScene, resolveSavedModel, serializeScene, unpackSoft, type SavedScene } from '../scenes/sceneIO';
import { detectPlatform, type MenuCommand, type Platform, type PickedFile } from '../platform';

export type ParticlesApi = ParticleTools & SoftStore & { count(): number; active(): boolean; reset(): void };

export interface AppExtensions {
  /** Particle physics plugin (cloth, soft bodies, fluids). */
  createParticles?(app: App): ParticlesApi | null;
  /** Model Builder mode. */
  createBuilder?(app: App): { enter(model?: ModelDef): void; exit(): void; update(dt: number): void; stopTest(): void; exportMenu(): void; readonly model: ModelDef; saveCopy(): Promise<void>; readonly el: HTMLElement[] } | null;
  /** File import (meshes and model JSON). */
  importFiles?(app: App, files: PickedFile[], opts?: { silent?: boolean }): Promise<void>;
  /** Load stored mesh assets for the library. */
  assetLoader?: ModelLibrary['assetLoader'];
  exportModel?(app: App, model: ModelDef): Promise<void>;
}

/** A scene you have been in: the tape, the view and the weather, as you left them. */
interface Place {
  id: string;
  name: string;
  description: string;
  /** Set for scenes opened from a file. */
  file?: SavedScene;
  /** Null until you leave, and while you are in it. */
  tape: Tape | null;
  physics?: Partial<Settings['physics']>;
  render?: Partial<Settings['render']>;
  ground?: boolean;
  camera?: { position: THREE.Vector3; target: THREE.Vector3 };
}

/** Put aside in the browser tab while the page reloads after a graphics crash. */
interface Held {
  place: { id: string; name: string; description: string; file: boolean };
  scene: SavedScene;
  time: number;
  rayTracing: boolean;
  /** The model on the bench, when it happened in Build mode. */
  model?: ModelDef;
}
const HELD_KEY = 'physics-sim:held';

const PLACE_PHYSICS = ['gravityMode', 'gravity', 'gravityPreset', 'G', 'windX', 'windZ', 'timeScale', 'airDrag'] as const;
const PLACE_RENDER = ['environment', 'sunElevation', 'sunAzimuth', 'trails', 'exposure'] as const;
/** Scenes you left keep their whole tape this many deep; older ones keep only the moment you left them. */
const FULL_TAPES = 2;

export class App implements AppContext {
  readonly settings: SettingsStore;
  readonly platform: Platform;
  readonly library = new ModelLibrary();
  timeline!: Timeline;
  view!: RasterRenderer;
  sim!: Simulation;
  particles: ParticlesApi | null = null;
  selected: PartInstance | null = null;
  tools!: ToolManager;
  pt: PathTracer | null = null;
  private ptLoading = false;
  private ptUnsupported: string | null = null;
  private topline!: TopLine;
  libraryPanel!: LibraryPanel;
  private bar!: MarbleBar;
  private inspector!: Inspector;
  private settingsPanel!: SettingsPanel;
  private thumbs!: ThumbnailRenderer;
  private flashes!: Flashes;
  private trails!: Trails;
  private selectionBox!: SelectionBox;
  private raycaster = new THREE.Raycaster();
  /** Per-tool switches next to the hint (Attract: Pull / Push). */
  private toolOpts!: HTMLElement;
  /** What a click would do to the thing under the cursor. */
  private hoverHint: string | null = null;
  private timer = new THREE.Timer();
  private fps = 60;
  private photoRequest: { samples: number; resolve: () => void } | null = null;
  private lastMotion = 0;
  private lastStats = 0;
  private draggingModel: string | null = null;
  private places = new Map<string, Place>();
  private place!: Place;
  /** Undo at the very start of a scene goes back to the one before it. */
  private cameFrom: string | null = null;
  private libraryWasOpen = false;
  private contextLost = false;
  /** The marble was picked up: what time was doing, and where it was. */
  private picked: { running: boolean; at: number; when: number } | null = null;
  private lastWords = 0;
  private adapt = { low: 0, high: 0, cooldown: 0, lastUp: -Infinity };
  /** The Builder's Test run is going: Play-style tools and time controls apply. */
  private builderTesting = false;
  mode: 'play' | 'build' = 'play';
  builder: ReturnType<NonNullable<AppExtensions['createBuilder']>> = null;

  constructor(private ext: AppExtensions = {}) {
    const s = defaultSettings();
    this.platform = detectPlatform();
    if (this.platform.kind === 'desktop') {
      // The Mac app defaults to higher quality.
      s.raytracing.liveRenderScale = 0.6;
      s.particles.maxParticles = 12000;
    } else if (device.mobile) {
      // Phones and tablets: lighter defaults so it stays smooth (and cool).
      const fast = RT_PRESETS.fast;
      Object.assign(s.raytracing, { bounces: fast.bounces, transmissiveBounces: fast.transmissiveBounces, renderScale: fast.renderScale, maxSamples: fast.maxSamples, liveRenderScale: 0.25 });
      if (device.phone) s.particles.maxParticles = 4000;
      s.particles.threads = Math.max(1, Math.min(3, (navigator.hardwareConcurrency || 4) - 1));
    }
    this.settings = new SettingsStore(s);
  }

  private status(msg: string): void {
    const el = document.getElementById('boot-status');
    if (el) el.textContent = msg;
  }

  async init(): Promise<void> {
    this.status('Waking up the physics');
    await initRapier();
    registerProceduralAssets();
    this.library.assetLoader = this.ext.assetLoader ?? null;

    this.status('Starting renderer…');
    const viewport = document.getElementById('viewport')!;
    this.view = new RasterRenderer(viewport, this.settings, { lite: device.mobile });
    this.ptUnsupported = pathTracingUnsupportedReason(this.view.renderer);
    this.watchContextLoss();
    this.sim = new Simulation(this.settings);
    this.view.scene.add(this.sim.root);
    this.flashes = new Flashes(this.view.helpers);
    this.selectionBox = new SelectionBox(this.view.helpers);
    this.trails = new Trails(this.view.helpers, () => this.sim.parts);
    this.trails.setEnabled(this.settings.data.render.trails);
    this.sim.addPlugin(this.trails);
    this.particles = this.ext.createParticles?.(this) ?? null;
    this.timeline = new Timeline(this.sim, this.particles, (device.mobile ? 32 : 96) * 1024 * 1024);
    this.timeline.beforeApply = () => {
      this.tools?.cancel(); // let go of anything held: its body may be about to go
      this.tools?.clearHighlight();
      this.trails.clear();
    };
    this.view.onEnvironmentChange = () => {
      this.pt?.markEnvironmentDirty();
      this.pt?.markMaterialsDirty();
      this.pt?.markSceneDirty(); // the floor changes with the light
    };

    this.thumbs = new ThumbnailRenderer(this.view.renderer);
    this.tools = new ToolManager(this, this.view.renderer.domElement);
    this.buildUI();

    this.status('Fetching your models');
    await this.library.load();

    this.builder = this.ext.createBuilder?.(this) ?? null;
    if (this.builder) for (const el of this.builder.el) document.getElementById('ui')!.append(el);

    this.bindKeys();
    this.bindDrop();
    this.bindSettings();
    this.platform.onMenu?.((cmd) => this.menu(cmd));
    this.platform.onWatchedFile?.((f) => this.ext.importFiles?.(this, [f], { silent: true }));
    this.platform.watchFolder?.(false).then((folder) => {
      if (folder) this.toast(`Watching ${folder.replace(/^\/Users\/[^/]+/, '~')} for new Blender exports`);
    });
    document.addEventListener('physics-sim:build', () => this.setMode('build'));

    this.toggleLibrary(false);
    const restored = await this.pickUpHeld();
    if (!restored) {
      this.enterScene(SCENARIOS[0].id);
      if (prefs.get('ray-tracing') === '1' && !device.mobile && !this.ptUnsupported) this.setRayTracing(true, true);
    }
    document.getElementById('boot')?.classList.add('hidden');
    setTimeout(() => document.getElementById('boot')?.remove(), 600);
    this.view.renderer.setAnimationLoop(() => this.frame());
    // Exposed for debugging and automated smoke tests.
    (window as unknown as { physicsApp: App }).physicsApp = this;
    if (!restored && !new URLSearchParams(location.search).has('notour')) maybeShowWelcome(() => this.tourSteps());
  }

  // ------------------------------------------------------------------ UI

  private buildUI(): void {
    const ui = document.getElementById('ui')!;
    this.topline = new TopLine(this.tools, [
      { label: 'Add something', key: 'L', run: () => this.toggleLibrary(true), when: () => this.mode === 'play' },
      { label: 'Light and gravity', key: 'G', run: () => this.toggleSettings(true) },
      { label: () => (this.settings.data.raytracing.enabled ? 'Turn off ray tracing' : 'Turn on ray tracing'), key: 'T', run: () => this.setRayTracing(!this.settings.data.raytracing.enabled), when: () => !this.ptUnsupported },
      { label: 'Save a picture', key: 'P', run: () => this.savePhoto() },
      { label: 'Clear everything', run: () => this.clearScene(), when: () => this.mode === 'play' && !this.isEmpty },
      { label: 'Help', key: 'H', run: () => this.showHelp() },
    ], {
      onScenes: () => (this.mode === 'build' ? this.setMode('play') : this.openScenes()),
      onTool: (id) => {
        this.tools.setTool(id);
        if (id === 'spawn' && this.mode === 'play') this.toggleLibrary(true);
      },
    });

    this.libraryPanel = new LibraryPanel(this.library, this.thumbs, {
      onPick: (m) => this.armSpawn(m.id),
      onQuickAdd: (m) => this.dropInView(m.id),
      onImport: () => this.openImport(),
      onDelete: async (m) => {
        const ok = await confirmDialog(`Delete “${m.name}”?`, 'It leaves My models for good. Copies already in a scene stay where they are.', { confirm: 'Delete it', danger: true });
        if (!ok) return;
        await this.library.deleteUserModel(m.id);
        this.toast(`${m.name} is gone from My models`);
      },
      onEdit: (m) => {
        this.setMode('build');
        this.builder?.enter(m);
      },
      onExport: (m) => this.ext.exportModel?.(this, m),
      onClose: () => this.toggleLibrary(false),
    });
    this.libraryPanel.setActive(this.tools.spawn.modelId);
    this.libraryPanel.el.addEventListener('dragstart', (e) => {
      const id = (e.target as HTMLElement).closest<HTMLElement>('.lib-card')?.dataset.id;
      this.draggingModel = id ?? null;
    });
    this.libraryPanel.el.addEventListener('dragend', () => {
      this.draggingModel = null;
      this.tools.spawn.hidePreview();
    });

    this.inspector = new Inspector({
      onDelete: (p) => this.deleteEntity(p.entity),
      onDuplicate: (p) => this.duplicate(p.entity),
      onFocus: (p) => this.focusOn(p.object),
      onClose: () => this.select(null),
      onBeforeEdit: () => {
        if (this.checkpoint('edit', 1200) && this.selected) this.timeline.beforeEdit(this.selected.entity);
      },
      onMaterialChanged: () => this.pt?.markMaterialsDirty(),
    });

    this.settingsPanel = new SettingsPanel(this.settings, {
      onWatchFolder: this.platform.watchFolder ? () => this.chooseWatchFolder() : undefined,
      onPhoto: () => this.savePhoto(),
      onClose: () => this.toggleSettings(false),
    });

    const pullPush = (push: boolean, label: string) => h('button', {
      class: 'seg-btn', 'data-push': String(push),
      onclick: () => {
        this.tools.attract.push = push;
        this.syncWords(true);
      },
    }, label);
    this.toolOpts = h('div', { class: 'seg tool-opts', role: 'group', 'aria-label': 'Attract mode' }, pullPush(false, 'Pull'), pullPush(true, 'Push'));
    this.bar = new MarbleBar({
      onGo: () => this.go(),
      onGrab: () => {
        this.picked = { running: !this.held, at: this.timeline.position, when: performance.now() };
        this.hold();
      },
      onRelease: () => {
        const p = this.picked;
        this.picked = null;
        // A tap on the marble, without rolling it, starts and stops time.
        if (p && !p.running && Math.abs(this.timeline.position - p.at) < 0.02 && performance.now() - p.when < 350) this.letGo();
        this.syncWords(true);
      },
      onNudge: (s) => this.nudge(s),
      onStart: () => this.resetScene(),
      onLatest: () => {
        this.hold();
        this.timeline.seek(Infinity);
        this.moved();
      },
    }, [this.toolOpts]);

    const rightCol = h('div', { class: 'right-col' }, this.inspector.el, this.settingsPanel.el);
    ui.append(this.bar.el, this.topline.el, this.libraryPanel.el, rightCol,
      h('div', { class: 'drop-overlay', id: 'drop-overlay' }, 'Drop it in'));
    this.tools.onChange(() => {
      this.hoverHint = null;
      this.syncWords(true);
    });
    this.tools.onHover((info) => {
      this.hoverHint = info?.hint ?? null;
      this.syncWords(true);
    });
  }

  private tourSteps(): TourStep[] {
    const touch = isTouch();
    const closeSheets = () => {
      this.topline.toggle(false);
      this.toggleLibrary(false);
      this.toggleSettings(false);
    };
    return [
      { target: '.mb-rail', title: 'The marble is time', text: 'Roll it right and things happen. Roll it left and they never did. Undo is the same roll.', before: closeSheets },
      { target: '.mb-go', title: 'Let go, or hold', text: touch
        ? 'Let time run by itself, or hold everything still. Tapping the marble does the same.'
        : 'Let time run by itself, or hold everything still. The space bar and a click on the marble do the same.', before: closeSheets },
      { target: '.tl-tool', title: 'What your hand does', text: 'Grab, place, fire, explode, attract or erase. Light, gravity, pictures and help live here too.', before: closeSheets },
      { target: '.tl-scene', title: 'Where you are', text: 'Sixteen scenes, and each one waits at the moment you left it. You can build your own things there as well.', before: closeSheets },
    ];
  }

  private showHelp(): void {
    showHelp(this.platform.kind, () => startTour(this.tourSteps()));
  }

  /** Say what just happened. There is one place for this, on every screen. */
  toast(message: string, kind: 'info' | 'error' = 'info', action?: SayOptions['action']): void {
    this.bar.say(message, { error: kind === 'error', action });
  }

  // ------------------------------------------------------------------ words

  /** Keep the line of words above the marble true. */
  private syncWords(now = false): void {
    if (!this.bar || !this.place) return;
    const t = performance.now();
    if (!now && t - this.lastWords < 100) return;
    this.lastWords = t;
    this.bar.setStatus(this.statusWords());
    this.bar.setHint(this.hintWords());
    this.bar.setGo(this.goWords());
    const attract = this.tools.active === this.tools.attract;
    this.toolOpts.hidden = !attract;
    for (const b of this.toolOpts.querySelectorAll<HTMLElement>('.seg-btn')) {
      const on = attract && (b.dataset.push === 'true') === this.tools.attract.push;
      b.classList.toggle('active', on);
      b.setAttribute('aria-pressed', String(on));
    }
  }

  private get held(): boolean {
    return this.settings.data.physics.paused;
  }

  private get isEmpty(): boolean {
    return this.sim.entities.every((e) => e.locked);
  }

  /** Nothing moves any more and there is nothing ahead on the tape. */
  private get atRest(): boolean {
    return !this.timeline.behind && this.timeline.time > 0 && !this.anyMotion();
  }

  private statusWords(): string {
    if (this.photoRequest) return this.pt ? `Taking the picture, ${Math.floor(this.pt.samples)} of ${this.photoRequest.samples}` : 'Taking the picture';
    if (this.mode === 'build') return this.builderTesting ? (this.held ? 'Held still' : 'Trying it out') : '';
    if (this.isEmpty) return 'Nothing here yet';
    if (this.timeline.atStart && this.held && !this.timeline.time) return 'Ready when you are';
    const count = tally(this.sim.entities);
    if (count) return count;
    if (this.atRest) return 'Everything has come to rest';
    return this.held ? `Held at ${duration(this.timeline.time)}` : 'The marble is rolling';
  }

  private hintWords(): string {
    if (this.mode === 'build') return this.builderTesting ? this.tools.hint : '';
    if (this.hoverHint && !this.tools.usingTouch) return this.hoverHint;
    if (this.picked) return this.timeline.behind ? 'Let it go anywhere' : 'Roll right for more';
    if (this.tools.active.id !== 'hand') return this.tools.hint;
    if (this.isEmpty) return 'Add something, then let go';
    if (this.timeline.behind) return 'Roll right to bring it back, or let go from here';
    const rt = this.settings.data.raytracing;
    if (rt.enabled && this.pt && (this.held || this.atRest)) {
      if (this.pt.compiling) return 'Getting ray tracing ready';
      return this.pt.samples >= rt.maxSamples
        ? 'The picture is finished. Press P to save it.'
        : `Held still, so the picture is sharpening. Roll ${this.timeline.atStart ? 'right to begin' : 'left to undo'}.`;
    }
    if (this.timeline.atStart && this.held) return 'Roll the marble to run time forward';
    if (this.held || this.atRest) return 'Roll left to undo';
    return this.tools.hint;
  }

  private goWords(): 'Let go' | 'Hold' | 'From the start' | 'Add something' {
    if (this.mode === 'play') {
      if (this.isEmpty) return 'Add something';
      if (this.atRest) return 'From the start';
    }
    return this.held ? 'Let go' : 'Hold';
  }

  /** The button in the middle does what it says. */
  private go(): void {
    switch (this.goWords()) {
      case 'Add something': this.toggleLibrary(true); break;
      case 'From the start': this.resetScene(); break;
      case 'Let go': this.letGo(); break;
      case 'Hold': this.hold(); break;
    }
    this.syncWords(true);
  }

  /** Phones (and short landscape windows): panels are sheets over the scene. */
  private get narrow(): boolean {
    return window.innerWidth <= 760 || window.innerHeight <= 500;
  }

  toggleSettings(force?: boolean): void {
    const open = force ?? !this.settingsPanel.isOpen;
    this.settingsPanel.setOpen(open);
    if (open && this.narrow) this.toggleLibrary(false);
  }

  toggleLibrary(force?: boolean): void {
    const open = force ?? !this.libraryPanel.isOpen;
    this.libraryPanel.setOpen(open);
    if (open && this.narrow && this.settingsPanel.isOpen) this.toggleSettings(false);
  }

  private bindSettings(): void {
    this.settings.on((p) => {
      if (p === 'render.trails') this.trails.setEnabled(this.settings.data.render.trails);
      if (p === 'physics.paused') this.syncWords(true);
    });
  }

  private bindKeys(): void {
    // Buttons and sliders keep focus after a mouse click, which would swallow
    // Space and the shortcut keys. Keyboard users still get normal focus.
    document.addEventListener('click', (e) => {
      if (e.detail === 0) return;
      const el = (e.target as HTMLElement | null)?.closest<HTMLElement>('button, [role="button"]');
      if (el && el === document.activeElement) el.blur();
    });
    document.addEventListener('pointerup', (e) => {
      const el = e.target as HTMLInputElement | null;
      if (el?.tagName === 'INPUT' && el.type === 'range') setTimeout(() => el.blur(), 0);
    });
    window.addEventListener('keydown', (e) => {
      const tgt = e.target as HTMLElement;
      if (tgt && (tgt.tagName === 'INPUT' || tgt.tagName === 'SELECT' || tgt.tagName === 'TEXTAREA' || tgt.isContentEditable)) return;
      if (document.querySelector('.modal-back, .tour-layer, .scenes, .lights-out, .hello')) return;
      const k = e.key.toLowerCase();
      if (e.metaKey || e.ctrlKey) {
        if (this.mode !== 'play') return; // the builder has its own shortcuts
        if (k === 's') {
          e.preventDefault();
          this.saveScene();
        } else if (k === 'o') {
          e.preventDefault();
          this.openImport();
        } else if (k === 'z') {
          e.preventDefault();
          if (e.shiftKey) this.redo();
          else this.undo();
        } else if (k === 'y') {
          e.preventDefault();
          this.redo();
        }
        return;
      }
      if (this.mode === 'build' && !this.builderTesting) {
        if (e.key === 'Escape') this.setMode('play');
        return;
      }
      if (this.builderTesting && e.key === 'Escape') {
        this.builder?.stopTest();
        return;
      }
      const tool = this.tools.tools.find((t) => t.key === e.key);
      if (tool) {
        this.tools.setTool(tool.id);
        return;
      }
      switch (e.key) {
        case ' ': e.preventDefault(); this.togglePause(); break;
        case '.': this.stepOnce(); break;
        case ',': this.nudge(-1 / 30); break;
        case 'r': case 'R': this.resetScene(); break;
        case 't': case 'T': this.setRayTracing(!this.settings.data.raytracing.enabled); break;
        case 'b': case 'B': this.setMode('build'); break;
        case 'l': case 'L': this.toggleLibrary(); break;
        case 'g': case 'G': this.toggleSettings(); break;
        case 'f': case 'F': if (this.selected) this.focusOn(this.selected.object); break;
        case 'p': case 'P': this.savePhoto(); break;
        case 'h': case 'H': case '?': this.showHelp(); break;
        case 'Delete': case 'Backspace':
          e.preventDefault();
          if (e.shiftKey) this.clearScene();
          else if (this.selected) this.deleteEntity(this.selected.entity);
          break;
        case 'Escape':
          if (this.libraryPanel.isOpen || this.settingsPanel.isOpen) {
            this.toggleLibrary(false);
            this.toggleSettings(false);
          } else {
            this.select(null);
            this.tools.setTool('hand');
          }
          break;
      }
    });
    this.view.renderer.domElement.addEventListener('dblclick', (e) => {
      if (!this.settings.data.raytracing.dof) return;
      const hit = this.pick(e.clientX, e.clientY);
      if (!hit) return;
      this.settings.set('raytracing', 'focusDistance', Math.round(hit.distance * 100) / 100);
      this.toast(`In focus: ${hit.distance.toFixed(1)} metres away`);
    });
  }

  private bindDrop(): void {
    const overlay = () => document.getElementById('drop-overlay');
    const hasFiles = (e: DragEvent) => !!e.dataTransfer && [...e.dataTransfer.types].includes('Files');
    let depth = 0;
    window.addEventListener('dragenter', (e) => {
      if (!hasFiles(e)) return;
      e.preventDefault();
      depth++;
      overlay()?.classList.add('visible');
    });
    window.addEventListener('dragleave', (e) => {
      if (!hasFiles(e)) return;
      if (--depth <= 0) {
        depth = 0;
        overlay()?.classList.remove('visible');
      }
    });
    window.addEventListener('dragover', (e) => e.preventDefault());
    window.addEventListener('drop', async (e) => {
      e.preventDefault();
      depth = 0;
      overlay()?.classList.remove('visible');
      if (!hasFiles(e)) return;
      const files = [...(e.dataTransfer?.files ?? [])];
      if (!files.length) return;
      const picked = await Promise.all(files.map(async (f) => ({ name: f.name, bytes: await f.arrayBuffer() })));
      await this.handleFiles(picked);
    });

    // Library cards dragged onto the scene
    const canvas = this.view.renderer.domElement;
    const pointer = (e: DragEvent): ToolPointer => ({ x: e.clientX, y: e.clientY, button: 0, shift: e.shiftKey, alt: false });
    const isModel = (e: DragEvent) => !!e.dataTransfer && [...e.dataTransfer.types].includes(MODEL_DRAG_TYPE);
    canvas.addEventListener('dragover', (e) => {
      if (!isModel(e) || this.mode !== 'play') return;
      e.preventDefault();
      e.dataTransfer!.dropEffect = 'copy';
      if (this.draggingModel) this.tools.spawn.previewAt(pointer(e), this.draggingModel);
    });
    canvas.addEventListener('dragleave', () => this.tools.spawn.hidePreview());
    canvas.addEventListener('drop', (e) => {
      if (!isModel(e) || this.mode !== 'play') return;
      e.preventDefault();
      e.stopPropagation();
      const id = e.dataTransfer!.getData(MODEL_DRAG_TYPE) || this.draggingModel;
      this.tools.spawn.hidePreview();
      this.draggingModel = null;
      if (!id) return;
      if (!this.tools.spawn.placeAt(pointer(e), id)) this.toast('That missed. Drop it on the floor or on top of something.', 'error');
    });
  }

  private async handleFiles(files: PickedFile[]): Promise<void> {
    if (this.mode === 'build') this.setMode('play');
    // A saved scene?
    if (files.length === 1 && /\.json$/i.test(files[0].name)) {
      try {
        const json = JSON.parse(new TextDecoder().decode(files[0].bytes));
        if (isSavedScene(json)) {
          this.openSavedScene(json, files[0].name.replace(/(-scene)?\.json$/i, ''));
          return;
        }
      } catch (err) {
        // Not JSON at all: the model importer says so. A broken scene is our news.
        if (!(err instanceof SyntaxError)) {
          console.error(err);
          this.toast(`${files[0].name} is damaged, so it could not be opened`, 'error');
          return;
        }
      }
    }
    if (!this.ext.importFiles) {
      this.toast('Files cannot be opened here', 'error');
      return;
    }
    await this.ext.importFiles(this, files);
  }

  async openImport(): Promise<void> {
    const files = await this.platform.openFiles({ accept: ['.glb', '.gltf', '.bin', '.obj', '.stl', '.json', '.png', '.jpg', '.jpeg'], multiple: true });
    if (files.length) await this.handleFiles(files);
  }

  private async chooseWatchFolder(): Promise<void> {
    const folder = await this.platform.watchFolder?.(true);
    if (folder) this.toast(`Watching ${folder} for new Blender exports`);
  }

  private menu(cmd: MenuCommand): void {
    // Commands that replace the scene belong to Play mode; the Builder would
    // otherwise restore its stashed scene over them on exit.
    if (this.mode === 'build' && (cmd === 'reset' || cmd === 'load-scene' || cmd === 'open' || cmd === 'save-scene' || cmd === 'render-photo')) this.setMode('play');
    switch (cmd) {
      case 'open': this.openImport(); break;
      case 'save-scene': this.saveScene(); break;
      case 'load-scene': this.loadSceneFile(); break;
      case 'render-photo': this.savePhoto(); break;
      case 'toggle-raytracing': this.setRayTracing(!this.settings.data.raytracing.enabled); break;
      case 'toggle-pause': this.togglePause(); break;
      case 'step': if (this.mode === 'play') this.stepOnce(); break;
      case 'reset': this.resetScene(); break;
      case 'help': this.showHelp(); break;
      case 'watch-folder': this.chooseWatchFolder(); break;
      case 'build-mode': this.setMode('build'); break;
      case 'play-mode': this.setMode('play'); break;
      case 'export-model':
        if (this.mode === 'build') this.builder?.exportMenu();
        else this.toast('Models are exported from the workbench. Press B to go there.');
        break;
    }
  }

  /** The world refused more cloth, jelly or water: raise the limit by half. */
  allowMoreParticles(): void {
    const n = Math.min(40000, Math.round((this.settings.data.particles.maxParticles * 1.5) / 500) * 500);
    this.settings.set('particles', 'maxParticles', n);
    this.toast(`Room for ${n.toLocaleString('en')} now. Add it again.`);
  }

  // ------------------------------------------------------------------ library actions

  /** Click a library card: the Place tool now drops that model. */
  private armSpawn(id: string): void {
    this.tools.spawn.modelId = id;
    this.tools.setTool('spawn');
    this.libraryPanel.setActive(id);
    if (this.narrow) this.toggleLibrary(false);
  }

  /** Double-click a card: drop the model where the camera is looking. */
  private dropInView(id: string): void {
    if (this.mode !== 'play') return;
    const rect = this.view.renderer.domElement.getBoundingClientRect();
    const p: ToolPointer = { x: rect.left + rect.width / 2, y: rect.top + rect.height / 2, button: 0, shift: false, alt: false };
    if (!this.tools.spawn.placeAt(p, id)) {
      const t = this.view.controls.target;
      this.spawnModel(id, new THREE.Vector3(t.x, Math.max(0.5, t.y), t.z));
    }
    this.libraryPanel.setActive(id);
    this.tools.spawn.modelId = id;
  }

  private duplicate(e: Entity): void {
    const first = e.parts[0];
    let pos: THREE.Vector3;
    if (first) {
      const t = first.body.translation();
      const d = first.def.position;
      pos = new THREE.Vector3(t.x - d[0], t.y - d[1], t.z - d[2]);
    } else {
      pos = new THREE.Vector3(...e.placement.position);
    }
    // Side-step to the camera's right so the copy isn't inside the original.
    const right = new THREE.Vector3().setFromMatrixColumn(this.view.camera.matrixWorld, 0).setY(0).normalize();
    const box = new THREE.Box3();
    for (const p of e.parts) box.expandByObject(p.object);
    const w = box.isEmpty() ? 0.6 : Math.max(0.3, box.getSize(new THREE.Vector3()).length() * 0.6);
    pos.addScaledVector(right, w);
    pos.y += 0.05;
    this.checkpoint('duplicate');
    const copy = this.spawnModel(e.model, pos, { yaw: e.placement.rotation[1], record: false });
    if (copy?.parts[0]) this.select(copy.parts[0]);
  }

  // ------------------------------------------------------------------ time

  private snapshot(): SavedScene {
    return serializeScene(this.sim, this.library, this.settings.data, this.view.camera, this.view.controls.target, this.view.ground.visible, this.particles);
  }

  /** Remember the moment before a change. True when it became a step of its own. */
  checkpoint(label: string, coalesceMs = 0): boolean {
    if (this.mode !== 'play' || !this.timeline) return false;
    return this.timeline.checkpoint(label, coalesceMs);
  }

  /** Let time run. */
  letGo(): void {
    this.settings.set('physics', 'paused', false);
  }

  /** Hold everything still. */
  hold(): void {
    this.settings.set('physics', 'paused', true);
  }

  togglePause(): void {
    if (this.mode === 'build' && !this.builderTesting) return;
    // Space at the end of a scene does what the button says.
    if (this.mode === 'play') this.go();
    else if (this.held) this.letGo();
    else this.hold();
  }

  /** The world jumped to another moment: tidy up what pointed at the old one. */
  private moved(): void {
    if (this.selected && !this.sim.entities.includes(this.selected.entity)) this.select(null);
    this.lastMotion = performance.now();
    this.pt?.markSceneDirty();
    this.pt?.markMaterialsDirty();
    this.syncWords(true);
  }

  undo(): void {
    if (this.mode !== 'play') return;
    const label = this.timeline.undo();
    if (label) {
      this.hold();
      this.moved();
      this.toast((ACTIONS[label] ?? ACTIONS.time).undone);
    } else if (!this.timeline.atStart) {
      this.resetScene();
    } else if (this.cameFrom) {
      this.enterScene(this.cameFrom);
      this.cameFrom = null;
    } else {
      this.toast('This is where it starts. There is nothing to take back.');
    }
  }

  redo(): void {
    if (this.mode !== 'play') return;
    const label = this.timeline.redo();
    if (!label) {
      this.toast('This is the latest moment. Let go to carry on.');
      return;
    }
    this.hold();
    this.moved();
    this.toast((ACTIONS[label] ?? ACTIONS.time).redone);
  }

  /** Move by a little: back along the tape, or forward, running time if need be. */
  private nudge(seconds: number): void {
    if (this.mode !== 'play') return;
    this.hold();
    const to = this.timeline.position + seconds;
    if (seconds < 0 || this.timeline.behind) this.timeline.seek(to);
    const more = to - this.timeline.position;
    if (seconds > 0 && more > 1e-3) this.runAhead(more);
    this.moved();
  }

  /** Follow the marble while it is being rolled. */
  private roll(): void {
    const want = this.bar.wanted;
    if (want === null || this.mode !== 'play') return;
    const line = this.timeline;
    const near = 0.003;
    if (line.behind || want < line.position - near) {
      if (Math.abs(want - line.position) < near) return;
      line.seek(want);
      this.moved();
    } else if (want > line.position + near) {
      // Past the latest moment: rolling is what makes time happen.
      this.runAhead(Math.min(want - line.position, 0.15));
    }
  }

  private runAhead(seconds: number): void {
    const ran = this.sim.runFor(seconds);
    this.sim.sync(1);
    this.timeline.advance(ran, this.anyMotion());
    this.lastMotion = performance.now();
    this.pt?.markSceneDirty();
  }

  stepOnce(): void {
    this.hold();
    if (this.mode === 'play') return this.nudge(this.sim.rigid.dt);
    this.sim.stepManual();
    this.pt?.markSceneDirty();
  }

  /** Called by the Builder when its Test run starts and stops. */
  setBuilderTesting(on: boolean): void {
    this.builderTesting = on;
    document.getElementById('ui')?.classList.toggle('testing', on);
    if (!on) this.tools.setTool('hand');
    this.topline.setTesting(on);
    this.syncWords(true);
  }

  clearScene(): void {
    if (this.mode !== 'play' || this.isEmpty) return;
    const n = this.sim.entities.filter((e) => !e.locked).length;
    this.checkpoint('clear');
    this.tools.cancel();
    this.select(null);
    this.sim.clear();
    this.particles?.reset();
    this.trails.clear();
    this.tools.clearHighlight();
    this.pt?.markSceneDirty();
    this.hold();
    this.toast(`Cleared ${n} ${n === 1 ? 'thing' : 'things'}`, 'info', { label: 'Bring them back', run: () => this.undo() });
  }

  /** Back to how the scene started. What happened stays on the tape, to the right. */
  resetScene(): void {
    if (this.mode !== 'play') return;
    this.hold();
    this.timeline.toStart();
    // Picked up half way through after a reload: the real start is further back.
    if (this.timeline.time > 0 && !this.place.file) return this.enterScene(this.place.id, true);
    this.moved();
    this.toast(this.timeline.behind ? 'Back at the start. Roll right to see it again.' : 'This is the start');
  }

  // ------------------------------------------------------------------ scenes

  openScenes(): void {
    this.hold();
    this.topline.toggle(false);
    showScenePicker({
      current: this.place.id,
      extra: [...this.places.values()].filter((p) => p.file),
      leftAt: (id) => {
        if (id === this.place.id) return this.timeline.time;
        const tape = this.places.get(id)?.tape;
        return tape ? tapeTime(tape) : null;
      },
      onEnter: (id, fromStart) => {
        if (id === this.place.id && !fromStart) return;
        const from = this.place.id;
        this.enterScene(id, fromStart);
        if (from !== id) this.cameFrom = from;
      },
      onOpenFile: () => this.loadSceneFile(),
      onSaveFile: () => this.saveScene(),
      onBuild: () => this.setMode('build'),
    });
  }

  /** Put the scene we are in aside, exactly as it is. */
  private leavePlace(): void {
    const p = this.place;
    if (!p || !this.timeline.recording) return;
    this.tools.cancel();
    this.select(null);
    const { physics, render } = this.settings.data;
    p.physics = Object.fromEntries(PLACE_PHYSICS.map((k) => [k, physics[k]]));
    p.render = Object.fromEntries(PLACE_RENDER.map((k) => [k, render[k]]));
    p.ground = this.view.ground.visible;
    p.camera = { position: this.view.camera.position.clone(), target: this.view.controls.target.clone() };
    p.tape = this.timeline.park();
    // Most recently left goes last; long tapes further back shrink to the moment they were left at.
    this.places.delete(p.id);
    this.places.set(p.id, p);
    const parked = [...this.places.values()].filter((x) => x.tape);
    for (const x of parked.slice(0, -FULL_TAPES)) x.tape = compactTape(x.tape!);
  }

  private emptyWorld(): void {
    this.tools.cancel();
    this.select(null);
    this.sim.clear();
    this.particles?.reset();
    this.trails.clear();
    this.tools.clearHighlight();
  }

  private applyPlaceSettings(physics: Partial<Settings['physics']>, render: Partial<Settings['render']>, ground: boolean): void {
    for (const k of PLACE_PHYSICS) if (physics[k] !== undefined) this.settings.set('physics', k, physics[k] as never);
    for (const k of PLACE_RENDER) if (render[k] !== undefined) this.settings.set('render', k, render[k] as never);
    this.sim.setGroundEnabled(ground);
    this.view.ground.visible = ground;
  }

  /** Come back to a scene at the moment it was left. */
  private returnTo(p: Place): void {
    this.place = p;
    this.emptyWorld();
    this.applyPlaceSettings(p.physics ?? {}, p.render ?? {}, p.ground !== false);
    if (p.camera) {
      this.view.camera.position.copy(p.camera.position);
      this.view.controls.target.copy(p.camera.target);
      this.view.controls.update();
    }
    this.hold();
    this.timeline.resume(p.tape!);
    p.tape = null;
    this.topline.setScene(p.id, p.name);
    this.moved();
  }

  /** Step into a scene: where you left it, or from the start. It waits until you let go. */
  enterScene(id: string, fromStart = false): void {
    if (this.mode === 'build') this.setMode('play');
    const again = this.place?.id === id;
    if (again && !fromStart) return;
    if (!again) this.leavePlace();
    const known = this.places.get(id);
    if (known?.tape && !fromStart) {
      this.returnTo(known);
      const t = this.timeline.time;
      this.toast(t > 0 ? `${known.name}, where you left it at ${duration(t)}` : known.name);
      return;
    }
    if (known?.file) return this.startFromFile(known);

    const sc = SCENARIOS.find((s) => s.id === id) ?? SCENARIOS[0];
    this.place = { id: sc.id, name: sc.name, description: sc.description, tape: null };
    this.places.set(sc.id, this.place);
    this.topline.setScene(sc.id, sc.name);
    this.emptyWorld();
    const d = defaultSettings();
    this.applyPlaceSettings({ ...pick(d.physics, PLACE_PHYSICS), ...sc.physics }, { ...pick(d.render, PLACE_RENDER), ...sc.render }, sc.ground !== false);

    for (const p of sc.placements()) {
      const model = typeof p.model === 'string' ? this.library.get(p.model) : p.model;
      if (!model) {
        console.warn('Unknown model in scenario', p.model);
        continue;
      }
      this.sim.spawn(model, { model: model.id, position: p.position ?? [0, 0, 0], rotation: p.rotation ?? [0, 0, 0], velocity: p.velocity });
    }
    this.sim.sync(1);
    const view = (this.view.camera.aspect < 0.8 && sc.upright) || sc.camera;
    if (view) {
      this.view.camera.position.set(...view.position);
      this.view.controls.target.set(...view.target);
      this.view.controls.update();
    }
    this.hold();
    this.timeline.begin();
    this.bar.hush();
    this.moved();
  }

  private openSavedScene(scene: SavedScene, name: string): void {
    this.leavePlace();
    const from = this.place.id;
    const p: Place = { id: `file:${name}`, name, description: 'Opened from a file.', file: scene, tape: null };
    this.places.set(p.id, p);
    this.startFromFile(p);
    this.cameFrom = from === p.id ? null : from;
  }

  private startFromFile(p: Place): void {
    this.place = p;
    this.topline.setScene(p.id, p.name);
    const missing = this.applySavedScene(p.file!);
    this.hold();
    this.timeline.begin(p.file!.time ?? 0);
    this.moved();
    if (missing) this.toast(`${p.name} is open, but ${missing === 1 ? 'one thing in it uses a model' : `${missing} things in it use models`} you don’t have`, 'error');
    else this.toast(`${p.name} is open, just as it was saved`);
  }

  setMode(mode: 'play' | 'build'): void {
    if (mode === this.mode) return;
    if (mode === 'build' && !this.builder) {
      this.toast('The workbench is not available here', 'error');
      return;
    }
    if (mode === 'build') this.leavePlace();
    this.mode = mode;
    this.topline.toggle(false);
    this.topline.setBuilding(mode === 'build');
    this.bar.hush();
    document.getElementById('ui')?.classList.toggle('building', mode === 'build');
    this.select(null);
    if (mode === 'build') {
      this.tools.setTool('hand');
      this.tools.enabled = false;
      this.libraryWasOpen = this.libraryPanel.isOpen;
      this.toggleLibrary(false);
      this.toggleSettings(false);
      this.sim.root.visible = false;
      this.particles?.pickables().forEach((o) => (o.visible = false));
      this.builder!.enter();
    } else {
      this.builder?.exit();
      this.tools.enabled = true;
      this.sim.root.visible = true;
      this.particles?.pickables().forEach((o) => (o.visible = true));
      if (this.place.tape) this.returnTo(this.place);
      if (this.libraryWasOpen && !this.narrow) this.toggleLibrary(true);
    }
    this.syncWords(true);
    this.pt?.markSceneDirty();
  }

  // ------------------------------------------------------------------ AppContext

  select(part: PartInstance | null): void {
    this.selected = part;
    this.selectionBox.part = part;
    this.inspector.show(part);
    this.pt?.requestPresent();
  }

  ray(clientX: number, clientY: number): THREE.Ray {
    const rect = this.view.renderer.domElement.getBoundingClientRect();
    const ndc = new THREE.Vector2(((clientX - rect.left) / rect.width) * 2 - 1, -((clientY - rect.top) / rect.height) * 2 + 1);
    this.raycaster.setFromCamera(ndc, this.view.camera);
    return this.raycaster.ray.clone();
  }

  pick(clientX: number, clientY: number): PickResult | null {
    this.ray(clientX, clientY);
    const targets: THREE.Object3D[] = [this.sim.root, ...(this.particles?.pickables() ?? [])];
    if (this.view.ground.visible) targets.push(this.view.ground);
    const hits = this.raycaster.intersectObjects(targets, true);
    for (const hit of hits) {
      if (!hit.object.visible) continue;
      let o: THREE.Object3D | null = hit.object;
      let hidden = false;
      while (o) {
        if (!o.visible) hidden = true;
        o = o.parent;
      }
      if (hidden) continue;
      const normal = hit.face ? hit.face.normal.clone().transformDirection(hit.object.matrixWorld) : new THREE.Vector3(0, 1, 0);
      if (normal.dot(this.raycaster.ray.direction) > 0) normal.negate();
      const isGround = hit.object === this.view.ground;
      return {
        point: hit.point.clone(),
        normal,
        distance: hit.distance,
        part: isGround ? null : this.sim.partFromObject(hit.object),
        soft: isGround ? null : this.particles?.softFromObject(hit.object, hit.point) ?? null,
        object: hit.object,
        isGround,
      };
    }
    // Fall back to the ground plane even if it is hidden (space scenes) so placing still works.
    const plane = new THREE.Plane(new THREE.Vector3(0, 1, 0), 0);
    const pt = this.raycaster.ray.intersectPlane(plane, new THREE.Vector3());
    if (pt && pt.distanceTo(this.view.camera.position) < 200) {
      return { point: pt, normal: new THREE.Vector3(0, 1, 0), distance: pt.distanceTo(this.view.camera.position), part: null, soft: null, object: this.view.ground, isGround: true };
    }
    return null;
  }

  spawnModel(modelOrId: ModelDef | string, position: THREE.Vector3, opts: { yaw?: number; velocity?: THREE.Vector3; record?: boolean } = {}): Entity | null {
    const model = typeof modelOrId === 'string' ? this.library.get(modelOrId) : modelOrId;
    if (!model) {
      this.toast('That model is no longer in your library', 'error');
      return null;
    }
    const limit = 2500;
    if (this.sim.parts.length + model.parts.length > limit) {
      this.toast(`The world is full: ${limit.toLocaleString('en')} pieces is the most it holds. Erase a few things first.`, 'error');
      return null;
    }
    if (opts.record !== false) this.checkpoint('add', 800);
    const e = this.sim.spawn(model, {
      model: model.id,
      position: [position.x, position.y, position.z],
      rotation: [0, opts.yaw ?? 0, 0],
      velocity: opts.velocity ? [opts.velocity.x, opts.velocity.y, opts.velocity.z] : undefined,
    });
    this.sim.sync(1);
    this.pt?.markSceneDirty();
    this.lastMotion = performance.now();
    return e;
  }

  /** Swap every placed copy of a model for its new definition (hot reload). */
  replaceModelInstances(model: ModelDef): void {
    const olds = this.sim.entities.filter((e) => e.model.id === model.id);
    for (const e of olds) {
      const placement = { ...e.placement };
      const first = e.parts[0];
      if (first) {
        // Keep it roughly where it is now.
        const t = first.body.translation();
        const d = first.def.position;
        placement.position = [t.x - d[0], t.y - d[1], t.z - d[2]];
      }
      this.removeEntity(e);
      this.sim.spawn(model, { ...placement, model: model.id });
    }
    if (olds.length) {
      this.sim.sync(1);
      this.pt?.markSceneDirty();
      this.pt?.markMaterialsDirty();
    }
  }

  removeEntity(e: Entity): void {
    if (e.locked) return;
    if (this.selected?.entity === e) this.select(null);
    this.sim.remove(e);
    this.tools?.clearHighlight();
    this.pt?.markSceneDirty();
  }

  deleteEntity(e: Entity): void {
    if (e.locked) return;
    this.checkpoint('delete', 400);
    this.removeEntity(e);
  }

  flash(point: THREE.Vector3, radius: number, color?: number): void {
    this.flashes.spawn(point, radius, color);
  }

  focusOn(obj: THREE.Object3D): void {
    const box = new THREE.Box3().setFromObject(obj);
    const c = box.getCenter(new THREE.Vector3());
    const r = Math.max(0.3, box.getSize(new THREE.Vector3()).length());
    const dir = this.view.camera.position.clone().sub(this.view.controls.target).normalize();
    this.view.controls.target.copy(c);
    this.view.camera.position.copy(c).addScaledVector(dir, r * 2.2 + 0.5);
    this.view.controls.update();
  }

  // ------------------------------------------------------------------ ray tracing

  async setRayTracing(on: boolean, quiet = false): Promise<void> {
    if (on && this.ptUnsupported) {
      this.toast(this.ptUnsupported, 'error');
      return;
    }
    if (on && !this.pt) {
      if (this.ptLoading) return;
      this.ptLoading = true;
      if (!quiet) this.toast('Getting ray tracing ready');
      try {
        this.pt = await PathTracer.create(this.view, this.settings);
      } catch (err) {
        console.error(err);
        this.toast('Ray tracing could not start. The ordinary picture still works.', 'error', { label: 'Try again', run: () => this.setRayTracing(true) });
        this.ptLoading = false;
        return;
      }
      this.ptLoading = false;
    }
    // The path tracer works from the canvas size: give it full resolution.
    if (on) this.view.setPixelRatio(this.view.maxPixelRatio);
    this.settings.set('raytracing', 'enabled', on);
    prefs.set('ray-tracing', on ? '1' : '0');
    this.pt?.markSceneDirty();
    this.pt?.markMaterialsDirty();
    this.pt?.markEnvironmentDirty();
    this.pt?.reset();
    this.syncWords(true);
    if (quiet) return;
    if (!on) this.toast('Ray tracing is off');
    else if (device.mobile) this.toast('Ray tracing is on. It is hard work for a phone, so it may run warm.');
    else this.toast('Ray tracing is on. Hold still and the picture sharpens.');
  }

  // ------------------------------------------------------------------ files

  async saveScene(): Promise<void> {
    if (this.mode === 'build') return this.builder?.saveCopy();
    const data = this.snapshot();
    data.time = this.timeline.time;
    const blob = new Blob([JSON.stringify(data)], { type: 'application/json' });
    const file = this.place.name.toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '') || 'my';
    const ok = await this.platform.saveFile(`${file}-scene.json`, blob);
    if (ok) this.toast(this.timeline.time > 0 ? `Saved ${this.place.name} at ${duration(this.timeline.time)}` : `Saved ${this.place.name}`);
  }

  async loadSceneFile(): Promise<void> {
    const files = await this.platform.openFiles({ accept: ['.json'] });
    if (files.length) await this.handleFiles(files);
  }

  /** Fill the world from a saved scene. Returns how many things could not be found. */
  applySavedScene(scene: SavedScene): number {
    this.emptyWorld();
    for (const [k, v] of Object.entries(scene.physics)) this.settings.set('physics', k as keyof Settings['physics'], v as never);
    for (const [k, v] of Object.entries(scene.render)) this.settings.set('render', k as keyof Settings['render'], v as never);
    this.sim.setGroundEnabled(scene.ground);
    this.view.ground.visible = scene.ground;
    let missing = 0;
    for (const e of scene.entities) {
      const model = resolveSavedModel(e.model, this.library);
      if (!model) {
        missing++;
        continue;
      }
      const ent = this.sim.spawn(model, { model: model.id, position: e.placement.position, rotation: e.placement.rotation });
      if (typeof e.model !== 'string' && !this.library.builtin.some((b) => b.id === model.id)) ent.ownModel = true;
      for (const part of ent.parts) {
        const s = e.parts[part.def.id];
        if (!s) continue;
        const b = part.body;
        b.setTranslation({ x: s.p[0], y: s.p[1], z: s.p[2] }, true);
        b.setRotation({ x: s.q[0], y: s.q[1], z: s.q[2], w: s.q[3] }, true);
        if (s.fixed && !b.isFixed()) b.setBodyType(RAPIER.RigidBodyType.Fixed, false);
        b.setLinvel({ x: s.v[0], y: s.v[1], z: s.v[2] }, true);
        b.setAngvel({ x: s.w[0], y: s.w[1], z: s.w[2] }, true);
        part.currPos.set(...s.p);
        part.prevPos.set(...s.p);
        part.currQuat.set(...s.q);
        part.prevQuat.set(...s.q);
      }
      if (e.softs) this.particles?.applySoft(ent, unpackSoft(e.softs), null, 0);
    }
    this.sim.sync(1);
    this.view.camera.position.set(...scene.camera.position);
    this.view.controls.target.set(...scene.camera.target);
    this.view.controls.update();
    this.pt?.markSceneDirty();
    this.pt?.markMaterialsDirty();
    return missing;
  }

  async savePhoto(): Promise<void> {
    if (this.photoRequest) return;
    const rt = this.settings.data.raytracing.enabled && this.pt;
    if (rt) {
      const wasPaused = this.settings.data.physics.paused;
      this.settings.set('physics', 'paused', true);
      this.pt!.photoMode = true;
      const target = Math.min(this.settings.data.raytracing.maxSamples, 400);
      await new Promise<void>((resolve) => (this.photoRequest = { samples: target, resolve }));
      this.pt!.photoMode = false;
      if (!wasPaused) this.letGo();
    } else {
      await new Promise<void>((resolve) => (this.photoRequest = { samples: 0, resolve }));
    }
    this.syncWords(true);
  }

  private capturePhoto(): void {
    const canvas = this.view.renderer.domElement;
    const req = this.photoRequest!;
    this.photoRequest = null;
    canvas.toBlob(async (blob) => {
      if (blob) {
        const name = `physics-sim-${new Date().toISOString().replace(/[:.]/g, '-')}.png`;
        const ok = await this.platform.saveFile(name, blob);
        if (ok) this.toast('The picture is saved');
      } else {
        this.toast('The picture did not come out', 'error', { label: 'Take it again', run: () => this.savePhoto() });
      }
      req.resolve();
    }, 'image/png');
  }

  // ------------------------------------------------------------------ frame loop

  /** Tools + physics for one animation frame (also used by the builder's test run). */
  simulateFrame(dt: number): void {
    this.tools.update(dt);
    const before = this.sim.stepCount;
    const alpha = this.sim.advance(dt);
    this.sim.sync(alpha);
    const steps = this.sim.stepCount - before;
    if (!steps) return;
    const moving = this.anyMotion();
    if (moving) this.lastMotion = performance.now();
    this.pt?.markSceneDirty();
    this.timeline.advance(steps * this.sim.rigid.dt, moving);
  }

  private anyMotion(): boolean {
    for (const p of this.sim.parts) {
      if (p.body.isDynamic() && !p.body.isSleeping()) return true;
    }
    return this.particles?.active() ?? false;
  }

  /**
   * Browsers drop the WebGL context when a tab sits in the background or
   * memory runs low. The scene lives outside the graphics card, so it is held
   * where it was; three.js rebuilds its own state and ray tracing is switched
   * back on if it was on.
   */
  private watchContextLoss(): void {
    const canvas = this.view.renderer.domElement;
    let rayTracing = false;
    let screen: { close(): void } | null = null;
    canvas.addEventListener('webglcontextlost', () => {
      if (this.contextLost) return;
      this.contextLost = true;
      this.hold();
      rayTracing = this.settings.data.raytracing.enabled;
      if (rayTracing) this.settings.set('raytracing', 'enabled', false);
      try {
        this.pt?.dispose();
      } catch (err) {
        console.warn('Ray tracer clean-up after a graphics reset', err);
      }
      this.pt = null;
      if (!this.place) return; // still starting up
      screen = showLightsOut({
        held: this.heldWords(),
        rayTracing,
        onRetry: () => this.reloadHeld(rayTracing),
        onSave: () => this.saveScene(),
      });
    });
    canvas.addEventListener('webglcontextrestored', () => {
      this.contextLost = false;
      screen?.close();
      screen = null;
      this.moved();
      if (rayTracing) this.setRayTracing(true, true);
      this.toast('The picture is back, and nothing was lost');
    });
  }

  private heldWords(): string {
    if (this.mode === 'build') return 'Your model is still on the workbench, exactly as you left it.';
    const count = tally(this.sim.entities);
    const at = this.timeline.time > 0 ? ` at ${duration(this.timeline.time)}` : ' at the start';
    const withCount = count && !count.startsWith('The ') ? `, with ${count.charAt(0).toLowerCase()}${count.slice(1)}` : '';
    return `${this.place.name} is held${at}${withCount}, exactly as you left it.`;
  }

  /** The graphics won't come back by themselves: reload the page and put everything back. */
  private async reloadHeld(rayTracing: boolean): Promise<void> {
    const { id, name, description, file } = this.place;
    const building = this.mode === 'build';
    const held: Held = {
      place: { id, name, description, file: !!file },
      scene: this.snapshot(),
      time: building ? 0 : this.timeline.time,
      rayTracing,
      model: building ? this.builder?.model : undefined,
    };
    try {
      sessionStorage.setItem(HELD_KEY, JSON.stringify(held));
    } catch {
      // No room in the tab's storage: put it in a file instead of losing it.
      await this.saveScene();
    }
    location.reload();
  }

  /** After that reload: back to the same scene and the same moment. */
  private async pickUpHeld(): Promise<boolean> {
    let held: Held | null = null;
    try {
      held = JSON.parse(sessionStorage.getItem(HELD_KEY) ?? 'null') as Held | null;
      sessionStorage.removeItem(HELD_KEY);
    } catch {
      /* nothing usable was kept */
    }
    if (!held || !isSavedScene(held.scene)) return false;
    try {
      if (held.model) {
        this.enterScene(held.place.id);
        this.setMode('build');
        this.builder?.enter(held.model);
        this.toast('Your model is back on the workbench');
      } else {
        const { file, ...place } = held.place;
        this.place = { ...place, tape: null, file: file ? held.scene : undefined };
        this.places.set(place.id, this.place);
        this.topline.setScene(place.id, place.name);
        this.applySavedScene(held.scene);
        this.hold();
        this.timeline.begin(held.time);
        this.moved();
        this.toast(`${place.name} is back where you left it, at ${duration(held.time)}`);
      }
    } catch (err) {
      console.error(err);
      return false;
    }
    if (held.rayTracing) this.setRayTracing(true, true);
    return true;
  }

  /**
   * Adaptive resolution: render fewer pixels while the device can't hold
   * ~40 fps, and go back up once it holds ~55+. Off while ray tracing
   * (its own resolution setting covers that).
   */
  private adaptResolution(dt: number): void {
    const a = this.adapt;
    a.cooldown = Math.max(0, a.cooldown - dt);
    if (this.settings.data.raytracing.enabled || document.hidden || this.contextLost) {
      a.low = a.high = 0;
      return;
    }
    if (this.fps < 40) {
      a.low += dt;
      a.high = 0;
    } else if (this.fps > 55) {
      a.high += dt;
      a.low = 0;
    } else {
      a.low = a.high = 0;
    }
    const r = this.view.pixelRatio;
    const now = performance.now();
    if (a.low > 2 && r > Math.min(1, this.view.maxPixelRatio)) {
      this.view.setPixelRatio(r - 0.25);
      a.low = 0;
      // Don't bounce straight back up; if the last step up was just undone,
      // that level is too much for this device, so wait much longer.
      a.cooldown = now - a.lastUp < 15000 ? 120 : 20;
    } else if (a.high > 5 && a.cooldown === 0 && r < this.view.maxPixelRatio) {
      this.view.setPixelRatio(r + 0.25);
      a.high = 0;
      a.lastUp = now;
    }
  }

  private frame(): void {
    this.timer.update();
    const dt = Math.min(this.timer.getDelta(), 0.1);
    this.fps = this.fps * 0.95 + (1 / Math.max(dt, 1e-4)) * 0.05;
    this.adaptResolution(dt);

    if (this.mode === 'play') {
      this.roll();
      this.simulateFrame(dt);
    } else this.builder?.update(dt);
    const line = this.timeline;
    this.bar.update({ position: line.position, length: line.length, time: line.time, marks: line.marks }, dt);
    this.syncWords();
    if (this.contextLost) return;

    this.view.controls.update();
    this.flashes.update(dt);
    this.selectionBox.update();
    this.inspector.update();

    const rtOn = this.settings.data.raytracing.enabled && this.pt;
    if (rtOn) {
      const moving = performance.now() - this.lastMotion < 250;
      if (this.pt!.render(moving)) {
        // Tool helpers (selection box, grab line, gizmos) are drawn on top of the traced image.
        const r = this.view.renderer;
        const autoClear = r.autoClear;
        r.autoClear = false;
        r.clearDepth();
        r.render(this.view.helpers, this.view.camera);
        r.autoClear = autoClear;
      }
    } else {
      this.view.render();
    }

    if (this.photoRequest && (!rtOn || this.pt!.samples >= this.photoRequest.samples)) this.capturePhoto();

    // Stats are for humans: 4 updates a second is plenty.
    const now = performance.now();
    if (now - this.lastStats > 250) {
      this.lastStats = now;
      const st = this.sim.stats();
      this.settingsPanel.setStats({ fps: this.fps, bodies: st.bodies, particles: this.particles?.count() ?? 0 });
    }
  }
}

function pick<T, K extends keyof T>(o: T, keys: readonly K[]): Pick<T, K> {
  return Object.fromEntries(keys.map((k) => [k, o[k]])) as Pick<T, K>;
}
