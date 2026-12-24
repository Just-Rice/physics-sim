import * as THREE from 'three';
import { OrbitControls } from 'three/addons/controls/OrbitControls.js';
import { generateEnvironment, type EnvironmentResult } from './environment';
import type { SettingsStore } from '../app/settings';

function makeGridTexture(): THREE.CanvasTexture {
  const size = 512;
  const canvas = document.createElement('canvas');
  canvas.width = canvas.height = size;
  const g = canvas.getContext('2d')!;
  g.fillStyle = '#8c8c87';
  g.fillRect(0, 0, size, size);
  // subtle concrete-like noise
  const img = g.getImageData(0, 0, size, size);
  for (let i = 0; i < img.data.length; i += 4) {
    const n = (Math.random() - 0.5) * 10;
    img.data[i] += n; img.data[i + 1] += n; img.data[i + 2] += n;
  }
  g.putImageData(img, 0, 0);
  g.strokeStyle = 'rgba(40,40,40,0.35)';
  g.lineWidth = 3;
  g.strokeRect(0, 0, size, size);
  g.strokeStyle = 'rgba(40,40,40,0.14)';
  g.lineWidth = 1.5;
  for (let k = 1; k < 4; k++) {
    const p = (k * size) / 4;
    g.beginPath(); g.moveTo(p, 0); g.lineTo(p, size); g.stroke();
    g.beginPath(); g.moveTo(0, p); g.lineTo(size, p); g.stroke();
  }
  const tex = new THREE.CanvasTexture(canvas);
  tex.wrapS = tex.wrapT = THREE.RepeatWrapping;
  tex.colorSpace = THREE.SRGBColorSpace;
  tex.anisotropy = 8;
  return tex;
}

/** A floor that is dark teal in the middle and black everywhere else. The fade is
 * in the vertices, so the ray tracer draws the same floor. */
function lightPool(): THREE.BufferGeometry {
  const radii = [0, 1, 2, 3, 4.5, 6, 8, 10, 13, 16, 20, 25, 32, 700];
  const seg = 96;
  const pos: number[] = [], uv: number[] = [], normal: number[] = [], color: number[] = [], idx: number[] = [];
  const mid = new THREE.Color('#142a2e');
  for (const r of radii) {
    const f = Math.pow(1 - THREE.MathUtils.smoothstep(r, 0, 22), 2);
    for (let k = 0; k <= seg; k++) {
      const a = (k / seg) * Math.PI * 2, x = Math.cos(a) * r, y = Math.sin(a) * r;
      pos.push(x, y, 0);
      uv.push(x / 1000 + 0.5, y / 1000 + 0.5);
      normal.push(0, 0, 1);
      color.push(mid.r * f, mid.g * f, mid.b * f, 1);
    }
  }
  for (let i = 0; i < radii.length - 1; i++) {
    for (let k = 0; k < seg; k++) {
      const a = i * (seg + 1) + k, b = a + seg + 1;
      idx.push(a, b, b + 1, a, b + 1, a + 1);
    }
  }
  const g = new THREE.BufferGeometry();
  g.setAttribute('position', new THREE.Float32BufferAttribute(pos, 3));
  g.setAttribute('normal', new THREE.Float32BufferAttribute(normal, 3));
  g.setAttribute('uv', new THREE.Float32BufferAttribute(uv, 2));
  // Four numbers each: the ray tracer merges it with geometry that has four.
  g.setAttribute('color', new THREE.Float32BufferAttribute(color, 4));
  g.setIndex(idx);
  return g;
}

const FOV = 50;
/** How far the picture is raised, as a share of its height. */
const LIFT = 0.06;
/** Where the light runs out. */
const DARK = new THREE.Color('#020607');

/**
 * Owns the WebGL renderer, camera, controls, lights, environment and ground.
 * The path tracer reuses the same renderer, scene and camera.
 */
