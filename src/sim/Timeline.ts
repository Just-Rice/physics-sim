import type * as THREE from 'three';
import type { ModelDef, PlacementDef } from '../models/schema';
import { RAPIER } from '../physics/RigidWorld';
import type { Simulation } from './Simulation';
import type { Entity } from './types';

/** Cloth, jelly or water belonging to one soft part, as it was at one moment. */
export interface SoftState {
  /** Id of the soft part inside its model. */
  id: string;
  pos: Float32Array;
  vel: Float32Array;
  /** Shape-matching rotation (jelly). */
  rot: Float64Array | null;
  /** Water still to come out of a hose. */
  emitter: { remaining: number; acc: number } | null;
}

/** Whoever owns the particles: captures and puts back one entity's soft parts. */
export interface SoftStore {
  captureSoft(e: Entity): SoftState[];
  /** Put `a` back, blended `f` of the way towards `b` where the two line up. */
  applySoft(e: Entity, a: SoftState[], b: SoftState[] | null, f: number): void;
}

/** One object on the tape. It outlives the live entity, so a deleted object can come back. */
interface Actor {
  model: ModelDef;
  placement: PlacementDef;
  ownModel: boolean;
  live: Entity | null;
}

/** Per part: position (3), rotation (4), velocity (3), spin (3). */
const STRIDE = 13;
const ASLEEP = 1;
const FIXED = 2;

interface ActorState {
  rigid: Float32Array;
  flags: Uint8Array;
  soft: SoftState[] | null;
}

interface Frame {
  /** Position along the tape. Actions take up a little room, so they can be rolled over even while time is held. */
  at: number;
  /** Seconds of motion since the scene began. */
  time: number;
  /** The physics clock, which drives wind gusts. */
  worldTime: number;
  actors: Actor[];
  states: ActorState[];
  /** What the person did right after this moment. */
  mark: string | null;
}

/** Everything needed to leave a scene and come back to the same moment. */
export interface Tape {
  frames: Frame[];
  /** Fractional frame index of the present moment. */
  cursor: number;
  gap: number;
  /** The future that letting go replaced, kept until the next action. */
  severed: { from: number; frames: Frame[] } | null;
}

/** Time between recorded frames, in seconds. */
export const FRAME_TIME = 1 / 30;
/** Room an action takes on the tape. */
export const ACTION_ROOM = 0.35;
const EPS = 1e-6;

const emptyTape = (): Tape => ({ frames: [], cursor: 0, gap: 0, severed: null });

function stateBytes(s: ActorState): number {
  let n = s.rigid.byteLength + s.flags.byteLength + 64;
  if (s.soft) for (const x of s.soft) n += x.pos.byteLength + x.vel.byteLength + 96;
  return n;
}

/**
 * The tape behind the marble. It records the whole world about 30 times a
 * second while things move, so rewind and undo are the same thing: rolling to
 * an earlier moment. Objects that lie still share their state between frames,
 * and when the memory budget is reached older stretches are thinned out rather
 * than dropped, so the start of the scene is always within reach.
 */
export class Timeline {
  private tape: Tape = emptyTape();
  private actorOf = new WeakMap<Entity, Actor>();
  /** The world has changed since the last recorded frame. */
  private dirty = false;
  private clock = 0;
  private bytes = 0;
  private lastLabel = '';
  private lastMark = 0;
  /** False in Build mode, where there is nothing to rewind. */
  recording = false;
  /** Called before the world is replaced: let go of anything held. */
  beforeApply?: () => void;

  constructor(private sim: Simulation, private soft: SoftStore | null, private budget = 96 * 1024 * 1024) {}

  // ------------------------------------------------------------------ where we are

  /** Seconds of motion at the present moment. */
  get time(): number {
    return this.clock;
  }

