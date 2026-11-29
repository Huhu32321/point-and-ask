/**
 * Point-cloud wall viewer, ported from stone-by-stone's viewer (point cloud with a stone id per
 * point, ID-buffer picking), plus what point-and-ask needs:
 *   - per-stone state (selected / referenced by the AI / candidate) through a small data texture
 *   - a full-frame ID buffer: which stones are visible, where, and which stone is under a pixel
 *   - screenshots with the selection outlined, and with Set-of-Mark number labels
 *   - camera presets and a smooth fly-to
 */
import * as THREE from "three";
import { OrbitControls } from "three/examples/jsm/controls/OrbitControls.js";

export interface Stone {
  id: number;
  n_points: number;
  centroid_wall: [number, number, number];
  face_area: number;
  width: number;
  height: number;
  aspect_ratio: number;
  roughness_rms: number;
  colour_lab: [number, number, number];
  colour_std: number;
  colour_delta_e: number;
  recession: number;
  outline_wall: [number, number][];
}
export interface Neighbour { id: number; gap: number; dir: "left" | "right" | "above" | "below" }
export interface SceneData {
  meta: { n_points: number; bbox_min: number[]; bbox_max: number[] };
  stones: Stone[];
  byId: Map<number, Stone>;
  neighbours: Map<number, Neighbour[]>;
  centre: THREE.Vector3;
}
export interface View { position: [number, number, number]; target: [number, number, number] }
/** Stone visible in the current view: pixel count and a label anchor inside its mask (CSS px). */
export interface Visible { id: number; pixels: number; x: number; y: number }

export enum Mark { None = 0, Selected = 1, Referenced = 2, Candidate = 3 }

const VERT = /* glsl */ `
  attribute vec3 color;
  attribute float stoneId;
  uniform float uSize;
  uniform float uScale;
  varying vec3 vColor;
  varying float vId;
  void main() {
    vColor = color;
    vId = stoneId;
    vec4 mv = modelViewMatrix * vec4(position, 1.0);
    gl_PointSize = max(1.0, uSize * uScale / -mv.z);
    gl_Position = projectionMatrix * mv;
  }`;

const FRAG = /* glsl */ `
  uniform int uMode;          // 0 rgb, 3 picking (id buffer)
  uniform sampler2D uState;   // per-stone mark: r = 0 none, 1 selected, 2 referenced, 3 candidate
  uniform float uNumIds;
  uniform float uPulse;       // 0..1, candidate flashing
  uniform float uDim;         // dim stones that are not marked (when something is referenced)
  varying vec3 vColor;
  varying float vId;
  void main() {
    float id = floor(vId + 0.5);
    if (uMode == 3) {
      if (id < 0.5) discard;
      gl_FragColor = vec4(mod(id, 256.0) / 255.0, floor(id / 256.0) / 255.0, 1.0, 1.0);
      return;
    }
    vec3 c = vColor;
    float m = id < 0.5 ? 0.0 : floor(texture2D(uState, vec2((id + 0.5) / uNumIds, 0.5)).r * 255.0 + 0.5);
    if (m == 1.0) c = mix(c, vec3(1.0, 0.82, 0.1), 0.55);
    else if (m == 2.0) c = mix(c, vec3(0.1, 0.85, 1.0), 0.6);
    else if (m == 3.0) c = mix(c, vec3(1.0, 0.35, 0.8), 0.25 + 0.5 * uPulse);
    else c *= (1.0 - uDim);
    gl_FragColor = vec4(c, 1.0);
  }`;

