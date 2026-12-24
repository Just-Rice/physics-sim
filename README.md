# Physics Sim

A quiet, dark room for playing with physics, in the browser and on the Mac. A glass marble at the bottom of the screen is time: roll it right and things happen, roll it left and they never did. Throw, stack, explode and build things with:

- rigid bodies, joints and motors
- cloth, soft bodies and water
- orbital (n-body) gravity

Switch on **ray tracing** to see the scene with physically based light.

![Domino Run](docs/images/domino-run.png)

| Choosing a scene | Dam Break | On a phone |
|---|---|---|
| ![Scenes](docs/images/scenes.png) | ![Dam Break](docs/images/dam-break.png) | ![On a phone](docs/images/phone.png) |

*These are without ray tracing.* The rules behind the look and the words are in **[DESIGN.md](DESIGN.md)**.

## What you can do

- **Roll time.** The marble runs time forward and back, including cloth, jelly and water. Every throw, explosion and deletion is a dot on its rail; roll past it and it is undone. Roll right again to bring it back, or let go from the past to carry on differently.
- **Always know where you are.** The line above the marble says what just happened ("7 of 20 dominoes down"), what you can do now, and what to try next.
- **Play.** Grab and throw objects; their mass matters. You also have a cannon, explosions, an attractor beam, an eraser, slow motion and single-frame stepping.
- **Change the physics:**
  - gravity presets for Earth, Moon, Mars, Jupiter and zero-g
  - n-body mode, where everything attracts everything
  - attractor-only mode
  - wind with gusts, and air drag
  - solver settings

  The common ones are under **Light and gravity**. Everything else is under **Every setting**.
