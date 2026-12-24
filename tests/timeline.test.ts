import { beforeAll, describe, expect, it } from 'vitest';
import { initRapier } from '../src/physics/RigidWorld';
import { Simulation } from '../src/sim/Simulation';
import { ACTION_ROOM, Timeline, compactTape, tapeTime } from '../src/sim/Timeline';
import { SettingsStore } from '../src/app/settings';
import { ParticlePlugin } from '../src/physics/particles/ParticlePlugin';
import { parseModel, type ModelInput } from '../src/models/schema';
import { registerProceduralAssets } from '../src/models/assets';

beforeAll(async () => {
  await initRapier();
  registerProceduralAssets();
});

const ball = parseModel({ id: 'ball', name: 'Ball', parts: [{ id: 'b', name: 'b', shapes: [{ type: 'sphere', radius: 0.2 }] }] });

function setup(budget?: number) {
  const settings = new SettingsStore();
  const sim = new Simulation(settings);
  const soft = new ParticlePlugin(sim, settings, () => false);
  sim.addPlugin(soft);
  const line = new Timeline(sim, soft, budget);
  const add = (m = ball, x = 0, y = 5) => sim.spawn(m, { model: m.id, position: [x, y, 0], rotation: [0, 0, 0] });
  /** Two physics steps per picture, like the app at 60 fps. */
  const run = (seconds: number) => {
    for (let i = 0; i < Math.round(seconds * 60); i++) {
      sim.stepOnce();
      sim.stepOnce();
      line.advance(2 * sim.rigid.dt);
    }
  };
  const things = () => sim.entities.filter((e) => !e.locked);
  const height = () => things()[0].parts[0].body.translation().y;
  return { sim, soft, line, add, run, things, height };
}

const soft = (input: ModelInput) => parseModel(input);