export class WallScene {
  readonly renderer: THREE.WebGLRenderer;
  readonly camera = new THREE.PerspectiveCamera(45, 1, 0.01, 1000);
  readonly controls: OrbitControls;
  readonly scene = new THREE.Scene();
  data!: SceneData;
  private points: THREE.Points | null = null;
  private uniforms = {
    uSize: { value: 1.6 },
    uScale: { value: 1 },
    uMode: { value: 0 },
    uState: { value: null as THREE.DataTexture | null },
    uNumIds: { value: 1 },
    uPulse: { value: 0 },
    uDim: { value: 0 },
  };
  private state = new Uint8Array(1);
  private stateTex: THREE.DataTexture | null = null;
  private pickTarget = new THREE.WebGLRenderTarget(1, 1);
  private fly: { from: View; to: View; t0: number; ms: number } | null = null;
  private background = new THREE.Color(0xf4f3ef);
  onFrame: (() => void) | null = null;

  constructor(private host: HTMLElement) {
    this.renderer = new THREE.WebGLRenderer({ antialias: false, preserveDrawingBuffer: true });
    this.renderer.setPixelRatio(Math.min(window.devicePixelRatio, 2));
    host.appendChild(this.renderer.domElement);
    this.controls = new OrbitControls(this.camera, this.renderer.domElement);
    this.controls.enableDamping = true;
    const material = new THREE.ShaderMaterial({ vertexShader: VERT, fragmentShader: FRAG, uniforms: this.uniforms });
    this.material = material;
    this.scene.background = this.background;
    new ResizeObserver(() => this.resize()).observe(host);
    this.resize();
  }
  private material: THREE.ShaderMaterial;

  setBackground(hex: number) {
    this.background.setHex(hex);
  }

  resize() {
    const w = this.host.clientWidth || 1, h = this.host.clientHeight || 1;
    this.renderer.setSize(w, h);
    this.camera.aspect = w / h;
    this.camera.updateProjectionMatrix();
    this.uniforms.uScale.value = h * this.renderer.getPixelRatio() * 0.02;
  }

  async load(base: string) {
    const [meta, sdoc, buf, graph] = await Promise.all([
      fetch(base + "meta.json").then((r) => r.json()),
      fetch(base + "stones.json").then((r) => r.json()),
      fetch(base + "points.bin").then((r) => r.arrayBuffer()),
      fetch(base + "graph.json").then((r) => r.json()),
    ]);
    const n = meta.n_points as number;
    const q = new Uint16Array(buf, 0, n * 3);
    const rgb = new Uint8Array(buf, n * 6, n * 3);
    const ids = new Uint16Array(buf.slice(n * 9, n * 11));
    const lo = meta.bbox_min as number[], hi = meta.bbox_max as number[];
    const centre = lo.map((v, i) => (v + hi[i]) / 2);
    const pos = new Float32Array(n * 3);
    for (let i = 0; i < n * 3; i++) {
      const a = i % 3;
      pos[i] = lo[a] + (q[i] / 65535) * (hi[a] - lo[a]) - centre[a];
    }
    const g = new THREE.BufferGeometry();
    g.setAttribute("position", new THREE.BufferAttribute(pos, 3));
    g.setAttribute("color", new THREE.BufferAttribute(rgb, 3, true));
    g.setAttribute("stoneId", new THREE.BufferAttribute(new Float32Array(ids), 1));
    this.points = new THREE.Points(g, this.material);
    this.scene.add(this.points);

    const stones: Stone[] = sdoc.stones;
    const byId = new Map(stones.map((s) => [s.id, s]));
    const neighbours = new Map<number, Neighbour[]>(Object.entries(graph.neighbours as Record<string, Neighbour[]>).map(([k, v]) => [Number(k), v]));
    this.data = { meta, stones, byId, neighbours, centre: new THREE.Vector3(...centre) };

    const maxId = Math.max(0, ...byId.keys());
    this.state = new Uint8Array(maxId + 1);
    this.stateTex = new THREE.DataTexture(this.state, maxId + 1, 1, THREE.RedFormat, THREE.UnsignedByteType);
    this.stateTex.needsUpdate = true;
    this.uniforms.uState.value = this.stateTex;
    this.uniforms.uNumIds.value = maxId + 1;

    const span = Math.max(hi[0] - lo[0], hi[1] - lo[1]);
    this.camera.near = span / 1000;
    this.camera.far = span * 20;
    this.camera.updateProjectionMatrix();
    this.setView({ position: [0, 0, span * 1.2], target: [0, 0, 0] });
  }