- **Ray tracing.** A progressive GPU path tracer ([three-gpu-pathtracer](https://github.com/gkjohnson/three-gpu-pathtracer)) renders:
  - soft shadows from a physically sized sun
  - reflections, glass and water refraction, and emissive lights
  - depth of field: double-click to focus
  - a denoiser, and photo export

  While time runs it shows a fast live preview. Hold still and the picture sharpens; `P` saves it. Fast / Balanced / Best quality presets. If the browser drops the graphics, the scene is held and ray tracing comes back with it.
- **Materials.** Each preset sets both the look and the physics: steel, chrome, gold, rubber, wood, glass, diamond, ice, foam, fabric, jelly, neon and more. Choosing *steel* makes the object 7,850 kg/m³ as well as shiny.
- **Model library.** 60+ built-in models: basics, materials, machines (motor car, Newton's cradle, pendulum, wrecking ball, windmill, catapult, chain), structures (Jenga, dominoes, brick wall, bridge, Galton board, glass tank), soft & fluid (flags, curtain, trampoline, jelly, balloon, water, hose), space (stars and planets) and fun (ragdoll, bowling, teapot).
- **16 scenes, each in its own marble,** and each waits at the moment you left it: Sandbox, Empty World, Newton's Cradle, Domino Run, Jenga, Bowling, Wrecking Ball, Galton Board, Orbits, Three-Body Figure-8, Dam Break, Cloth Drape, Flag in the Wind, Jelly Playground, Glass Studio and Moon Base.
- **Build something new.** Assemble shapes into bodies with Move / Turn / Resize handles and optional snapping (5 cm, 15°). New shapes stack on the selected part instead of overlapping. Connect parts by picking a joint (hinge, ball, glue, slider, spring or rope), then clicking two parts, or one part and empty space to pin it to the world. Joints can have limits and motors. Add cloth, jelly or water. Test-run the model with every Play tool, then save it to your library or export it as `.glb` (for Blender) or `.physmodel.json`. A checklist walks you through your first model.
- **Blender.** Import `.glb`, `.gltf`, `.obj` and `.stl`. The [Blender add-on](blender/physics_sim_addon.py) tags objects with physics settings and joints, then exports in one click. The Mac app hot-reloads every export. See **[docs/BLENDER.md](docs/BLENDER.md)**.
- **Save and open whole scenes** as JSON, with cloth and water as they were.

## Get it

- **Web — desktop, phone or tablet:** **<https://just-rice.github.io/physics-sim/>** (once GitHub Pages is enabled; see *Hosting* below). On a phone, use **Share → Add to Home Screen** (iPhone) or **⋮ → Install app** (Android) and it opens full-screen like an app. To run it locally, use the commands below, then open the URL Vite prints.

  ```bash
  npm ci
  ```

  ```bash
  npm run dev
  ```

- **Mac:** download the `.dmg` from Releases or from the **Mac app (.dmg)** workflow. See **[docs/MAC.md](docs/MAC.md)** for the first-launch step and what the app adds: multithreaded solver, Blender live link, native menus and offline use.

## Controls

| Key | Action |
|---|---|
| `Space` | Let go, or hold |
| `,` / `.` | A moment back / forward |
| `Ctrl/⌘ Z` / `Ctrl/⌘ ⇧ Z` | Take back the last thing you did / put it back |
| `R` | Back to the start |
| `1`–`6` | Hand · Place · Cannon · Explode · Attract · Erase |
| `L` / `G` | Add something / light and gravity |
| `T` | Ray tracing on/off |
| `P` | Save a picture |
| `F` / `Del` | Look at the selection / erase it |
| `Ctrl/⌘ S` / `Ctrl/⌘ O` | Save this scene / open a file |
| `B` / `Esc` | Build something new / back to the scene |
| `H` | Help (and the tour) |

With the marble focused, the arrow keys roll it, and `Home` and `End` go to the start and the latest moment.

Drag on empty space to orbit, right-drag to pan, and scroll to zoom. While grabbing, scroll to push the object away or pull it closer. Click an object to see what it is made of. Drag a model from the library into the scene to place it exactly, or double-click it to drop it in the middle of the view.

**On phones and tablets** one finger uses the current tool and two fingers turn, pan and zoom the camera. Tap a model in the library, then tap where it should go; hold a model for more options. The layout follows the screen, clear of the notch and home bar. Phones start with lighter settings (fewer particles, Fast ray tracing), and the resolution drops automatically if a device can't keep up, then climbs back when it can. Saved pictures go through the share sheet, so you can save them straight to Photos.

In the Builder: `W` / `E` / `R` move, turn or resize; hold `Shift` while dragging to flip snapping; `Esc` cancels a joint in progress.

## How it works

| Part | Implementation |
|---|---|
| Rigid bodies & joints | [Rapier](https://rapier.rs) (WebAssembly), fixed 1/120 s step with render interpolation. N-body gravity is applied as impulses (symplectic), so orbits keep their energy. |
| Cloth, soft bodies, fluids | A custom **XPBD** particle solver ([`src/physics/particles`](src/physics/particles)): distance/bending constraints, global volume and shape matching, and Position Based Fluids with wall boundary density. Particles collide two-way with every rigid shape, so things float and get pushed. |
| Time | [`src/sim/Timeline.ts`](src/sim/Timeline.ts) records every body and particle 30 times a second, within a memory budget, and puts any moment back. Long tapes keep fewer frames of the distant past. |
| Threads | When the page is cross-origin isolated, the particle arrays live on `SharedArrayBuffer`s. A worker pool runs the neighbour search, density, contact and viscosity kernels with `Atomics` barriers. Results are bit-identical to the single-threaded path. |
| Rendering | three.js with a procedural HDR sky/studio, plus a marching-cubes water surface. |
| Ray tracing | three-gpu-pathtracer, loaded on demand. The BVH is refit or rebuilt as things move, with a short sample history while live. |
| Models | One JSON format ([`src/models/schema.ts`](src/models/schema.ts)) shared by the library, builder, importer and exporter. Physics data rides in glTF *extras*, so models round-trip through Blender. |
| Desktop | Electron ([`desktop/`](desktop)): an `app://` protocol with isolation headers and CSP, a sandboxed preload bridge, menus and the watched folder. |

## Development

| Command | What it does |
|---|---|
| `npm run dev` | Dev server with COOP/COEP headers, so threads work |
| `npm test` | Vitest: rolling time back and forward, saved scenes, rigid bodies, motors, figure-8 orbit energy, cloth, soft-body volume, fluid settling and floating, import conventions, model round-trips |
| `npm run build` | Type-check and production build into `dist/` |
| `npm run desktop` | Build, then run the desktop app |
| `npm run dist:mac` | Build the `.dmg` (on macOS) |

## Hosting

- `.github/workflows/deploy-pages.yml` publishes `dist/` to GitHub Pages on every push to `main`. To turn it on once, go to **Settings → Pages → Source: GitHub Actions**.
- `.github/workflows/mac-dmg.yml` builds the `.dmg` on a macOS runner when run by hand or when you push a `v*` tag.
- `.github/workflows/ci.yml` type-checks, tests and builds every push.

## License

MIT
