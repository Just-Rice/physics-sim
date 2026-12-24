import * as THREE from 'three';
import { placementMatrix } from '../models/instantiate';
import type { Entity, PartInstance } from '../sim/types';

/**
 * What just happened, in words. Each rule counts pieces of a certain kind and
 * says how many have done the thing people are waiting to see.
 */
interface Rule {
  models: string[];
  one: string;
  many: string;
  /** "7 of 20 dominoes down". */
  did: string;
  happened(p: PartInstance, start: THREE.Vector3): boolean;
}

const up = new THREE.Vector3();
const leans = (p: PartInstance, cos: number) => up.set(0, 1, 0).applyQuaternion(p.currQuat).y < cos;
const strayed = (p: PartInstance, start: THREE.Vector3, d: number) => p.currPos.distanceTo(start) > d;

const RULES: Rule[] = [
  { models: ['domino-line', 'domino-spiral', 'domino-curve'], one: 'domino', many: 'dominoes', did: 'down', happened: (p) => leans(p, 0.8) },
  { models: ['bowling-pins'], one: 'pin', many: 'pins', did: 'down', happened: (p) => leans(p, 0.7) },
  { models: ['brick-wall'], one: 'brick', many: 'bricks', did: 'knocked loose', happened: (p, s) => strayed(p, s, 0.15) },
  { models: ['jenga'], one: 'block', many: 'blocks', did: 'out of the tower', happened: (p, s) => strayed(p, s, 0.3) },
  { models: ['pyramid'], one: 'box', many: 'boxes', did: 'knocked loose', happened: (p, s) => strayed(p, s, 0.2) },
  { models: ['galton-balls'], one: 'ball', many: 'balls', did: 'landed', happened: (p) => p.currPos.y < 0.85 },
];

const start = new THREE.Vector3();

/** "7 of 20 dominoes down", or null when the scene has nothing to count (or nothing has happened yet). */
export function tally(entities: readonly Entity[]): string | null {
  let best: { rule: Rule; total: number; done: number } | null = null;
  for (const rule of RULES) {
    let total = 0, done = 0;
    for (const e of entities) {
      if (!rule.models.includes(e.model.id)) continue;
      const { pos, quat } = placementMatrix(e.placement);
      for (const p of e.parts) {
        total++;
        if (rule.happened(p, start.set(...p.def.position).applyQuaternion(quat).add(pos))) done++;
      }
    }
    if (done > 0 && (!best || total > best.total)) best = { rule, total, done };
  }
  if (!best) return null;
  const { rule, total, done } = best;
  if (total === 1) return `The ${rule.one} is ${rule.did}`;
  if (done === total) return `All ${total} ${rule.many} ${rule.did}`;
  return `${done} of ${total} ${rule.many} ${rule.did}`;
}

/** "0.8 seconds", "1 minute 5 seconds". */
export function duration(t: number): string {
  if (t < 9.95) {
    const s = t.toFixed(1);
    return `${s} ${s === '1.0' ? 'second' : 'seconds'}`;
  }
  const s = Math.round(t);
  if (s < 60) return `${s} seconds`;
  const m = Math.floor(s / 60), r = s % 60;
  const minutes = `${m} minute${m === 1 ? '' : 's'}`;
  return r ? `${minutes} ${r} second${r === 1 ? '' : 's'}` : minutes;
}

/** What undo took back and redo put back. */
export const ACTIONS: Record<string, { undone: string; redone: string }> = {
  add: { undone: 'Took it back out', redone: 'Put it back in' },
  delete: { undone: 'Brought it back', redone: 'Deleted it again' },
  explode: { undone: 'The explosion never happened', redone: 'The explosion is back' },
  attract: { undone: 'Everything is back where it was', redone: 'Pulled things over again' },
  grab: { undone: 'Put it back where you found it', redone: 'Moved it again' },
  clear: { undone: 'Everything is back', redone: 'Cleared it again' },
  edit: { undone: 'Changed it back', redone: 'Made the change again' },
  duplicate: { undone: 'Took the copy out', redone: 'Put the copy back' },
  time: { undone: 'Rolled back', redone: 'Back to the latest moment' },
};
