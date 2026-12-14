/**
 * The three.js table: a walnut table top, the paper sheet with a breeze in one free
 * corner, brass pins, a pencil and an ink bottle, lit by one warm flickering light. Loaded
 * with a dynamic `import()` once the menu is already interactive, so three.js is never on
 * the cold-load path. Implements `TableView`; see `view.ts`.
 */
import {
  AmbientLight,
  CanvasTexture,
  CircleGeometry,
  Color,
  ConeGeometry,
  CylinderGeometry,
  InstancedMesh,
  Mesh,
  MeshBasicMaterial,
  MeshLambertMaterial,
  Object3D,
  PerspectiveCamera,
  PlaneGeometry,
  PointLight,
  RingGeometry,
  Scene,
  Shape,
  ShapeGeometry,
  SphereGeometry,
  SRGBColorSpace,
  Vector3,
  WebGLRenderer,
} from 'three';
import type { Texture } from 'three';
import { SHEET, breathe, insetAt, shotAt } from '../../menu/shots';
import type { InsetMove, Shot, ShotMove } from '../../menu/shots';
import type { SheetPaint } from './paper';
import type { TableDot, TableOverlay, TableView } from './view';

const FOV = 30;
const TILT = (13 * Math.PI) / 180;
const MAX_DOTS = 160;
/** Rings, flags and tally marks each have their own, smaller pool. */
const MAX_MARKS = 24;
/** A ring's stroke, as a share of its radius, centred on it (as the flat view strokes it). */
const RING_WIDTH = 0.22;
/** A flag in sheet units: pole height, cloth length and depth (as the flat view draws it). */
const FLAG = { pole: 12, fly: 8, drop: 5.5 };
/** Device pixel ratio caps, stepped down while frames run slow; past the last, the stage swaps to the flat table. */
const QUALITY = [2, 1.5, 1];
const DOT_COLOURS: Record<TableDot['side'], Color> = {
  a: new Color('#2f62c8'),
  b: new Color('#b8322a'),
  ink: new Color('#26313b'),
};

export interface SceneOptions {
  host: HTMLElement;
  /** The canvas and WebGL2 context to draw with (the stage created them to check WebGL). */
  gl: { canvas: HTMLCanvasElement; context: WebGL2RenderingContext };
  sheet: SheetPaint;
  wood: HTMLCanvasElement;
  initial: Shot;
  inset: number;
  ambient: boolean;
  /** WebGL went away (context lost); the caller falls back to the flat view. */
  onLost: () => void;
  /** Frames stayed slow at the lowest pixel ratio; the caller falls back to the flat view. */
  onSlow: () => void;
}

const world = (x: number, y: number): [number, number] => [x - SHEET.width / 2, SHEET.height / 2 - y];

function shadowTexture(): CanvasTexture {
  const c = document.createElement('canvas');
  c.width = 256;
  c.height = 160;
  const ctx = c.getContext('2d')!;
  ctx.filter = 'blur(14px)';
  ctx.fillStyle = '#000';
  ctx.fillRect(28, 28, 200, 104);
  return new CanvasTexture(c);
}