  /** Position of the present moment along the tape. */
  get position(): number {
    const { frames } = this.tape;
    if (!frames.length) return 0;
    if (!this.behind) return this.headPosition();
    const i = Math.floor(this.tape.cursor);
    const a = frames[i], b = frames[i + 1];
    return b ? a.at + (b.at - a.at) * (this.tape.cursor - i) : a.at;
  }

  /** Position of the latest moment along the tape. */
  get length(): number {
    return this.tape.frames.length ? this.headPosition() : 0;
  }

  /** True after rolling back: there is a recorded future to the right. */
  get behind(): boolean {
    return this.tape.cursor < this.tape.frames.length - 1 - EPS;
  }

  get atStart(): boolean {
    return this.position < EPS;
  }

  get canRedo(): boolean {
    return this.behind || !!this.tape.severed;
  }

  get canUndo(): boolean {
    return this.undoIndex() >= 0;
  }

  /** Where along the tape the person did something. */
  get marks(): number[] {
    return this.tape.frames.filter((f) => f.mark).map((f) => f.at);
  }

  get frameCount(): number {
    return this.tape.frames.length;
  }

  get memory(): number {
    return this.bytes;
  }

  private headPosition(): number {
    const last = this.tape.frames[this.tape.frames.length - 1];
    if (this.behind) return last.at;
    return last.at + this.tape.gap + Math.max(0, this.clock - last.time);
  }

  // ------------------------------------------------------------------ recording

  /** Start a fresh tape from the world as it is now. */
  begin(time = 0): void {
    this.tape = emptyTape();
    this.bytes = 0;
    this.clock = time;
    this.lastLabel = '';
    this.recording = true;
    this.push();
  }

  /** The world moved on by `dt` seconds. Pass `moved: false` while everything is at rest: then no time passes. */
  advance(dt: number, moved = true): void {
    if (!this.recording || !moved || dt <= 0) return;
    if (this.behind) this.cut(true);
    this.clock += dt;
    this.dirty = true;
    const last = this.tape.frames[this.tape.frames.length - 1];
    if (this.clock - last.time >= FRAME_TIME - EPS || this.tape.gap > 0) this.push();
  }

  /**
   * Note the moment before an action, so undo can return to it. Quick repeats
   * of the same action (rapid cannon fire) share one step.
   */
  checkpoint(label: string, coalesceMs = 0, now = Date.now()): boolean {
    if (!this.recording) return false;
    const repeat = coalesceMs > 0 && !this.behind && label === this.lastLabel && now - this.lastMark < coalesceMs;
    this.lastLabel = label;
    this.lastMark = now;
    if (repeat) {
      this.dirty = true;
      return false;
    }
    if (this.behind) this.cut(false);
    this.tape.severed = null;
    this.settle();
    this.tape.frames[this.tape.frames.length - 1].mark = label;
    this.tape.gap = ACTION_ROOM;
    this.dirty = true;
    return true;
  }

  /**
   * The person is about to edit this object's own properties (material,
   * friction…). Earlier frames keep the object as it was.
   */
  beforeEdit(e: Entity): void {
    const a = this.actorOf.get(e);
    if (!a) return;
    if (a.ownModel) a.model = JSON.parse(JSON.stringify(a.model)) as ModelDef;
    a.live = null;
    this.actorOf.delete(e);
  }

  /** Make sure the present moment is on the tape. */
  private settle(): void {
    if (this.dirty && !this.behind) this.push();
  }

  private actor(e: Entity): Actor {
    let a = this.actorOf.get(e);
    if (!a) {
      a = { model: e.model, placement: e.placement, ownModel: !!e.ownModel, live: e };
      this.actorOf.set(e, a);
    }
    // An edited object swaps in its own copy of the model.
    a.model = e.model;
    a.ownModel = !!e.ownModel;
    return a;
  }