  /** Stone centroid in scene (render) coordinates. */
  stoneWorld(id: number): THREE.Vector3 {
    const c = this.data.byId.get(id)!.centroid_wall;
    return new THREE.Vector3(c[0], c[1], c[2]).sub(this.data.centre);
  }

  // ---------- marks ----------
  setMarks(marks: Map<number, Mark>, dimOthers = false) {
    this.state.fill(0);
    for (const [id, m] of marks) if (id < this.state.length) this.state[id] = m;
    this.stateTex!.needsUpdate = true;
    this.uniforms.uDim.value = dimOthers ? 0.35 : 0;
  }

  // ---------- camera ----------
  getView(): View {
    return { position: this.camera.position.toArray() as View["position"], target: this.controls.target.toArray() as View["target"] };
  }
  setView(v: View) {
    this.fly = null;
    this.camera.position.set(...v.position);
    this.controls.target.set(...v.target);
    this.controls.update();
  }
  /** Smoothly move so that all `ids` are in view, looking at the wall from the front. */
  flyTo(ids: number[], ms = 900) {
    if (!ids.length) return;
    const box = new THREE.Box3();
    for (const id of ids) {
      const s = this.data.byId.get(id);
      if (!s) continue;
      for (const [x, y] of s.outline_wall) box.expandByPoint(new THREE.Vector3(x, y, s.centroid_wall[2]).sub(this.data.centre));
    }
    if (box.isEmpty()) return;
    const c = box.getCenter(new THREE.Vector3());
    const size = box.getSize(new THREE.Vector3());
    const fov = (this.camera.fov * Math.PI) / 180;
    // frame the stones with context around them: at least ~3 scene units of wall in view
    const need = Math.max(size.y * 1.6, (size.x * 1.6) / this.camera.aspect, 3);
    const dist = Math.max(need / (2 * Math.tan(fov / 2)), 1.2);
    // keep the current viewing direction if it is roughly frontal, else face the wall
    const dir = this.camera.position.clone().sub(this.controls.target).normalize();
    if (dir.z < 0.6) dir.set(0, 0, 1);
    const to: View = { position: c.clone().addScaledVector(dir, dist).toArray() as View["position"], target: c.toArray() as View["target"] };
    this.fly = { from: this.getView(), to, t0: performance.now(), ms };
  }

  // ---------- frame loop ----------
  start() {
    this.renderer.setAnimationLoop((t) => {
      if (this.fly) {
        const k = Math.min(1, (performance.now() - this.fly.t0) / this.fly.ms);
        const e = k < 0.5 ? 2 * k * k : 1 - (-2 * k + 2) ** 2 / 2;
        const lerp = (a: number[], b: number[]) => a.map((v, i) => v + (b[i] - v) * e) as [number, number, number];
        this.camera.position.set(...lerp(this.fly.from.position, this.fly.to.position));
        this.controls.target.set(...lerp(this.fly.from.target, this.fly.to.target));
        if (k >= 1) this.fly = null;
      }
      this.uniforms.uPulse.value = 0.5 + 0.5 * Math.sin(t / 180);
      this.controls.update();
      this.renderer.render(this.scene, this.camera);
      this.onFrame?.();
    });
  }
  get flying() {
    return !!this.fly;
  }