export function createTableScene(options: SceneOptions): TableView {
  const { host, sheet } = options;
  const renderer = new WebGLRenderer({ canvas: options.gl.canvas, context: options.gl.context, antialias: true, powerPreference: 'high-performance' });
  renderer.outputColorSpace = SRGBColorSpace;
  const canvas = renderer.domElement;
  canvas.className = 'table-3d';
  host.append(canvas);

  const scene = new Scene();
  scene.background = new Color('#1a100a');
  const camera = new PerspectiveCamera(FOV, 1, 10, 20_000);

  const anisotropy = Math.min(8, renderer.capabilities.getMaxAnisotropy());
  const texture = (source: HTMLCanvasElement): CanvasTexture => {
    const t = new CanvasTexture(source);
    t.colorSpace = SRGBColorSpace;
    t.anisotropy = anisotropy;
    return t;
  };
  const textures: Texture[] = [];

  // Table top.
  const woodTex = texture(options.wood);
  textures.push(woodTex);
  const table = new Mesh(new PlaneGeometry(SHEET.width * 3.2, SHEET.width * 1.6), new MeshLambertMaterial({ map: woodTex }));
  scene.add(table);

  // Shadow under the paper, pushed away from the light.
  const shadowTex = shadowTexture();
  textures.push(shadowTex);
  const shadow = new Mesh(
    new PlaneGeometry(SHEET.width * 1.28, SHEET.height * 1.38),
    new MeshBasicMaterial({ map: shadowTex, transparent: true, opacity: 0.62, depthWrite: false }),
  );
  shadow.position.set(16, -14, 0.2);
  scene.add(shadow);

  // The sheet, subdivided so its free corner can lift.
  const paperTex = texture(sheet.canvas);
  textures.push(paperTex);
  const paperGeo = new PlaneGeometry(SHEET.width, SHEET.height, 44, 26);
  const paper = new Mesh(paperGeo, new MeshLambertMaterial({ map: paperTex, transparent: true, alphaTest: 0.4 }));
  paper.position.z = 0.6;
  scene.add(paper);
  const rest = Float32Array.from(paperGeo.attributes.position!.array as Float32Array);
  const corner = { x: SHEET.width / 2, y: -SHEET.height / 2 };
  const lifted: number[] = [];
  for (let i = 0; i < rest.length; i += 3) {
    if (Math.hypot(rest[i]! - corner.x, rest[i + 1]! - corner.y) < 190) lifted.push(i);
  }

  // Props: brass pins on three corners, a pencil and an ink bottle on the wood.
  const brass = new MeshLambertMaterial({ color: '#b08a4a', emissive: '#2a1a08' });
  for (const [x, y] of [[14, 14], [SHEET.width - 14, 14], [14, SHEET.height - 14]] as const) {
    const pin = new Mesh(new SphereGeometry(5, 12, 8), brass);
    const [wx, wy] = world(x, y);
    pin.position.set(wx, wy, 2.5);
    pin.scale.z = 0.5;
    scene.add(pin);
  }
  const pencil = new Mesh(new CylinderGeometry(4.2, 4.2, 240, 6), new MeshLambertMaterial({ color: '#5a3d22' }));
  const tip = new Mesh(new ConeGeometry(4.2, 18, 6), new MeshLambertMaterial({ color: '#d9b98c' }));
  tip.position.y = 129;
  pencil.add(tip);
  const [px, py] = world(SHEET.width + 70, SHEET.height * 0.66);
  pencil.position.set(px, py, 4.5);
  pencil.rotation.z = 0.32;
  scene.add(pencil);
  const bottle = new Mesh(new CylinderGeometry(26, 30, 40, 24), new MeshLambertMaterial({ color: '#141a22', emissive: '#05070a' }));
  bottle.rotation.x = Math.PI / 2;
  const [bx, by] = world(SHEET.width + 52, 46);
  bottle.position.set(bx, by, 20);
  scene.add(bottle);

  // Light: a warm candle off the upper left and a dim cool fill.
  scene.add(new AmbientLight('#aab0c0', 1.25));
  const candle = new PointLight('#ffe2bc', 2.1, 0, 0);
  candle.position.set(-SHEET.width * 0.55, SHEET.height * 0.75, 900);
  scene.add(candle);

  // Dots on the paper.
  const marks = (geometry: ConstructorParameters<typeof InstancedMesh>[0], opacity: number, z: number, count = MAX_DOTS): InstancedMesh => {
    const mesh = new InstancedMesh(geometry, new MeshBasicMaterial({ color: '#ffffff', transparent: true, opacity, depthWrite: false }), count);
    mesh.count = 0;
    mesh.position.z = z;
    mesh.frustumCulled = false;
    scene.add(mesh);
    return mesh;
  };
  const dots = marks(new CircleGeometry(1, 14), 0.92, 1.4);
  // Point rings: a pale wash in the holder's colour, and the ring itself.
  const ringWashes = marks(new CircleGeometry(1, 32), 0.2, 1.3, MAX_MARKS);
  const rings = marks(new RingGeometry(1 - RING_WIDTH / 2, 1 + RING_WIDTH / 2, 40), 0.95, 1.35, MAX_MARKS);
  // Flags: an ink pole and the cloth, standing on their point (the geometry's origin).
  const flagPoles = marks(new PlaneGeometry(0.9, FLAG.pole + 1).translate(0, (FLAG.pole - 1) / 2, 0), 0.95, 1.5, MAX_MARKS);
  const pennant = new Shape();
  pennant.moveTo(0, FLAG.pole);
  pennant.lineTo(FLAG.fly, FLAG.pole - FLAG.drop / 2);
  pennant.lineTo(0, FLAG.pole - FLAG.drop);
  pennant.closePath();
  const flagCloths = marks(new ShapeGeometry(pennant), 0.97, 1.55, MAX_MARKS);
  const tallyMarks = marks(new PlaneGeometry(0.6, 3.2), 0.95, 1.45, MAX_MARKS);
  const proxy = new Object3D();
  let dotProvider: ((now: number) => readonly TableDot[]) | null = null;

  const overlays = new Set<Mesh>();

  let overlayLayer = 0;

  let width = 1;
  let height = 1;
  let insetMove: InsetMove = { from: options.inset, to: options.inset, start: 0, duration: 0 };
  /** The camera's tilt off straight down; a landing on a match eases it to 0, so the paper faces the screen as the game's map does. */
  let tiltMove: InsetMove = { from: TILT, to: TILT, start: 0, duration: 0 };
  let ambient = options.ambient;
  let quality = 0;
  let move: ShotMove = { from: options.initial, to: options.initial, start: 0, duration: 0 };
  let disposed = false;
  let lost = false;
  let lastFrame = performance.now();
  let dirty = true;

  function resize(): void {
    width = Math.max(1, host.clientWidth);
    height = Math.max(1, host.clientHeight);
    renderer.setPixelRatio(Math.min(window.devicePixelRatio || 1, QUALITY[Math.min(quality, QUALITY.length - 1)]!));
    renderer.setSize(width, height, false);
    dirty = true;
  }

  function place(shot: Shot, now = performance.now()): void {
    const inset = insetAt(insetMove, now);
    const region = Math.max(1, width - inset);
    const tanV = Math.tan((FOV * Math.PI) / 360);
    const byWidth = (shot.width * height) / (2 * region * tanV);
    const byHeight = (shot.width * (SHEET.height / SHEET.width)) / (2 * tanV);
    const d = Math.max(byWidth, byHeight);
    const [tx, ty] = world(shot.x, shot.y);
    camera.aspect = width / height;
    const tilt = insetAt(tiltMove, now);
    camera.position.set(tx, ty - d * Math.sin(tilt), d * Math.cos(tilt));
    camera.up.set(0, 1, 0);
    camera.lookAt(tx, ty, 0);
    camera.setViewOffset(width, height, -inset / 2, 0, width, height);
    camera.updateProjectionMatrix();
  }

  function current(now = performance.now()): Shot {
    const base = shotAt(move, now);
    return ambient && now >= move.start + move.duration ? breathe(base, now - move.start - move.duration) : base;
  }

  function animate(now: number): void {
    const t = now / 1000;
    if (ambient) {
      candle.intensity = 2.1 * (1 + 0.035 * Math.sin(t * 2.3) + 0.022 * Math.sin(t * 5.7 + 1.3) + 0.012 * Math.sin(t * 13.1));
      const gust = Math.max(0, Math.sin(t * 0.55) * Math.sin(t * 0.21 + 0.6)) ** 2;
      const pos = paperGeo.attributes.position!;
      const arr = pos.array as Float32Array;
      for (const i of lifted) {
        const dist = Math.hypot(rest[i]! - corner.x, rest[i + 1]! - corner.y);
        const f = Math.max(0, 1 - dist / 190) ** 2.2;
        arr[i + 2] = f * (7 * gust + 0.8 * Math.sin(t * 3.1 + dist * 0.04));
      }
      pos.needsUpdate = true;
      paperGeo.computeVertexNormals();
    }
    const pools = [dots, ringWashes, rings, flagPoles, flagCloths, tallyMarks];
    for (const pool of pools) pool.count = 0;
    const put = (pool: InstancedMesh, x: number, y: number, scale: number, colour: Color, limit: number): void => {
      if (pool.count >= limit) return;
      proxy.position.set(x, y, 0);
      proxy.scale.set(scale, scale, 1);
      proxy.updateMatrix();
      pool.setMatrixAt(pool.count, proxy.matrix);
      pool.setColorAt(pool.count, colour);
      pool.count++;
    };
    if (dotProvider) {
      for (const dot of dotProvider(now)) {
        const [x, y] = world(dot.x, dot.y);
        const r = dot.r ?? 2.6;
        const colour = DOT_COLOURS[dot.side];
        switch (dot.shape) {
          case 'ring':
            put(ringWashes, x, y, r, colour, MAX_MARKS);
            put(rings, x, y, r, colour, MAX_MARKS);
            break;
          case 'flag':
            put(flagPoles, x, y, 1, DOT_COLOURS.ink, MAX_MARKS);
            put(flagCloths, x, y, 1, colour, MAX_MARKS);
            break;
          case 'tally':
            put(tallyMarks, x, y, r, colour, MAX_MARKS);
            break;
          default:
            put(dots, x, y, r, colour, MAX_DOTS);
        }
      }
    }
    for (const pool of pools) {
      if (pool.count === 0) continue;
      pool.instanceMatrix.needsUpdate = true;
      if (pool.instanceColor) pool.instanceColor.needsUpdate = true;
    }
  }

  /**
   * Watch frame times in one-second windows. A window averaging slower than ~45 fps steps
   * the pixel ratio down; past the last step the scene gives up and asks for the flat table.
   */
  /** Shader compiles and texture uploads stall the first frames; judge speed only after them. */
  let windowStart = performance.now() + 2000;
  let windowFrames = 0;
  function adapt(now: number): void {
    const dt = now - lastFrame;
    lastFrame = now;
    if (document.hidden || dt > 1500) { windowStart = now; windowFrames = 0; return; }
    if (now < windowStart) return;
    windowFrames++;
    const span = now - windowStart;
    if (span < 1000) return;
    const mean = span / windowFrames;
    windowStart = now;
    windowFrames = 0;
    if (mean <= 22) return;
    quality++;
    canvas.dataset.quality = String(quality);
    if (quality >= QUALITY.length) options.onSlow();
    else resize();
  }

  function tick(now: number): void {
    if (disposed || lost) return;
    requestAnimationFrame(tick);
    if (document.hidden) return;
    const moving = now < Math.max(move.start + move.duration, insetMove.start + insetMove.duration, tiltMove.start + tiltMove.duration) + 50;
    if (!ambient && !moving && !dirty && !dotProvider) { lastFrame = now; windowStart = now; windowFrames = 0; return; }
    adapt(now);
    place(current(now), now);
    animate(now);
    renderer.render(scene, camera);
    dirty = false;
    if (!canvas.classList.contains('ready')) {
      canvas.classList.add('ready');
    }
  }

  canvas.addEventListener('webglcontextlost', (event) => {
    event.preventDefault();
    lost = true;
    // Releasing the context on dispose fires this too; that is not a loss to recover from.
    if (!disposed) options.onLost();
  });
  const onResize = (): void => resize();
  window.addEventListener('resize', onResize);
  resize();
  requestAnimationFrame(tick);

  return {
    kind: '3d',
    element: canvas,
    frame(shot, ms, via) {
      const now = performance.now();
      move = { from: current(now), to: shot, ...(via && ms > 0 ? { via } : {}), start: now, duration: ms };
      dirty = true;
    },
    current: () => current(),
    setInset(px, ms = 0) {
      const now = performance.now();
      insetMove = { from: insetAt(insetMove, now), to: px, start: now, duration: ms };
      dirty = true;
    },
    setAmbient(on) { ambient = on; dirty = true; },
    setTopDown(ms) {
      const now = performance.now();
      tiltMove = { from: insetAt(tiltMove, now), to: 0, start: now, duration: ms };
      dirty = true;
    },
    setDots(provider) { dotProvider = provider; dirty = true; },
    addOverlay(source, rect) {
      const tex = texture(source);
      // Lit like the paper under it, so paper-coloured halos and washes match the sheet instead of glowing.
      const material = new MeshLambertMaterial({ map: tex, transparent: true, opacity: 0, depthWrite: false });
      const mesh = new Mesh(new PlaneGeometry(rect.width, rect.height), material);
      const [x, y] = world(rect.x + rect.width / 2, rect.y + rect.height / 2);
      // Each new overlay sits a little above every earlier one, even after some are disposed, so none share a depth.
      mesh.position.set(x, y, 0.9 + (overlayLayer++ % 40) * 0.01);
      // Drawn after the paper (both are transparent, and the paper's sort position is not reliably behind a
      // sheet-sized overlay centred on it), so the paper never covers an overlay.
      mesh.renderOrder = 1;
      scene.add(mesh);
      overlays.add(mesh);
      let fadeFrom = 0;
      let fadeTo = 0;
      let fadeStart = 0;
      let fadeMs = 0;
      const step = (now: number): void => {
        const k = fadeMs <= 0 ? 1 : Math.min(1, (now - fadeStart) / fadeMs);
        material.opacity = fadeFrom + (fadeTo - fadeFrom) * k;
        mesh.visible = material.opacity > 0.001;
        dirty = true;
        if (k < 1 && !disposed) requestAnimationFrame(step);
      };
      const overlay: TableOverlay = {
        fade(opacity, ms) {
          fadeFrom = material.opacity;
          fadeTo = opacity;
          fadeStart = performance.now();
          fadeMs = ms;
          requestAnimationFrame(step);
        },
        refresh() { tex.needsUpdate = true; dirty = true; },
        dispose() {
          scene.remove(mesh);
          overlays.delete(mesh);
          mesh.geometry.dispose();
          material.dispose();
          tex.dispose();
          dirty = true;
        },
      };
      mesh.visible = false;
      return overlay;
    },
    project(x, y) {
      place(current());
      const [wx, wy] = world(x, y);
      const v = new Vector3(wx, wy, 0.6).project(camera);
      return { x: ((v.x + 1) / 2) * width, y: ((1 - v.y) / 2) * height };
    },
    dispose() {
      disposed = true;
      window.removeEventListener('resize', onResize);
      for (const t of textures) t.dispose();
      scene.traverse((object) => {
        // Instanced pools also hold per-instance matrix and colour buffers.
        if (object instanceof InstancedMesh) object.dispose();
        const mesh = object as Mesh;
        mesh.geometry?.dispose();
        const material = mesh.material as MeshBasicMaterial | MeshLambertMaterial | undefined;
        material?.dispose?.();
      });
      renderer.dispose();
      // Browsers cap live WebGL contexts; give this one back rather than wait for collection.
      renderer.forceContextLoss();
      canvas.remove();
    },
  };
}