  private capture(e: Entity, before: ActorState | null): ActorState {
    const n = e.parts.length;
    const flags = new Uint8Array(n);
    let still = true;
    for (let i = 0; i < n; i++) {
      const b = e.parts[i].body;
      flags[i] = (b.isFixed() ? FIXED : 0) | (b.isSleeping() ? ASLEEP : 0);
      if (!flags[i] || (before && flags[i] !== before.flags[i])) still = false;
    }
    const soft = e.softs.length && this.soft ? this.soft.captureSoft(e) : null;
    if (before && still && !soft) return before;
    const rigid = new Float32Array(n * STRIDE);
    for (let i = 0; i < n; i++) {
      const b = e.parts[i].body;
      const o = i * STRIDE;
      const p = b.translation(), q = b.rotation(), v = b.linvel(), w = b.angvel();
      rigid[o] = p.x; rigid[o + 1] = p.y; rigid[o + 2] = p.z;
      rigid[o + 3] = q.x; rigid[o + 4] = q.y; rigid[o + 5] = q.z; rigid[o + 6] = q.w;
      rigid[o + 7] = v.x; rigid[o + 8] = v.y; rigid[o + 9] = v.z;
      rigid[o + 10] = w.x; rigid[o + 11] = w.y; rigid[o + 12] = w.z;
    }
    return { rigid, flags, soft };
  }

  private push(): void {
    const { frames } = this.tape;
    const last = frames[frames.length - 1] ?? null;
    const previous = new Map<Actor, ActorState>();
    if (last) last.actors.forEach((a, i) => previous.set(a, last.states[i]));
    let actors: Actor[] = [];
    const states: ActorState[] = [];
    for (const e of this.sim.entities) {
      if (e.locked) continue;
      const a = this.actor(e);
      const before = previous.get(a) ?? null;
      const s = this.capture(e, before);
      if (s !== before) this.bytes += stateBytes(s);
      actors.push(a);
      states.push(s);
    }
    // Most frames have the same cast: share the list.
    if (last && last.actors.length === actors.length && last.actors.every((a, i) => a === actors[i])) actors = last.actors;
    this.bytes += states.length * 8 + 96;
    frames.push({
      at: last ? last.at + this.tape.gap + Math.max(0, this.clock - last.time) : 0,
      time: this.clock,
      worldTime: this.sim.rigid.time,
      actors, states, mark: null,
    });
    this.tape.gap = 0;
    this.tape.cursor = frames.length - 1;
    this.dirty = false;
    if (this.bytes > this.budget) this.thin();
  }

  /** Over budget: halve the detail of the older part, and only drop moments when that isn't enough. */
  private thin(): void {
    const { frames } = this.tape;
    const target = this.budget * 0.75;
    // Its place is given by frame number, which is about to change.
    this.tape.severed = null;
    for (let pass = 0; pass < 12 && this.bytes > target && frames.length > 8; pass++) {
      const recent = Math.floor(frames.length * 0.75);
      const kept = frames.filter((f, i) => {
        if (i === 0 || i >= recent || f.mark || i % 2 === 0) return true;
        // The first moment after an action shows what it did.
        return !!frames[i - 1].mark || frames[i + 1].actors !== f.actors;
      });
      if (kept.length === frames.length) kept.splice(1, Math.max(1, Math.floor(frames.length / 4)));
      frames.length = 0;
      for (const f of kept) frames.push(f);
      this.bytes = this.measure();
    }
    this.tape.cursor = frames.length - 1;
  }

  private measure(): number {
    const seen = new Set<ActorState>();
    let n = 0;
    const count = (list: Frame[]) => {
      for (const f of list) {
        n += f.states.length * 8 + 96;
        for (const s of f.states) {
          if (seen.has(s)) continue;
          seen.add(s);
          n += stateBytes(s);
        }
      }
    };
    count(this.tape.frames);
    if (this.tape.severed) count(this.tape.severed.frames);
    return n;
  }