  // ---------- picking / ID buffer ----------
  /** Stone id under a CSS-pixel position of the canvas (0 = none). */
  pick(x: number, y: number): number {
    if (!this.points) return 0;
    const dpr = this.renderer.getPixelRatio();
    const w = this.renderer.domElement.width, h = this.renderer.domElement.height;
    this.camera.setViewOffset(w, h, Math.round(x * dpr), Math.round(y * dpr), 1, 1);
    const buf = new Uint8Array(4);
    this.withIdMode(() => {
      this.renderer.setRenderTarget(this.pickTarget);
      this.renderer.render(this.scene, this.camera);
      this.renderer.readRenderTargetPixels(this.pickTarget, 0, 0, 1, 1, buf);
      this.renderer.setRenderTarget(null);
    });
    this.camera.clearViewOffset();
    return buf[2] > 0 ? buf[0] + 256 * buf[1] : 0;
  }

  /** Full-frame stone ids at `w`×`h` (top-down rows). */
  idBuffer(w: number, h: number): Uint16Array {
    const rt = new THREE.WebGLRenderTarget(w, h);
    const buf = new Uint8Array(w * h * 4);
    const aspect = this.camera.aspect;
    this.camera.aspect = w / h;
    this.camera.updateProjectionMatrix();
    const scale = this.uniforms.uScale.value;
    this.uniforms.uScale.value = h * 0.02;
    this.withIdMode(() => {
      this.renderer.setRenderTarget(rt);
      this.renderer.render(this.scene, this.camera);
      this.renderer.readRenderTargetPixels(rt, 0, 0, w, h, buf);
      this.renderer.setRenderTarget(null);
    });
    this.uniforms.uScale.value = scale;
    this.camera.aspect = aspect;
    this.camera.updateProjectionMatrix();
    rt.dispose();
    const ids = new Uint16Array(w * h);
    for (let y = 0; y < h; y++)
      for (let x = 0; x < w; x++) {
        const i = ((h - 1 - y) * w + x) * 4; // GL rows are bottom-up
        ids[y * w + x] = buf[i + 2] > 0 ? buf[i] + 256 * buf[i + 1] : 0;
      }
    return ids;
  }

  private withIdMode(fn: () => void) {
    const bg = this.scene.background;
    this.uniforms.uMode.value = 3;
    this.scene.background = new THREE.Color(0, 0, 0);
    fn();
    this.uniforms.uMode.value = 0;
    this.scene.background = bg;
  }

  /** Render the current view at `w`×`h` to a canvas (colour). */
  renderColour(w: number, h: number): HTMLCanvasElement {
    const rt = new THREE.WebGLRenderTarget(w, h);
    const buf = new Uint8Array(w * h * 4);
    const aspect = this.camera.aspect;
    this.camera.aspect = w / h;
    this.camera.updateProjectionMatrix();
    const scale = this.uniforms.uScale.value;
    this.uniforms.uScale.value = h * 0.02;
    rt.texture.colorSpace = THREE.SRGBColorSpace;
    this.renderer.setRenderTarget(rt);
    this.renderer.render(this.scene, this.camera);
    this.renderer.readRenderTargetPixels(rt, 0, 0, w, h, buf);
    this.renderer.setRenderTarget(null);
    this.uniforms.uScale.value = scale;
    this.camera.aspect = aspect;
    this.camera.updateProjectionMatrix();
    rt.dispose();
    const c = document.createElement("canvas");
    c.width = w;
    c.height = h;
    const img = new ImageData(w, h);
    for (let y = 0; y < h; y++) img.data.set(buf.subarray((h - 1 - y) * w * 4, (h - y) * w * 4), y * w * 4);
    c.getContext("2d")!.putImageData(img, 0, 0);
    return c;
  }
}

