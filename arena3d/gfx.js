// Rendering look for the arena: procedural PBR surfaces, sky + image-based
// light, atmosphere, post-processing, and the quality levels that keep all of
// it playable on integrated graphics.
//
// Nothing in here affects gameplay. Collision, hit detection and movement live
// in arena3d.js and do not read anything from this file.
import * as THREE from "three";
import { UnrealBloomPass } from "three/addons/postprocessing/UnrealBloomPass.js";
import { FullScreenQuad } from "three/addons/postprocessing/Pass.js";

// The teams spawn at the two X ends, so the sun sits almost exactly on the Z
// axis: neither side has to fight the other with the sun in its eyes.
export const SUN_DIR = new THREE.Vector3(0.1, 0.5, -0.86).normalize();
export const HORIZON_COLOR = 0xe9b98a;

// ---------- quality levels ----------
export const QUALITY_ORDER = ["low", "medium", "high"];
export const QUALITY = {
  low:    { maxPixelRatio: 1,    post: false, samples: 0, ao: false, motionBlur: false, reflections: false, grass: 3500,  shadow: 1024, fireSteps: 8,  pointLights: false },
  medium: { maxPixelRatio: 1,    post: true,  samples: 2, ao: false, motionBlur: false, reflections: false, grass: 14000,  shadow: 1024, fireSteps: 12, pointLights: true },
  high:   { maxPixelRatio: 1.5,  post: true,  samples: 4, ao: true,  motionBlur: true,  reflections: true,  grass: 26000, shadow: 2048, fireSteps: 20, pointLights: true },
};
const QUALITY_KEY = "neegy_gfx_quality";      // what the player picked ("auto" or a level)
const QUALITY_AUTO_KEY = "neegy_gfx_auto";    // what auto settled on last time

function readStore(key) { try { return localStorage.getItem(key); } catch { return null; } }
function writeStore(key, value) { try { localStorage.setItem(key, value); } catch { /* private mode */ } }

export function getQualityChoice() {
  const fromUrl = new URLSearchParams(location.search).get("gfx");
  if (QUALITY[fromUrl]) return fromUrl;
  const saved = readStore(QUALITY_KEY);
  return QUALITY[saved] ? saved : "auto";
}
export function setQualityChoice(choice) { writeStore(QUALITY_KEY, choice); }

export function guessQuality(renderer) {
  const saved = readStore(QUALITY_AUTO_KEY);
  if (QUALITY[saved]) return saved;
  const gl = renderer.getContext();
  const info = gl.getExtension("WEBGL_debug_renderer_info");
  const name = info ? String(gl.getParameter(info.UNMASKED_RENDERER_WEBGL)) : "";
  if (/swiftshader|llvmpipe|basic render/i.test(name)) return "low";
  // integrated and mobile parts start in the middle and can still drop from there
  if (/intel(?!.*\barc\b)|mali|adreno|powervr|radeon\(tm\) graphics/i.test(name)) return "medium";
  return "high";
}
export function rememberAutoQuality(level) { writeStore(QUALITY_AUTO_KEY, level); }