  /** Continue from here: what was recorded after this moment is set aside. */
  private cut(keepFuture: boolean): void {
    const { frames, cursor } = this.tape;
    const i = Math.floor(cursor + EPS);
    const at = this.position;
    const future = frames.splice(i + 1);
    this.tape.severed = keepFuture ? { from: i, frames: future } : null;
    this.tape.cursor = i;
    this.tape.gap = 0;
    // The present may lie between two frames: record it as its own moment.
    if (at > frames[i].at + EPS) {
      this.dirty = true;
      this.push();
    }
    if (!keepFuture) this.bytes = this.measure();
  }

  // ------------------------------------------------------------------ moving along the tape

  /** Go to a position along the tape (clamped to what has been recorded). */
  seek(position: number): void {
    if (!this.tape.frames.length) return;
    this.settle();
    const { frames } = this.tape;
    if (position >= frames[frames.length - 1].at) return this.show(frames.length - 1);
    if (position <= 0) return this.show(0);
    let lo = 0, hi = frames.length - 1;
    while (hi - lo > 1) {
      const mid = (lo + hi) >> 1;
      if (frames[mid].at <= position) lo = mid;
      else hi = mid;
    }
    const a = frames[lo], b = frames[hi];
    this.show(lo + (position - a.at) / Math.max(EPS, b.at - a.at));
  }

  toStart(): void {
    this.seek(0);
  }

  private undoIndex(): number {
    const { frames, cursor } = this.tape;
    // At the head, an action that hasn't been recorded yet still counts.
    const from = this.dirty && !this.behind ? frames.length - 1 : Math.ceil(cursor - EPS) - 1;
    for (let i = Math.min(from, frames.length - 1); i >= 0; i--) if (frames[i].mark) return i;
    return -1;
  }

  /** Back to the moment before the last action. Returns what was undone. */
  undo(): string | null {
    this.settle();
    const i = this.undoIndex();
    if (i < 0) return null;
    this.lastLabel = '';
    this.show(i);
    return this.tape.frames[i].mark;
  }

  /** Forward over the next action, or to the latest moment. Returns what was put back. */
  redo(): string | null {
    if (!this.behind) {
      const cut = this.tape.severed;
      if (!cut) return null;
      this.tape.frames.length = cut.from + 1;
      this.tape.frames.push(...cut.frames);
      this.tape.severed = null;
      this.tape.gap = 0;
      this.dirty = false;
      this.tape.cursor = cut.from;
      this.bytes = this.measure();
    }
    const { frames } = this.tape;
    const from = Math.floor(this.tape.cursor + EPS);
    let label = frames[from].mark;
    let i = from + 1;
    while (i < frames.length - 1 && !frames[i].mark) i++;
    label ??= frames[i].mark;
    this.lastLabel = '';
    this.show(i);
    return label ?? 'time';
  }

  /** Put the world into the state at a (fractional) frame index. */
  private show(index: number): void {
    const { frames } = this.tape;
    let i = Math.max(0, Math.min(frames.length - 1, Math.floor(index + EPS)));
    let f = Math.max(0, index - i);
    if (f > 1 - EPS) {
      i++;
      f = 0;
    }
    const a = frames[i];
    // Never blend across an action: before it and after it are different worlds.
    const b = f > EPS && !a.mark ? frames[i + 1] : null;
    this.tape.cursor = b || a.mark ? i + f : i;
    this.clock = b ? a.time + (b.time - a.time) * f : a.time;
    this.apply(a, b, f);
    this.dirty = false;
  }

  private apply(a: Frame, b: Frame | null, f: number): void {
    this.beforeApply?.();
    const cast = new Set(a.actors);
    for (const e of [...this.sim.entities]) {
      if (e.locked) continue;
      const actor = this.actorOf.get(e);
      if (actor && cast.has(actor) && actor.live === e) continue;
      if (actor) actor.live = null;
      this.sim.remove(e);
    }
    // Tools can delete an object without telling the tape.
    const alive = new Set(this.sim.entities);
    const next = b ? new Map(b.actors.map((x, k) => [x, b.states[k]])) : null;
    a.actors.forEach((actor, k) => {
      if (!actor.live || !alive.has(actor.live)) {
        const e = this.sim.spawn(actor.model, actor.placement);
        if (actor.ownModel) e.ownModel = true;
        actor.live = e;
        this.actorOf.set(e, actor);
      }
      this.applyActor(actor.live, a.states[k], next?.get(actor) ?? null, f);
    });
    this.sim.rigid.time = b ? a.worldTime + (b.worldTime - a.worldTime) * f : a.worldTime;
    this.sim.sync(1);
  }