export class RasterRenderer {
  readonly renderer: THREE.WebGLRenderer;
  readonly scene = new THREE.Scene();
  readonly camera: THREE.PerspectiveCamera;
  readonly controls: OrbitControls;
  readonly sun: THREE.DirectionalLight;
  readonly hemi: THREE.HemisphereLight;
  readonly ground: THREE.Mesh;
  /** Objects that are UI helpers (gizmos, trails) and must be hidden from the path tracer. */
  readonly helpers = new THREE.Group();
  env: EnvironmentResult | null = null;
  private openFloor = new THREE.PlaneGeometry(1000, 1000);
  private poolFloor = lightPool();
  private plainGroundMat: THREE.MeshPhysicalMaterial;
  private gridGroundMat: THREE.MeshPhysicalMaterial;

  /** Highest pixel ratio we render at (screen density, capped at 2). */
  readonly maxPixelRatio = Math.min(window.devicePixelRatio || 1, 2);
  private ratio = this.maxPixelRatio;

  /** `lite`: phones and tablets get a smaller shadow map. */
  constructor(readonly container: HTMLElement, private settings: SettingsStore, opts: { lite?: boolean } = {}) {
    this.renderer = new THREE.WebGLRenderer({ antialias: true, powerPreference: 'high-performance', preserveDrawingBuffer: false });
    this.renderer.setPixelRatio(this.ratio);
    this.renderer.setSize(container.clientWidth, container.clientHeight);
    this.renderer.toneMapping = THREE.NeutralToneMapping;
    this.renderer.toneMappingExposure = settings.data.render.exposure;
    this.renderer.outputColorSpace = THREE.SRGBColorSpace;
    this.renderer.shadowMap.enabled = settings.data.render.shadows;
    this.renderer.shadowMap.type = THREE.PCFShadowMap;
    container.appendChild(this.renderer.domElement);

    this.camera = new THREE.PerspectiveCamera(FOV, container.clientWidth / container.clientHeight, 0.05, 2000);
    this.frameCamera(container.clientWidth, container.clientHeight);
    this.camera.position.set(7, 5, 9);
    this.controls = new OrbitControls(this.camera, this.renderer.domElement);
    this.controls.target.set(0, 1, 0);
    this.controls.enableDamping = true;
    this.controls.dampingFactor = 0.08;
    this.controls.maxPolarAngle = Math.PI * 0.495;
    this.controls.update();

    this.sun = new THREE.DirectionalLight(0xffffff, 3);
    this.sun.castShadow = true;
    const shadowRes = opts.lite ? 1024 : 2048;
    this.sun.shadow.mapSize.set(shadowRes, shadowRes);
    this.sun.shadow.bias = -0.0004;
    this.sun.shadow.normalBias = 0.02;
    this.sun.shadow.radius = 3;
    const sc = this.sun.shadow.camera;
    sc.left = -15; sc.right = 15; sc.top = 15; sc.bottom = -15; sc.near = 0.5; sc.far = 120;
    this.scene.add(this.sun, this.sun.target);

    this.hemi = new THREE.HemisphereLight(0xbfd6ff, 0x3a3530, 0.0);
    this.scene.add(this.hemi);

    const gridTex = makeGridTexture();
    gridTex.repeat.set(500, 500);
    this.gridGroundMat = new THREE.MeshPhysicalMaterial({ map: gridTex, roughness: 0.92, metalness: 0 });
    this.plainGroundMat = new THREE.MeshPhysicalMaterial({ color: '#83837f', roughness: 0.92, metalness: 0 });
    this.ground = new THREE.Mesh(this.openFloor, this.gridGroundMat);
    this.ground.rotation.x = -Math.PI / 2;
    this.ground.receiveShadow = true;
    this.ground.name = 'Ground';
    this.scene.add(this.ground);

    this.helpers.name = '__helpers';
    this.scene.add(this.helpers);

    this.applyEnvironment();
    this.applyGrid();

    window.addEventListener('resize', () => this.resize());
    // Some mobile browsers report the new size a moment after rotating.
    window.addEventListener('orientationchange', () => setTimeout(() => this.resize(), 250));
    settings.on((path) => {
      if (path === 'render.environment' || path === 'render.sunElevation' || path === 'render.sunAzimuth') this.applyEnvironment();
      if (path === 'render.exposure') this.renderer.toneMappingExposure = settings.data.render.exposure;
      if (path === 'render.shadows') {
        this.renderer.shadowMap.enabled = settings.data.render.shadows;
        this.scene.traverse((o) => {
          const m = (o as THREE.Mesh).material as THREE.Material | undefined;
          if (m) m.needsUpdate = true;
        });
      }
      if (path === 'render.showGrid') this.applyGrid();
    });
  }