// ---------- procedural noise ----------
// Seeded so every load (and every player) gets the same surfaces, and
// periodic so the textures tile without a seam.
function hash2(ix, iy, seed) {
  let h = Math.imul(ix, 374761393) ^ Math.imul(iy, 668265263) ^ Math.imul(seed, 1274126177);
  h = Math.imul(h ^ (h >>> 13), 1274126177);
  return ((h ^ (h >>> 16)) >>> 0) / 4294967295;
}
export function valueNoise(x, y, period, seed) {
  const ix = Math.floor(x), iy = Math.floor(y);
  let fx = x - ix, fy = y - iy;
  fx = fx * fx * (3 - 2 * fx); fy = fy * fy * (3 - 2 * fy);
  const wrap = (v) => ((v % period) + period) % period;
  const x0 = wrap(ix), x1 = wrap(ix + 1), y0 = wrap(iy), y1 = wrap(iy + 1);
  const a = hash2(x0, y0, seed), b = hash2(x1, y0, seed), c = hash2(x0, y1, seed), d = hash2(x1, y1, seed);
  return a + (b - a) * fx + (c - a) * fy + (a - b - c + d) * fx * fy;
}
// u/v in 0..1, returns roughly 0..1
export function fbm(u, v, freq, octaves, seed) {
  let sum = 0, amp = 0.5, total = 0;
  for (let o = 0; o < octaves; o++) {
    sum += valueNoise(u * freq, v * freq, freq, seed + o * 17) * amp;
    total += amp;
    amp *= 0.5; freq *= 2;
  }
  return sum / total;
}
export function mulberry(seed) {
  return () => {
    seed = (seed + 0x6d2b79f5) | 0;
    let t = Math.imul(seed ^ (seed >>> 15), 1 | seed);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}
const clamp01 = (v) => (v < 0 ? 0 : v > 1 ? 1 : v);
const smooth = (a, b, v) => { const t = clamp01((v - a) / (b - a)); return t * t * (3 - 2 * t); };
const mix3 = (a, b, t) => [a[0] + (b[0] - a[0]) * t, a[1] + (b[1] - a[1]) * t, a[2] + (b[2] - a[2]) * t];

// One sampler describes a surface -- height, albedo and roughness at a point --
// and this turns it into matching albedo / normal / roughness maps. Deriving
// the normals from the same height the colour used is what makes mortar lines
// and plank gaps actually catch the light instead of being painted on.
function makeSurface(size, strength, sample) {
  const height = new Float32Array(size * size);
  const albedo = new Uint8Array(size * size * 4);
  const rough = new Uint8Array(size * size * 4);
  const normal = new Uint8Array(size * size * 4);
  for (let y = 0; y < size; y++) {
    for (let x = 0; x < size; x++) {
      const i = y * size + x;
      const s = sample(x / size, y / size);
      height[i] = s.h;
      for (let k = 0; k < 3; k++) albedo[i * 4 + k] = clamp01(s.c[k]) * 255;
      albedo[i * 4 + 3] = 255;
      rough[i * 4] = 255;
      rough[i * 4 + 1] = clamp01(s.r) * 255;             // three reads roughness from G
      rough[i * 4 + 2] = clamp01(s.m ?? 0) * 255;        // and metalness from B
      rough[i * 4 + 3] = 255;
    }
  }
  for (let y = 0; y < size; y++) {
    for (let x = 0; x < size; x++) {
      const i = y * size + x;
      const l = height[y * size + ((x + size - 1) % size)], r = height[y * size + ((x + 1) % size)];
      const d = height[((y + size - 1) % size) * size + x], u = height[((y + 1) % size) * size + x];
      const nx = (l - r) * strength, ny = (d - u) * strength;
      const inv = 1 / Math.hypot(nx, ny, 1);
      normal[i * 4] = (nx * inv * 0.5 + 0.5) * 255;
      normal[i * 4 + 1] = (ny * inv * 0.5 + 0.5) * 255;
      normal[i * 4 + 2] = (inv * 0.5 + 0.5) * 255;
      normal[i * 4 + 3] = 255;
    }
  }
  const tex = (data, srgb) => {
    const t = new THREE.DataTexture(data, size, size, THREE.RGBAFormat);
    t.wrapS = t.wrapT = THREE.RepeatWrapping;
    t.magFilter = THREE.LinearFilter;
    t.minFilter = THREE.LinearMipmapLinearFilter;
    t.generateMipmaps = true;
    t.anisotropy = 4;
    if (srgb) t.colorSpace = THREE.SRGBColorSpace;
    t.needsUpdate = true;
    return t;
  };
  return { map: tex(albedo, true), normalMap: tex(normal), roughnessMap: tex(rough) };
}

// Clones share the pixels, so a different repeat per wall costs nothing on the GPU.
export function surfaceMaterial(surface, repeatX, repeatY, extra = {}) {
  const at = (t) => { const c = t.clone(); c.repeat.set(repeatX, repeatY); c.needsUpdate = true; return c; };
  return new THREE.MeshStandardMaterial({
    map: at(surface.map), normalMap: at(surface.normalMap), roughnessMap: at(surface.roughnessMap),
    roughness: 1, metalness: 0, ...extra,
  });
}

export function buildSurfaces() {
  const ground = makeSurface(512, 5, (u, v) => {
    const big = fbm(u, v, 4, 4, 1), fine = fbm(u, v, 32, 3, 2), blades = valueNoise(u * 128, v * 48, 1e9, 3);
    const dirt = smooth(0.52, 0.66, big);
    const grass = mix3([0.16, 0.25, 0.07], [0.36, 0.42, 0.13], fine * 0.7 + blades * 0.3);
    const soil = mix3([0.24, 0.17, 0.1], [0.44, 0.34, 0.21], fine);
    return { h: fine * 0.6 + blades * 0.25 * (1 - dirt) + big * 0.4, c: mix3(grass, soil, dirt), r: 0.95 - dirt * 0.1 };
  });
  const asphalt = makeSurface(512, 1.3, (u, v) => {
    const grit = valueNoise(u * 170, v * 170, 170, 5), wear = fbm(u, v, 5, 4, 6);
    const ridge = Math.abs(fbm(u, v, 6, 4, 9) - 0.5);
    const crack = 1 - smooth(0, 0.012, ridge);
    const base = 0.2 + grit * 0.09 + wear * 0.14;
    return { h: grit * 0.5 + wear * 0.4 - crack * 0.9, c: [base * (1 - crack * 0.6), base * (1 - crack * 0.6), base * 0.96 * (1 - crack * 0.6)], r: 0.78 + grit * 0.18 };
  });
  // neutral, so each building can tint it with its own wall colour
  const brick = makeSurface(512, 5, (u, v) => {
    const rows = 10, cols = 5;
    const row = Math.floor(v * rows), fv = v * rows - row;
    const cu = u * cols + (row % 2) * 0.5, col = Math.floor(cu), fu = cu - col;
    const edge = Math.min(Math.min(fu, 1 - fu) * 2.0, Math.min(fv, 1 - fv));
    const body = smooth(0.05, 0.13, edge + (fbm(u, v, 32, 2, 11) - 0.5) * 0.05);
    const tone = 0.68 + hash2(((col % cols) + cols) % cols, row, 12) * 0.32;
    const grit = fbm(u, v, 48, 3, 13), stain = fbm(u, v, 3, 4, 14);
    const t = tone * (0.75 + grit * 0.4) * (0.75 + stain * 0.45);
    return { h: body * 0.9 + grit * 0.25, c: mix3([0.42, 0.39, 0.35], [t, t, t], body), r: 0.8 + grit * 0.18 };
  });
  const shingle = makeSurface(256, 5, (u, v) => {
    const rows = 9, cols = 8;
    const row = Math.floor(v * rows), fv = v * rows - row;
    const cu = u * cols + (row % 2) * 0.5, col = Math.floor(cu), fu = cu - col;
    const gap = smooth(0.0, 0.07, Math.min(fu, 1 - fu));
    const tone = 0.6 + hash2(((col % cols) + cols) % cols, row, 21) * 0.4;
    const grit = fbm(u, v, 32, 3, 22);
    const t = tone * (0.7 + grit * 0.5) * (0.45 + 0.55 * gap) * (0.65 + 0.35 * smooth(0, 0.2, fv));
    return { h: (1 - fv) * 0.9 * gap + grit * 0.15, c: [t, t, t], r: 0.85 };
  });
  const wood = makeSurface(256, 4, (u, v) => {
    const planks = 5, p = Math.floor(v * planks), fv = v * planks - p;
    const gap = smooth(0.0, 0.05, Math.min(fv, 1 - fv));
    const grain = valueNoise(u * 6 + hash2(p, 1, 31) * 9, v * 90, 1e9, 32) * 0.6 + valueNoise(u * 24, v * 160, 1e9, 33) * 0.4;
    const nail = Math.hypot(((u + (p % 2) * 0.5) % 1 - 0.08) * 5, fv - 0.5) < 0.09 ? 1 : 0;
    const c = mix3([0.34, 0.18, 0.08], [0.72, 0.46, 0.22], grain * 0.8 + hash2(p, 2, 34) * 0.2);
    return { h: gap * 0.8 + grain * 0.3 + nail * 0.3, c: nail ? [0.25, 0.24, 0.23] : [c[0] * (0.35 + 0.65 * gap), c[1] * (0.35 + 0.65 * gap), c[2] * (0.35 + 0.65 * gap)], r: nail ? 0.4 : 0.72 + grain * 0.2 };
  });
  const metal = makeSurface(256, 2.5, (u, v) => {
    const rust = smooth(0.52, 0.68, fbm(u, v, 4, 5, 41)), grit = fbm(u, v, 48, 2, 42);
    const scratch = smooth(0.86, 0.95, valueNoise(u * 5, v * 120, 1e9, 43)) * 0.25;
    const paint = 0.52 + grit * 0.1 + scratch;
    return { h: rust * (0.3 + grit * 0.6) - scratch * 0.4, c: mix3([paint * 0.95, paint, paint * 1.03], [0.38 + grit * 0.18, 0.18 + grit * 0.08, 0.07], rust), r: 0.38 + rust * 0.5 + grit * 0.1, m: 0.75 * (1 - rust) };
  });
  const rock = makeSurface(256, 6, (u, v) => {
    const a = fbm(u, v, 5, 5, 51), ridge = Math.abs(fbm(u, v, 7, 4, 52) - 0.5) * 2;
    const t = 0.45 + a * 0.5 - (1 - smooth(0, 0.14, ridge)) * 0.2;
    return { h: a * 0.7 + ridge * 0.6, c: [t, t * 0.98, t * 0.95], r: 0.9 };
  });
  return { ground, asphalt, brick, shingle, wood, metal, rock };
}

// Large-scale noise shared by the shaders: puddle shapes, dirt patches, grass density.
export function buildNoiseTexture() {
  const size = 256, data = new Uint8Array(size * size * 4);
  for (let y = 0; y < size; y++) for (let x = 0; x < size; x++) {
    const i = (y * size + x) * 4, u = x / size, v = y / size;
    data[i] = smooth(0.25, 0.75, fbm(u, v, 4, 4, 71)) * 255;
    data[i + 1] = smooth(0.25, 0.75, fbm(u, v, 8, 3, 72)) * 255;
    data[i + 2] = fbm(u, v, 32, 3, 73) * 255;
    data[i + 3] = 255;
  }
  const t = new THREE.DataTexture(data, size, size, THREE.RGBAFormat);
  t.wrapS = t.wrapT = THREE.RepeatWrapping;
  t.magFilter = THREE.LinearFilter;
  t.minFilter = THREE.LinearMipmapLinearFilter;
  t.generateMipmaps = true;
  t.needsUpdate = true;
  return t;
}

// ---------- atmosphere ----------
// Replaces three's flat fog for every material at once: haze that warms up
// toward the sun, plus a thin mist that hugs the ground. Must run before the
// first material compiles. fogColor is scaled rather than using a second
// absolute colour, because three hands it over in a different colour space
// depending on whether we are drawing to the screen or to a render target.
export function installAtmosphere() {
  const sunGlsl = `vec3(${SUN_DIR.x.toFixed(4)}, ${SUN_DIR.y.toFixed(4)}, ${SUN_DIR.z.toFixed(4)})`;
  THREE.ShaderChunk.fog_pars_vertex = `
#ifdef USE_FOG
  varying float vFogDepth;
  varying vec3 vFogRay;
  varying float vFogY;
#endif`;
  THREE.ShaderChunk.fog_vertex = `
#ifdef USE_FOG
  vFogDepth = - mvPosition.z;
  // viewMatrix is rigid, so its transpose undoes the rotation
  mat3 fogInvView = transpose( mat3( viewMatrix ) );
  vFogRay = fogInvView * mvPosition.xyz;
  vFogY = vFogRay.y - ( fogInvView * viewMatrix[ 3 ].xyz ).y;
#endif`;
  THREE.ShaderChunk.fog_pars_fragment = `
#ifdef USE_FOG
  uniform vec3 fogColor;
  varying float vFogDepth;
  varying vec3 vFogRay;
  varying float vFogY;
  uniform float fogNear;
  uniform float fogFar;
#endif`;
  THREE.ShaderChunk.fog_fragment = `
#ifdef USE_FOG
  float fogDist = length( vFogRay );
  float fogSun = pow( max( dot( vFogRay / max( fogDist, 0.001 ), ${sunGlsl} ), 0.0 ), 5.0 );
  float fogFactor = smoothstep( fogNear, fogFar, vFogDepth ) * 0.72;
  float fogMist = ( 1.0 - exp( - fogDist * 0.0065 ) ) * exp( - max( vFogY, 0.0 ) * 0.28 ) * 0.5;
  fogFactor = 1.0 - ( 1.0 - fogFactor ) * ( 1.0 - fogMist );
  gl_FragColor.rgb = mix( gl_FragColor.rgb, fogColor * mix( vec3( 0.86, 0.9, 1.04 ), vec3( 1.15, 0.94, 0.7 ), fogSun ), fogFactor );
#endif`;
}

// Golden-hour sky with clouds, rendered ONCE into a cube map. The same cube
// lights the scene (image-based light), so metal, glass and puddles reflect the
// sky that is actually overhead, and per-frame it costs one texture lookup.
export function buildSky(renderer, scene) {
  const material = new THREE.ShaderMaterial({
    side: THREE.BackSide, depthWrite: false, fog: false, toneMapped: false,
    uniforms: { uSun: { value: SUN_DIR }, uHorizon: { value: new THREE.Color(HORIZON_COLOR) }, uDisc: { value: 1 } },
    vertexShader: `varying vec3 vDir; void main(){ vDir = position; gl_Position = projectionMatrix * modelViewMatrix * vec4(position,1.0); }`,
    fragmentShader: `
      varying vec3 vDir; uniform vec3 uSun; uniform vec3 uHorizon; uniform float uDisc;
      // no sin(): its precision differs between neighbouring cells on some GPUs,
      // which cuts the clouds into visible rectangles
      float h(vec2 p){ vec3 q = fract(vec3(p.xyx) * 0.1031); q += dot(q, q.yzx + 33.33); return fract((q.x + q.y) * q.z); }
      float n(vec2 p){ vec2 i=floor(p), f=fract(p); f=f*f*(3.0-2.0*f);
        return mix(mix(h(i),h(i+vec2(1,0)),f.x), mix(h(i+vec2(0,1)),h(i+vec2(1,1)),f.x), f.y); }
      float fbm(vec2 p){ float s=0.0,a=0.5; for(int i=0;i<6;i++){ s+=a*n(p); p=p*2.03+17.0; a*=0.5; } return s; }
      void main(){
        vec3 d = normalize(vDir);
        float up = max(d.y, 0.0), sd = max(dot(d, uSun), 0.0);
        vec3 zenith = vec3(0.10, 0.24, 0.52), mid = vec3(0.42, 0.50, 0.62);
        vec3 col = mix(uHorizon, mid, smoothstep(0.0, 0.28, up));
        col = mix(col, zenith, smoothstep(0.15, 0.85, up));
        // Mie-style forward scattering: the sky brightens and warms near the sun
        col += vec3(1.0, 0.62, 0.28) * (pow(sd, 6.0) * 0.2 + pow(sd, 48.0) * 0.9);
        vec2 p = d.xz / (up + 0.14);
        float c = smoothstep(0.50, 0.78, fbm(p * 1.15 + 3.0)) * smoothstep(0.02, 0.2, up);
        float lit = smoothstep(0.45, 0.85, fbm(p * 1.15 + 3.0 + uSun.xz * 0.12));
        vec3 cloud = mix(vec3(1.25, 0.92, 0.66), vec3(0.50, 0.46, 0.55), lit) * (0.85 + pow(sd, 8.0) * 0.7);
        col = mix(col, cloud, c * 0.85);
        col += vec3(1.0, 0.86, 0.6) * smoothstep(0.9992, 0.9997, sd) * 40.0 * uDisc;
        if (d.y < 0.0) col = mix(uHorizon, vec3(0.16, 0.15, 0.08), smoothstep(0.0, -0.25, d.y));
        gl_FragColor = vec4(col, 1.0);
      }`,
  });
  const skyScene = new THREE.Scene();
  skyScene.add(new THREE.Mesh(new THREE.SphereGeometry(10, 48, 32), material));

  const cube = new THREE.WebGLCubeRenderTarget(1024, { type: THREE.HalfFloatType });
  new THREE.CubeCamera(0.1, 20, cube).update(renderer, skyScene);
  scene.background = cube.texture;

  // no hard sun disc in the lighting copy: the directional light already is the sun
  material.uniforms.uDisc.value = 0;
  const pmrem = new THREE.PMREMGenerator(renderer);
  scene.environment = pmrem.fromScene(skyScene, 0.02).texture;
  pmrem.dispose();
  material.dispose();
}

// ---------- post-processing ----------
const FSQ_VERT = `varying vec2 vUv; void main(){ vUv = uv; gl_Position = vec4(position.xy, 0.0, 1.0); }`;

export class PostFX {
  constructor(renderer) {
    this.renderer = renderer;
    this.quad = new FullScreenQuad();
    this.prevViewProj = new THREE.Matrix4();
    this.viewProj = new THREE.Matrix4();
    this.hasPrev = false;
    this.sun = new THREE.Vector3();
    this.reducedMotion = matchMedia("(prefers-reduced-motion: reduce)").matches;

    // half-res: ambient occlusion in R, sun shafts in G
    this.lightMat = new THREE.ShaderMaterial({
      depthTest: false, depthWrite: false, toneMapped: false,
      uniforms: {
        tDepth: { value: null }, uInvProj: { value: new THREE.Matrix4() }, uProj: { value: new THREE.Matrix4() },
        uSun: { value: new THREE.Vector3() }, uAo: { value: 1 }, uTexel: { value: new THREE.Vector2() },
      },
      vertexShader: FSQ_VERT,
      fragmentShader: `
        varying vec2 vUv; uniform sampler2D tDepth; uniform mat4 uInvProj, uProj; uniform vec3 uSun; uniform float uAo; uniform vec2 uTexel;
        vec3 viewPos(vec2 uv){ vec4 p = uInvProj * vec4(vec3(uv, texture2D(tDepth, uv).r) * 2.0 - 1.0, 1.0); return p.xyz / p.w; }
        float ign(vec2 p){ return fract(52.9829189 * fract(dot(p, vec2(0.06711056, 0.00583715)))); }
        void main(){
          float noise = ign(gl_FragCoord.xy);
          float ao = 1.0;
          if (uAo > 0.5 && texture2D(tDepth, vUv).r < 0.99999) {
            vec3 p = viewPos(vUv);
            // pick the nearer neighbour on each axis so normals stay clean at edges
            vec3 r = viewPos(vUv + vec2(uTexel.x, 0.0)) - p, l = p - viewPos(vUv - vec2(uTexel.x, 0.0));
            vec3 t = viewPos(vUv + vec2(0.0, uTexel.y)) - p, b = p - viewPos(vUv - vec2(0.0, uTexel.y));
            vec3 n = normalize(cross(abs(r.z) < abs(l.z) ? r : l, abs(t.z) < abs(b.z) ? t : b));
            float radius = 0.65, occ = 0.0;
            vec2 scale = vec2(uProj[0][0], uProj[1][1]) * radius * 0.5 / -p.z;
            for (int i = 0; i < 10; i++) {
              float a = (float(i) + noise) * 2.399963, d = sqrt((float(i) + 0.5) / 10.0);
              vec3 v = viewPos(vUv + vec2(cos(a), sin(a)) * d * scale) - p;
              float len = length(v);
              occ += max(dot(v / max(len, 0.001), n) - 0.12, 0.0) * smoothstep(radius * 1.6, 0.0, len);
            }
            ao = mix(clamp(1.0 - occ * 0.26, 0.0, 1.0), 1.0, smoothstep(25.0, 45.0, -p.z));
          }
          float shafts = 0.0;
          if (uSun.z > 0.0) {
            vec2 stepUv = (uSun.xy - vUv) / 18.0;
            vec2 uv = vUv + stepUv * noise;
            float w = 1.0;
            for (int i = 0; i < 18; i++) {
              vec2 inside = step(vec2(0.0), uv) * step(uv, vec2(1.0));
              shafts += step(0.99999, texture2D(tDepth, uv).r) * inside.x * inside.y * w;
              w *= 0.95; uv += stepUv;
            }
            shafts *= uSun.z / 12.0;
          }
          gl_FragColor = vec4(ao, shafts, 0.0, 1.0);
        }`,
    });

    // full-res: apply occlusion and shafts, then camera motion blur
    this.composeMat = new THREE.ShaderMaterial({
      depthTest: false, depthWrite: false, toneMapped: false,
      uniforms: {
        tColor: { value: null }, tDepth: { value: null }, tLight: { value: null },
        uTexel: { value: new THREE.Vector2() }, uSun: { value: new THREE.Vector3() }, uAspect: { value: 1 },
        uInvViewProj: { value: new THREE.Matrix4() }, uPrevViewProj: { value: new THREE.Matrix4() },
        uBlur: { value: 0 }, uNearFar: { value: new THREE.Vector2() },
      },
      vertexShader: FSQ_VERT,
      fragmentShader: `
        varying vec2 vUv; uniform sampler2D tColor, tDepth, tLight; uniform vec2 uTexel, uNearFar; uniform vec3 uSun;
        uniform mat4 uInvViewProj, uPrevViewProj; uniform float uBlur, uAspect;
        float linZ(float d){ return uNearFar.x * uNearFar.y / (uNearFar.y - d * (uNearFar.y - uNearFar.x)); }
        void main(){
          vec3 col = texture2D(tColor, vUv).rgb;
          if (uBlur > 0.0) {
            float depth = texture2D(tDepth, vUv).r;
            // the world smears, your own character does not
            if (linZ(depth) > 3.6) {
              vec4 world = uInvViewProj * vec4(vec3(vUv, depth) * 2.0 - 1.0, 1.0);
              vec4 prev = uPrevViewProj * (world / world.w);
              vec2 vel = (vUv - (prev.xy / prev.w * 0.5 + 0.5)) * uBlur;
              float len = length(vel);
              if (len > 0.0008) {
                vel *= min(len, 0.022) / len;
                float total = 1.0;
                for (int i = 1; i <= 5; i++) {
                  vec2 uv = vUv - vel * float(i) / 5.0;
                  float ok = step(3.6, linZ(texture2D(tDepth, uv).r));
                  col += texture2D(tColor, uv).rgb * ok; total += ok;
                }
                col /= total;
              }
            }
          }
          vec2 o = uTexel * 1.5;
          vec2 light = (texture2D(tLight, vUv + o).rg + texture2D(tLight, vUv - o).rg
            + texture2D(tLight, vUv + vec2(o.x, -o.y)).rg + texture2D(tLight, vUv + vec2(-o.x, o.y)).rg) * 0.25;
          col *= light.r;
          vec2 toSun = (vUv - uSun.xy) * vec2(uAspect, 1.0);
          col += vec3(1.0, 0.68, 0.36) * light.g * exp(-dot(toSun, toSun) * 2.2) * 0.24;
          gl_FragColor = vec4(min(col, vec3(60.0)), 1.0);
        }`,
    });

    // to screen: filmic tone mapping, then the colour grade
    this.finalMat = new THREE.ShaderMaterial({
      depthTest: false, depthWrite: false,
      uniforms: { tColor: { value: null }, uTime: { value: 0 } },
      vertexShader: FSQ_VERT,
      fragmentShader: `
        varying vec2 vUv; uniform sampler2D tColor; uniform float uTime;
        void main(){
          gl_FragColor = vec4(texture2D(tColor, vUv).rgb, 1.0);
          #include <tonemapping_fragment>
          #include <colorspace_fragment>
          vec3 c = gl_FragColor.rgb;
          float l = dot(c, vec3(0.2126, 0.7152, 0.0722));
          c = mix(vec3(l), c, 1.16);
          c = mix(c, c * c * (3.0 - 2.0 * c), 0.35); // gentle contrast curve
          c += mix(vec3(-0.012, 0.002, 0.026), vec3(0.022, 0.008, -0.022), smoothstep(0.1, 0.8, l)); // cool shadows, warm highlights
          vec2 q = vUv - 0.5;
          c *= 1.0 - dot(q, q) * 0.42;
          c += (fract(sin(dot(gl_FragCoord.xy + uTime, vec2(12.9898, 78.233))) * 43758.5453) - 0.5) * 0.014;
          gl_FragColor = vec4(c, 1.0);
        }`,
    });
    this.bloom = new UnrealBloomPass(new THREE.Vector2(64, 64), 0.38, 0.55, 1.35);
  }

  configure(width, height, quality) {
    this.dispose();
    this.quality = quality;
    this.hasPrev = false;
    const half = [Math.max(1, width >> 1), Math.max(1, height >> 1)];
    const depth = new THREE.DepthTexture(width, height, THREE.UnsignedIntType);
    this.sceneRT = new THREE.WebGLRenderTarget(width, height, { type: THREE.HalfFloatType, samples: quality.samples, depthTexture: depth });
    this.workRT = new THREE.WebGLRenderTarget(width, height, { type: THREE.HalfFloatType, depthBuffer: false });
    this.lightRT = new THREE.WebGLRenderTarget(half[0], half[1], { depthBuffer: false });
    this.bloom.setSize(...half); // the pass halves this again
    this.lightMat.uniforms.uTexel.value.set(1 / width, 1 / height);
    this.composeMat.uniforms.uTexel.value.set(1 / half[0], 1 / half[1]);
    this.composeMat.uniforms.uAspect.value = width / height;
  }

  dispose() {
    if (!this.sceneRT) return;
    this.sceneRT.depthTexture.dispose();
    this.sceneRT.dispose(); this.workRT.dispose(); this.lightRT.dispose();
    this.sceneRT = null;
  }

  pass(material, target) {
    this.quad.material = material;
    this.renderer.setRenderTarget(target);
    this.quad.render(this.renderer);
  }

  render(scene, camera, dt) {
    const r = this.renderer;
    r.setRenderTarget(this.sceneRT);
    r.render(scene, camera);

    this.viewProj.multiplyMatrices(camera.projectionMatrix, camera.matrixWorldInverse);

    // sun position on screen; z is how strongly it should shine through
    const forward = this.sun.set(0, 0, -1).transformDirection(camera.matrixWorld).dot(SUN_DIR);
    this.sun.copy(SUN_DIR).multiplyScalar(100).add(camera.position).project(camera);
    this.sun.set(this.sun.x * 0.5 + 0.5, this.sun.y * 0.5 + 0.5, THREE.MathUtils.smoothstep(forward, 0.35, 0.8));

    const depth = this.sceneRT.depthTexture;
    let u = this.lightMat.uniforms;
    u.tDepth.value = depth;
    u.uProj.value.copy(camera.projectionMatrix);
    u.uInvProj.value.copy(camera.projectionMatrixInverse);
    u.uSun.value.copy(this.sun);
    u.uAo.value = this.quality.ao ? 1 : 0;
    this.pass(this.lightMat, this.lightRT);

    u = this.composeMat.uniforms;
    u.tColor.value = this.sceneRT.texture;
    u.tDepth.value = depth;
    u.tLight.value = this.lightRT.texture;
    u.uSun.value.copy(this.sun);
    u.uNearFar.value.set(camera.near, camera.far);
    u.uInvViewProj.value.copy(this.viewProj).invert();
    u.uPrevViewProj.value.copy(this.prevViewProj);
    // a fixed 1/60s shutter: blur length must not grow when the frame rate drops
    u.uBlur.value = this.quality.motionBlur && this.hasPrev && !this.reducedMotion ? 0.6 * Math.min(1, 1 / 60 / Math.max(dt, 0.001)) : 0;
    this.pass(this.composeMat, this.workRT);
    this.prevViewProj.copy(this.viewProj);
    this.hasPrev = true;

    this.bloom.render(r, null, this.workRT, dt, false);

    this.finalMat.uniforms.tColor.value = this.workRT.texture;
    this.finalMat.uniforms.uTime.value = (performance.now() / 16) % 1000;
    this.pass(this.finalMat, null);
  }
}