/** Visible stones and a label anchor for each: the mask pixel farthest from the mask edge (approx). */
export function visibleStones(ids: Uint16Array, w: number, h: number, minPixels = 30): Visible[] {
  const acc = new Map<number, { n: number; sx: number; sy: number }>();
  for (let y = 0; y < h; y++)
    for (let x = 0; x < w; x++) {
      const id = ids[y * w + x];
      if (!id) continue;
      const a = acc.get(id) ?? { n: 0, sx: 0, sy: 0 };
      a.n++;
      a.sx += x;
      a.sy += y;
      acc.set(id, a);
    }
  // distance to the nearest pixel of another id, by a coarse two-pass chamfer transform
  const dist = new Float32Array(w * h).fill(1e9);
  for (let y = 0; y < h; y++)
    for (let x = 0; x < w; x++) {
      const i = y * w + x, id = ids[i];
      if (!id) { dist[i] = 0; continue; }
      if (x === 0 || y === 0 || x === w - 1 || y === h - 1 || ids[i - 1] !== id || ids[i + 1] !== id || ids[i - w] !== id || ids[i + w] !== id) dist[i] = 1;
    }
  for (let y = 1; y < h; y++) for (let x = 1; x < w; x++) { const i = y * w + x; dist[i] = Math.min(dist[i], dist[i - 1] + 1, dist[i - w] + 1); }
  for (let y = h - 2; y >= 0; y--) for (let x = w - 2; x >= 0; x--) { const i = y * w + x; dist[i] = Math.min(dist[i], dist[i + 1] + 1, dist[i + w] + 1); }
  const best = new Map<number, { d: number; x: number; y: number }>();
  for (let y = 0; y < h; y++)
    for (let x = 0; x < w; x++) {
      const i = y * w + x, id = ids[i];
      if (!id) continue;
      const b = best.get(id);
      if (!b || dist[i] > b.d) best.set(id, { d: dist[i], x, y });
    }
  const out: Visible[] = [];
  for (const [id, a] of acc) {
    if (a.n < minPixels) continue;
    const b = best.get(id)!;
    out.push({ id, pixels: a.n, x: b.x, y: b.y });
  }
  return out.sort((p, q) => p.id - q.id);
}

/** Outline the given stones in a colour image, using the matching ID buffer. */
export function outlineStones(c: HTMLCanvasElement, ids: Uint16Array, sel: Set<number>, colour = [255, 210, 20], thick = 2) {
  const w = c.width, h = c.height;
  const ctx = c.getContext("2d")!;
  const img = ctx.getImageData(0, 0, w, h);
  const edge = new Uint8Array(w * h);
  for (let y = 1; y < h - 1; y++)
    for (let x = 1; x < w - 1; x++) {
      const i = y * w + x;
      const s = sel.has(ids[i]);
      if (s && (!sel.has(ids[i - 1]) || !sel.has(ids[i + 1]) || !sel.has(ids[i - w]) || !sel.has(ids[i + w]))) edge[i] = 1;
    }
  for (let y = 0; y < h; y++)
    for (let x = 0; x < w; x++) {
      if (!edge[y * w + x]) continue;
      for (let dy = -thick + 1; dy < thick; dy++)
        for (let dx = -thick + 1; dx < thick; dx++) {
          const xx = x + dx, yy = y + dy;
          if (xx < 0 || yy < 0 || xx >= w || yy >= h) continue;
          const j = (yy * w + xx) * 4;
          img.data[j] = colour[0];
          img.data[j + 1] = colour[1];
          img.data[j + 2] = colour[2];
        }
    }
  ctx.putImageData(img, 0, 0);
}

/** Set-of-Mark: draw each visible stone's id at its label anchor. */
export function drawMarks(c: HTMLCanvasElement, vis: Visible[]) {
  const ctx = c.getContext("2d")!;
  const fs = Math.max(10, Math.round(c.height / 48));
  ctx.font = `600 ${fs}px system-ui, sans-serif`;
  ctx.textAlign = "center";
  ctx.textBaseline = "middle";
  for (const v of vis) {
    const t = String(v.id);
    const tw = ctx.measureText(t).width + 6;
    ctx.fillStyle = "rgb(0 0 0 / 0.72)";
    ctx.fillRect(v.x - tw / 2, v.y - fs / 2 - 2, tw, fs + 4);
    ctx.fillStyle = "#fff";
    ctx.fillText(t, v.x, v.y + 1);
  }
}