  applyGrid(): void {
    this.ground.material = this.settings.data.render.showGrid ? this.gridGroundMat : this.plainGroundMat;
  }

  applyEnvironment(): void {
    const r = this.settings.data.render;
    const old = this.env?.texture;
    this.env = generateEnvironment(r.environment, r.sunElevation, r.sunAzimuth);
    // The quiet room has no walls: the floor fades into the dark a few steps
    // away, and the lamps light things without being seen.
    const quiet = r.environment === 'quiet';
    this.scene.background = quiet ? DARK : this.env.texture;
    this.ground.geometry = quiet ? this.poolFloor : this.openFloor;
    for (const m of [this.plainGroundMat, this.gridGroundMat]) {
      if (m.vertexColors !== quiet) m.needsUpdate = true;
      m.vertexColors = quiet;
      m.roughness = quiet ? 0.55 : 0.92;
      m.specularIntensity = quiet ? 0.25 : 1; // the lamps must not give the floor away
    }
    this.plainGroundMat.color.set(quiet ? '#ffffff' : '#83837f');
    this.scene.environment = this.env.texture;
    this.scene.environmentIntensity = 1;
    this.scene.backgroundIntensity = 1;
    // Directional light reproduces the sun for raster shadows.
    this.sun.color.copy(this.env.sunColor);
    this.sun.intensity = this.env.sunIntensity * 0.38;
    this.sun.visible = this.env.sunIntensity > 0.01;
    this.updateSunPosition();
    old?.dispose();
    this.onEnvironmentChange?.();
  }

  onEnvironmentChange?: () => void;

  /** Keep the shadow frustum centred where the user is looking. */
  updateSunPosition(): void {
    if (!this.env) return;
    const t = this.controls.target;
    const dist = Math.min(80, Math.max(12, this.camera.position.distanceTo(t) * 1.5));
    const sc = this.sun.shadow.camera;
    if (sc.right !== dist) {
      sc.left = -dist; sc.right = dist; sc.top = dist; sc.bottom = -dist;
      sc.far = dist * 6;
      sc.updateProjectionMatrix();
    }
    this.sun.target.position.copy(t);
    this.sun.position.copy(t).addScaledVector(this.env.sunDirection, dist * 2.5);
  }

  get pixelRatio(): number {
    return this.ratio;
  }

  /** Render at fewer pixels when the device can't keep up (adaptive resolution). */
  setPixelRatio(r: number): void {
    const next = Math.max(Math.min(1, this.maxPixelRatio), Math.min(this.maxPixelRatio, r));
    if (Math.abs(next - this.ratio) < 1e-3) return;
    this.ratio = next;
    this.renderer.setPixelRatio(next);
    this.resize();
  }

  /** Look a little low, so the middle of the scene sits above the words and the marble. */
  private frameCamera(w: number, h: number): void {
    this.camera.aspect = w / h;
    // An upright phone sees at least this much from side to side.
    const across = Math.tan(THREE.MathUtils.degToRad(19)) / this.camera.aspect;
    this.camera.fov = Math.min(75, Math.max(FOV, THREE.MathUtils.radToDeg(Math.atan(across)) * 2));
    this.camera.setViewOffset(w, h, 0, Math.round(h * LIFT), w, h);
  }

  resize(): void {
    const w = this.container.clientWidth;
    const h = this.container.clientHeight;
    this.frameCamera(w, h);
    this.renderer.setSize(w, h);
  }

  render(): void {
    this.updateSunPosition();
    this.renderer.render(this.scene, this.camera);
  }
}