describe('timeline', () => {
  it('rolls a falling ball back to where it was, with its speed', () => {
    const { line, add, run, things, height } = setup();
    add();
    line.begin();
    run(0.25);
    const y = height();
    const v = things()[0].parts[0].body.linvel().y;
    const here = line.position;
    run(0.5);
    expect(height()).toBeLessThan(y - 1);
    line.seek(here);
    expect(line.behind).toBe(true);
    expect(line.time).toBeCloseTo(0.25, 2);
    expect(height()).toBeCloseTo(y, 1);
    expect(things()[0].parts[0].body.linvel().y).toBeCloseTo(v, 0);
    line.toStart();
    expect(height()).toBeCloseTo(5, 5);
    expect(line.atStart).toBe(true);
    // And forward again, to the latest moment.
    line.seek(Infinity);
    expect(line.behind).toBe(false);
    expect(line.time).toBeCloseTo(0.75, 2);
  });

  it('undo brings back a deleted object and redo removes it again', () => {
    const { sim, line, add, run, things } = setup();
    add();
    const b = add(ball, 2);
    line.begin();
    run(0.2);
    line.checkpoint('delete');
    sim.remove(b);
    run(0.2);
    expect(things()).toHaveLength(1);
    expect(line.undo()).toBe('delete');
    expect(things()).toHaveLength(2);
    expect(line.redo()).toBe('delete');
    expect(things()).toHaveLength(1);
    expect(line.canRedo).toBe(false);
  });

  it('undoes and redoes step by step while time is held', () => {
    const { line, add, things } = setup();
    line.begin();
    for (let i = 0; i < 3; i++) {
      line.checkpoint('add', 0, i * 1000);
      add(ball, i);
    }
    expect(things()).toHaveLength(3);
    // Each action takes some room on the rail, so rolling left works too.
    expect(line.length).toBeCloseTo(3 * ACTION_ROOM, 5);
    for (const n of [2, 1, 0]) {
      expect(line.undo()).toBe('add');
      expect(things()).toHaveLength(n);
    }
    expect(line.undo()).toBeNull();
    expect(line.canUndo).toBe(false);
    for (const n of [1, 2, 3]) {
      expect(line.redo()).toBe('add');
      expect(things()).toHaveLength(n);
    }
    expect(line.redo()).toBeNull();
    line.seek(line.length - ACTION_ROOM * 0.5);
    expect(things()).toHaveLength(2);
  });

  it('merges quick repeats of the same action into one step', () => {
    const { line, add, things } = setup();
    line.begin();
    expect(line.checkpoint('add', 600, 0)).toBe(true);
    add();
    expect(line.checkpoint('add', 600, 300)).toBe(false);
    add();
    expect(line.checkpoint('add', 600, 800)).toBe(false); // within 600 ms of the last shot
    add();
    expect(line.checkpoint('explode', 600, 900)).toBe(true); // a different action is its own step
    expect(line.undo()).toBe('explode');
    expect(things()).toHaveLength(3);
    expect(line.undo()).toBe('add');
    expect(things()).toHaveLength(0);
  });

  it('letting go after rolling back starts a new future, and redo still finds the old one', () => {
    const { line, add, run, things } = setup();
    add();
    line.begin();
    run(0.2);
    line.checkpoint('add');
    add(ball, 3);
    run(0.5);
    line.undo();
    run(0.1);
    expect(things()).toHaveLength(1);
    expect(line.behind).toBe(false);
    expect(line.time).toBeCloseTo(0.3, 2);
    expect(line.redo()).toBe('add');
    expect(things()).toHaveLength(2);
    expect(line.time).toBeCloseTo(0.7, 2);
  });

  it('a new action after rolling back clears redo', () => {
    const { line, add, run, things } = setup();
    add();
    line.begin();
    run(0.5);
    line.seek(0.1);
    line.checkpoint('add');
    add(ball, 1);
    expect(line.canRedo).toBe(false);
    expect(line.redo()).toBeNull();
    expect(things()).toHaveLength(2);
    line.undo();
    expect(line.time).toBeCloseTo(0.1, 2);
  });

  it('undoing an edit gives the object its old properties back', () => {
    const { line, add, things } = setup();
    const e = add();
    line.begin();
    line.checkpoint('edit');
    line.beforeEdit(e);
    e.model = JSON.parse(JSON.stringify(e.model));
    e.ownModel = true;
    e.model.parts[0].friction = 0.01;
    line.undo();
    expect(things()).toHaveLength(1);
    expect(things()[0].model.parts[0].friction).not.toBe(0.01);
    line.redo();
    expect(things()[0].model.parts[0].friction).toBe(0.01);
  });

  it('puts cloth and jelly back in the shape they were in', () => {
    const { soft: plugin, line, add, run } = setup();
    add(soft({ id: 'c', name: 'c', softParts: [
      { type: 'cloth', id: 'c', position: [0, 2, 0], size: [1, 1], resolution: [8, 8], pins: 'top-edge' },
      { type: 'softbody', id: 'j', shape: 'sphere', position: [2, 0, 0], size: [0.3, 0.3, 0.3], detail: 1 },
    ] }), 0, 1);
    line.begin();
    run(0.4);
    const before = plugin.world.pos.slice(0, plugin.world.count * 3);
    const here = line.length;
    run(0.6);
    line.seek(here);
    const after = plugin.world.pos.slice(0, plugin.world.count * 3);
    let worst = 0;
    for (let i = 0; i < before.length; i++) worst = Math.max(worst, Math.abs(before[i] - after[i]));
    expect(worst).toBeLessThan(0.05);
    // It carries on from there without blowing up.
    run(0.3);
    for (let i = 0; i < plugin.world.count * 3; i++) expect(Math.abs(plugin.world.pos[i])).toBeLessThan(10);
  });

  it('water from a hose goes back in, and keeps flowing afterwards', () => {
    const { soft: plugin, line, add, run } = setup();
    const hose = () => ({ type: 'fluid' as const, id: 'w', emitter: { rate: 300, radius: 0.05, velocity: [1, 0, 0] as [number, number, number], total: 200 } });
    add(soft({ id: 'h', name: 'h', softParts: [hose()] }), 0, 1);
    line.begin();
    run(0.2);
    const early = plugin.world.count;
    const here = line.length;
    run(0.3);
    expect(plugin.world.count).toBeGreaterThan(early);
    line.seek(here);
    expect(Math.abs(plugin.world.count - early)).toBeLessThan(15);
    expect(plugin.world.fluidCount).toBe(plugin.world.count);
    line.toStart();
    expect(plugin.world.count).toBe(0);
    run(2);
    expect(plugin.world.count).toBe(200);
  });

  it('a scene can be left and picked up again at the same moment', () => {
    const { sim, line, add, run, things, height } = setup();
    add();
    line.begin();
    run(0.4);
    const y = height();
    const tape = line.park();
    sim.clear();
    expect(things()).toHaveLength(0);
    add(ball, 9, 9);
    line.begin();
    line.park();
    line.resume(tape);
    expect(things()).toHaveLength(1);
    expect(height()).toBeCloseTo(y, 4);
    line.toStart();
    expect(height()).toBeCloseTo(5, 4);
    line.seek(Infinity);
    const small = compactTape(line.park());
    expect(small.frames).toHaveLength(2);
    expect(tapeTime(small)).toBeCloseTo(0.4, 2);
    line.resume(small);
    expect(height()).toBeCloseTo(y, 4);
  });

  it('no time passes while everything is at rest', () => {
    const { line, add, run } = setup();
    add();
    line.begin();
    run(0.2);
    const n = line.frameCount;
    for (let i = 0; i < 100; i++) line.advance(1 / 60, false);
    expect(line.time).toBeCloseTo(0.2, 2);
    expect(line.frameCount).toBe(n);
  });

  it('stays within its memory budget and can still return to the start', () => {
    const budget = 120_000;
    const { sim, line, add, height } = setup(budget);
    for (let i = 0; i < 20; i++) add(ball, i, 5);
    sim.applyGravitySettings();
    line.begin();
    for (let i = 0; i < 3000; i++) {
      // Keep it moving so nothing falls asleep.
      if (i % 60 === 0) for (const p of sim.parts) if (p.body.isDynamic()) p.body.applyImpulse({ x: 0, y: p.body.mass() * 3, z: 0 }, true);
      sim.stepOnce();
      line.advance(sim.rigid.dt);
      expect(line.memory).toBeLessThanOrEqual(budget * 1.1);
    }
    expect(line.frameCount).toBeGreaterThan(20);
    line.toStart();
    expect(line.time).toBe(0);
    expect(height()).toBeCloseTo(5, 4);
  });
});
