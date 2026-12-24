import { beforeAll, describe, expect, it } from 'vitest';
import * as THREE from 'three';
import { duration, tally } from '../src/app/story';
import { SettingsStore } from '../src/app/settings';
import { BUILTIN_MODELS } from '../src/models/builtin';
import { registerProceduralAssets } from '../src/models/assets';
import type { ModelLibrary } from '../src/models/library';
import type { ModelDef } from '../src/models/schema';
import { initRapier } from '../src/physics/RigidWorld';
import { ParticlePlugin } from '../src/physics/particles/ParticlePlugin';
import { SCENARIOS } from '../src/scenes/scenarios';
import { isSavedScene, serializeScene, unpackSoft } from '../src/scenes/sceneIO';
import { Simulation } from '../src/sim/Simulation';

beforeAll(async () => {
  await initRapier();
  registerProceduralAssets();
});

const model = (id: string): ModelDef => BUILTIN_MODELS.find((m) => m.id === id)!;

function open(id: string) {
  const settings = new SettingsStore();
  const sim = new Simulation(settings);
  const soft = new ParticlePlugin(sim, settings, () => false);
  sim.addPlugin(soft);
  for (const p of SCENARIOS.find((s) => s.id === id)!.placements()) {
    const m = typeof p.model === 'string' ? model(p.model) : p.model;
    sim.spawn(m, { model: m.id, position: p.position ?? [0, 0, 0], rotation: p.rotation ?? [0, 0, 0], velocity: p.velocity });
  }
  const run = (seconds: number) => {
    for (let i = 0; i < seconds * 120; i++) sim.stepOnce();
  };
  return { sim, soft, settings, run };
}

describe('what just happened', () => {
  it('counts dominoes, and says nothing before any have fallen', () => {
    const { sim, run } = open('dominoes');
    expect(tally(sim.entities)).toBeNull();
    run(0.9);
    expect(tally(sim.entities)).toMatch(/^\d+ of 20 dominoes down$/);
    run(4);
    expect(tally(sim.entities)).toBe('All 20 dominoes down');
  });

  it('topples the whole spiral', () => {
    const { sim, run } = open('empty');
    sim.spawn(model('domino-spiral'), { model: 'domino-spiral', position: [0, 0, 0], rotation: [0, 0, 0] });
    run(10);
    expect(tally(sim.entities)).toBe('All 70 dominoes down');
  });

  it('says how long in words', () => {
    expect(duration(0.8)).toBe('0.8 seconds');
    expect(duration(1)).toBe('1.0 second');
    expect(duration(65)).toBe('1 minute 5 seconds');
  });
});

describe('saved scenes', () => {
  it('keep cloth where it was', () => {
    const { sim, soft, settings, run } = open('cloth');
    run(1);
    const library = { get: model, builtin: BUILTIN_MODELS } as unknown as ModelLibrary;
    const saved = JSON.parse(JSON.stringify(serializeScene(sim, library, settings.data, new THREE.PerspectiveCamera(), new THREE.Vector3(), true, soft)));
    expect(isSavedScene(saved)).toBe(true);
    const sheet = sim.entities.find((e) => e.softs.length)!;
    const before = soft.captureSoft(sheet)[0].pos;

    const fresh = open('cloth');
    const other = fresh.sim.entities.find((e) => e.softs.length)!;
    const entry = saved.entities.find((e: { softs?: unknown[] }) => e.softs);
    fresh.soft.applySoft(other, unpackSoft(entry.softs), null, 0);
    const after = fresh.soft.captureSoft(other)[0].pos;
    expect(after.length).toBe(before.length);
    expect(Math.max(...after.map((v, i) => Math.abs(v - before[i])))).toBeLessThan(1e-3);
  });
});