  private applyActor(e: Entity, s: ActorState, to: ActorState | null, f: number): void {
    const A = s.rigid, B = to?.rigid ?? null;
    e.parts.forEach((part, i) => {
      const o = i * STRIDE;
      const b = part.body;
      const p = part.currPos.set(A[o], A[o + 1], A[o + 2]);
      const q = part.currQuat.set(A[o + 3], A[o + 4], A[o + 5], A[o + 6]);
      if (B) blend(p, q, B, o, f);
      part.prevPos.copy(p);
      part.prevQuat.copy(q);
      const fixed = (s.flags[i] & FIXED) !== 0;
      if (fixed !== b.isFixed()) b.setBodyType(fixed ? RAPIER.RigidBodyType.Fixed : RAPIER.RigidBodyType.Dynamic, false);
      b.setTranslation(p, false);
      b.setRotation(q, false);
      if (fixed) return;
      b.setLinvel({ x: A[o + 7], y: A[o + 8], z: A[o + 9] }, false);
      b.setAngvel({ x: A[o + 10], y: A[o + 11], z: A[o + 12] }, false);
      if (s.flags[i] & ASLEEP) b.sleep();
      else b.wakeUp();
    });
    if (s.soft) this.soft?.applySoft(e, s.soft, to?.soft ?? null, f);
  }

  // ------------------------------------------------------------------ leaving and coming back

  /** Take the tape out, to be put back later. The world is left as it is. */
  park(): Tape {
    this.settle();
    const tape = this.tape;
    for (const e of this.sim.entities) {
      const a = this.actorOf.get(e);
      if (a) a.live = null;
      this.actorOf.delete(e);
    }
    this.tape = emptyTape();
    this.bytes = 0;
    this.dirty = false;
    this.recording = false;
    return tape;
  }

  /** Put a parked tape back and return to the moment it was left at. */
  resume(tape: Tape): void {
    this.tape = tape;
    this.lastLabel = '';
    this.recording = true;
    this.bytes = this.measure();
    this.show(tape.cursor);
  }
}

/** A parked tape cut down to its first moment and the one it was left at. */
export function compactTape(tape: Tape): Tape {
  const { frames } = tape;
  if (frames.length <= 2) return tape;
  const here = frames[Math.round(tape.cursor)];
  const first = { ...frames[0], mark: null };
  if (here === frames[0]) return { frames: [first], cursor: 0, gap: 0, severed: null };
  return { frames: [first, { ...here, at: Math.max(here.at, EPS * 10), mark: null }], cursor: 1, gap: 0, severed: null };
}

export function tapeTime(tape: Tape): number {
  return tape.frames[Math.round(tape.cursor)]?.time ?? 0;
}

function blend(p: THREE.Vector3, q: THREE.Quaternion, B: Float32Array, o: number, f: number): void {
  p.x += (B[o] - p.x) * f;
  p.y += (B[o + 1] - p.y) * f;
  p.z += (B[o + 2] - p.z) * f;
  const s = q.x * B[o + 3] + q.y * B[o + 4] + q.z * B[o + 5] + q.w * B[o + 6] < 0 ? -1 : 1;
  q.set(
    q.x + (s * B[o + 3] - q.x) * f,
    q.y + (s * B[o + 4] - q.y) * f,
    q.z + (s * B[o + 5] - q.z) * f,
    q.w + (s * B[o + 6] - q.w) * f,
  ).normalize();
}
