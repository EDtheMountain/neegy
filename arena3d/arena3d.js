import * as THREE from "three";
import { GLTFLoader } from "three/addons/loaders/GLTFLoader.js";
import { loadRiggedCharacterAsset, instantiateRiggedCharacter, WHITE } from "/arena3d/character.js?v=46";
import { loadHazmatAsset } from "/arena3d/hazmat.js?v=46";
import { loadProfile, loadCharacter, recordMatchResult, MODES, XP_PER_KILL, XP_PER_GAME } from "/arena3d/profile.js?v=46";
import { submitMatchResult, getAccount } from "/arena3d/account.js?v=46";
import { playableCharacter } from "/arena3d/characters.mjs?v=46";
import * as MP from "/arena3d/mp.js?v=46";
import { mp } from "/arena3d/mp.js?v=46";
import * as GFX from "/arena3d/gfx.js?v=46";
import * as WORLD from "/arena3d/world.js?v=46";
import { Effects } from "/arena3d/fx.js?v=46";
import { createHud } from "/arena3d/hud.js?v=46";
import { TRAMPOLINE, TRAMPOLINE_SPOTS, PLATFORM, PLATFORMS, HEALTH, createHealthDrop, stepHealthDrop } from "/arena3d/layout.mjs?v=46";

// ---------- DOM ----------
const canvas = document.getElementById("game");
const overlay = document.getElementById("overlay");
const startBtn = document.getElementById("startBtn");
const hud = document.getElementById("hud");
const buildHint = document.getElementById("buildHint");
const hpFillYou = document.getElementById("hpFillYou");
const hpFillRival = document.getElementById("hpFillRival");
const structCountEl = document.getElementById("structCount");
const introTitle = document.getElementById("introTitle");
const introTagline = document.getElementById("introTagline");
const squadStatus = document.getElementById("squadStatus");
const blueAliveCountEl = document.getElementById("blueAliveCount");
const redAliveCountEl = document.getElementById("redAliveCount");
const blueTeamSizeEl = document.getElementById("blueTeamSize");
const redTeamSizeEl = document.getElementById("redTeamSize");
const spectatorNote = document.getElementById("spectatorNote");
const extraLifeBtn = document.getElementById("extraLifeBtn");
const extraLifeCount = document.getElementById("extraLifeCount");
const revivePrompt = document.getElementById("revivePrompt");
const reviveBtn = document.getElementById("reviveBtn");
const reviveCount = document.getElementById("reviveCount");
const reviveTimerFill = document.getElementById("reviveTimerFill");
const debugReadout = document.getElementById("debugReadout");
const crosshair = document.getElementById("crosshair");
// developer overlay: add ?debug to the URL
const DEBUG_READOUT = new URLSearchParams(location.search).has("debug");

// ---------- tunables ----------
const ARENA_HALF = 52; // twice the old play area -- squads spawn on opposite ends and have to close the distance
const MOVE_SPEED = 6.2;
const GRAVITY = -22;
const JUMP_SPEED = 8.2;
const PLAYER_RADIUS = 0.45;
const PLAYER_EYE_H = 1.55;
const SPRITE_H = 2.05;

const SHOOT_COOLDOWN = 0.2;
const AI_SHOOT_COOLDOWN = 0.55;
// Between the bullets of one click, for guns that fire more than one. Half of
// SHOOT_COOLDOWN, so holding the trigger is an even stream. Never under 0.04:
// the server drops hits that arrive closer together than that (applyHit).
const FOLLOW_UP_DELAY = 0.1;
const NEEGY_STATS = { damage: 1, shots: 1 };
const BULLET_SPEED = 26;
const BULLET_DAMAGE = 8;
const AI_BULLET_DAMAGE = 6;
const MAX_HP = 100;
const AI_PREFERRED_RANGE = 12;

const HIT_REACTION_DURATION = 0.35;
const RIGGED_MODEL_SCALE = 1.7; // shooter_character.glb's rest height is ~1.1m ("mini" chibi scale) -- scale up to read properly in the arena

const TEAM_BLUE = "blue";
const TEAM_RED = "red";
// team size comes from the dashboard's ?mode= param (1v1/3v3/5v5); opening
// this page directly without going through the dashboard falls back to 4v4
const MATCH_MODE = MODES[new URLSearchParams(location.search).get("mode")] ? new URLSearchParams(location.search).get("mode") : null;
const TEAM_SIZE = MATCH_MODE ? MODES[MATCH_MODE].teamSize : 4;
const SERVER_NAME = new URLSearchParams(location.search).get("server") || null;
const LAUNCHED_FROM_DASHBOARD = !!MATCH_MODE;
const ARROW_HEIGHT = RIGGED_MODEL_SCALE * 1.3; // floats just above a fighter's head

if (LAUNCHED_FROM_DASHBOARD) {
  introTitle.textContent = SERVER_NAME || "JOINING MATCH";
  introTagline.textContent = `${MODES[MATCH_MODE].label.toUpperCase()} — assets are loading, the match starts automatically.`;
  const backLink = document.getElementById("backLink");
  backLink.href = "/arena3d/dashboard.html";
  backLink.textContent = "← DASHBOARD";
}
blueTeamSizeEl.textContent = TEAM_SIZE;
redTeamSizeEl.textContent = TEAM_SIZE;

const WALL_LEN = 3.2, WALL_H = 2.5, WALL_THICK = 0.35;
const RAMP_LEN = 4.2, RAMP_WIDTH = 2.4, RAMP_H = 2.5;
const BUILD_OFFSET = 3.2, BUILD_COOLDOWN = 0.55;
const MAX_STRUCTURES = 8;
const STRUCT_HP = 60;

// ---------- renderer / scene / camera ----------
const renderer = new THREE.WebGLRenderer({ canvas, antialias: true, powerPreference: "high-performance" });
renderer.shadowMap.enabled = true;
renderer.shadowMap.type = THREE.PCFSoftShadowMap;
renderer.toneMapping = THREE.ACESFilmicToneMapping;
renderer.toneMappingExposure = 0.92;

GFX.installAtmosphere(); // patches the fog shader, so it has to precede every material
const scene = new THREE.Scene();
scene.fog = new THREE.Fog(GFX.HORIZON_COLOR, 50, 170);
GFX.buildSky(renderer, scene);

const camera = new THREE.PerspectiveCamera(62, innerWidth / innerHeight, 0.1, 320);

// ---------- procedural textures (canvas-generated, no external image files) ----------
function makeCanvasTexture(size, draw) {
  const cnv = document.createElement("canvas");
  cnv.width = cnv.height = size;
  const cctx = cnv.getContext("2d");
  draw(cctx, size);
  const tex = new THREE.CanvasTexture(cnv);
  tex.wrapS = THREE.RepeatWrapping;
  tex.wrapT = THREE.RepeatWrapping;
  tex.colorSpace = THREE.SRGBColorSpace;
  return tex;
}
function hexToCss(hex) {
  return "#" + hex.toString(16).padStart(6, "0");
}

const surfaces = GFX.buildSurfaces();
const noiseTex = GFX.buildNoiseTexture();

// ---------- distant birds (sky, clouds and sun are baked by gfx.js) ----------
const birdTex = makeCanvasTexture(64, (c, s) => {
  c.strokeStyle = "#181820";
  c.lineWidth = 4;
  c.lineCap = "round";
  c.beginPath();
  c.moveTo(6, 40); c.quadraticCurveTo(20, 16, 32, 30); c.quadraticCurveTo(44, 16, 58, 40);
  c.stroke();
});
const birdMat = new THREE.SpriteMaterial({ map: birdTex, fog: true, transparent: true, depthWrite: false });
const birds = [];
for (let i = 0; i < 6; i++) {
  const sprite = new THREE.Sprite(birdMat.clone());
  sprite.scale.set(1.6, 0.9, 1);
  const radius = 22 + Math.random() * 16;
  const angle = Math.random() * Math.PI * 2;
  birds.push({
    sprite, radius, angle,
    height: 12 + Math.random() * 9,
    speed: 0.12 + Math.random() * 0.1,
    flapPhase: Math.random() * 10,
  });
  scene.add(sprite);
}

function updateAtmosphere(dt) {
  for (const b of birds) {
    b.angle += b.speed * dt * 0.3;
    b.flapPhase += dt * 6;
    b.sprite.position.set(Math.cos(b.angle) * b.radius, b.height + Math.sin(b.flapPhase * 0.5) * 0.4, Math.sin(b.angle) * b.radius);
    b.sprite.scale.y = 0.9 * (0.7 + Math.abs(Math.sin(b.flapPhase)) * 0.3);
  }
}

// ---------- lighting ----------
// Low golden-hour sun; the sky cube map supplies the fill light.
scene.add(new THREE.HemisphereLight(0x9db4dc, 0x4a3c22, 0.35));
const sun = new THREE.DirectionalLight(0xffc98c, 4.6);
sun.castShadow = true;
// The shadow box follows the camera instead of covering the whole arena, which
// spends the same map on a third of the area -- so shadows are ~2x sharper.
const SHADOW_HALF = 34;
sun.shadow.camera.left = sun.shadow.camera.bottom = -SHADOW_HALF;
sun.shadow.camera.right = sun.shadow.camera.top = SHADOW_HALF;
sun.shadow.camera.near = 1;
sun.shadow.camera.far = 140;
sun.shadow.bias = -0.0004;
sun.shadow.normalBias = 0.05;
sun.shadow.radius = 2.5;
scene.add(sun, sun.target);

const _look = new THREE.Vector3();
const _sunRight = new THREE.Vector3().crossVectors(new THREE.Vector3(0, 1, 0), GFX.SUN_DIR).normalize();
const _sunUp = new THREE.Vector3().crossVectors(GFX.SUN_DIR, _sunRight).normalize();
function updateSun() {
  camera.getWorldDirection(_look);
  _look.y = 0;
  _look.normalize().multiplyScalar(SHADOW_HALF * 0.55).add(camera.position);
  _look.y = 0;
  // move in whole shadow-map texels, or every edge shimmers as you walk
  const texel = (SHADOW_HALF * 2) / sun.shadow.mapSize.x;
  const r = _look.dot(_sunRight), u = _look.dot(_sunUp);
  _look.addScaledVector(_sunRight, Math.round(r / texel) * texel - r);
  _look.addScaledVector(_sunUp, Math.round(u / texel) * texel - u);
  sun.target.position.copy(_look);
  sun.position.copy(_look).addScaledVector(GFX.SUN_DIR, 70);
}

// ---------- ground + backdrop mountains + road ----------
const GROUND_SIZE = 260;
const groundMat = GFX.surfaceMaterial(surfaces.ground, GROUND_SIZE / 7, GROUND_SIZE / 7);
const ground = new THREE.Mesh(new THREE.PlaneGeometry(GROUND_SIZE, GROUND_SIZE), groundMat);
ground.rotation.x = -Math.PI / 2;
ground.receiveShadow = true;
scene.add(ground);

const roadLen = ARENA_HALF * 2.9;
const road = WORLD.createRoad(scene, GFX.surfaceMaterial(surfaces.asphalt, 1.4, roadLen / 4), noiseTex, 5.5, roadLen);

WORLD.createMountains(scene, GFX.surfaceMaterial(surfaces.rock, 7, 3), ARENA_HALF * 1.85);

// A walkable building: a doorway on the near side (-Z) and a matching
// opening on the far side (+Z) so you can actually walk through it —
// solid side walls (with windows) give real cover once you're inside.
// Returns an array of collision segments (one per solid wall piece), not a
// single box, so bullets/movement/standing-height all treat each wall
// piece independently and the door/exit gaps are genuinely open.
function makeBuilding(x, z, w, d, h, wallColor, roofColor) {
  const group = new THREE.Group();
  const localSegs = [];
  const wallThick = 0.3;
  const doorW = Math.min(1.6, w * 0.4);
  const doorH = h * 0.8;

  function wallMatFor(lengthHint) {
    return GFX.surfaceMaterial(surfaces.brick, Math.max(1, Math.round(lengthHint / 2)), Math.max(1, Math.round(h / 2)), { color: wallColor });
  }

  function addWallSeg(cx, cz, segW, segD) {
    const mesh = new THREE.Mesh(new THREE.BoxGeometry(segW, h, segD), wallMatFor(Math.max(segW, segD)));
    mesh.position.set(cx, h / 2, cz);
    mesh.castShadow = true;
    mesh.receiveShadow = true;
    group.add(mesh);
    localSegs.push({ x1: cx - segW / 2, x2: cx + segW / 2, z1: cz - segD / 2, z2: cz + segD / 2, h });
  }

  // front (-Z, entrance) and back (+Z, exit) walls, split around a doorway gap
  const sideSegW = (w - doorW) / 2;
  addWallSeg(-w / 2 + sideSegW / 2, -d / 2, sideSegW, wallThick);
  addWallSeg(w / 2 - sideSegW / 2, -d / 2, sideSegW, wallThick);
  addWallSeg(-w / 2 + sideSegW / 2, d / 2, sideSegW, wallThick);
  addWallSeg(w / 2 - sideSegW / 2, d / 2, sideSegW, wallThick);

  // solid left/right walls — the long faces on an elongated building, and
  // where you actually get cover once you're inside
  addWallSeg(-w / 2, 0, wallThick, d);
  addWallSeg(w / 2, 0, wallThick, d);

  // decorative door frames (visual only, not solid — the gap stays fully walkable)
  const frameMat = new THREE.MeshStandardMaterial({ color: 0x5a3a1e, roughness: 0.8 });
  for (const dz of [-d / 2, d / 2]) {
    const lintel = new THREE.Mesh(new THREE.BoxGeometry(doorW + 0.3, 0.22, wallThick + 0.08), frameMat);
    lintel.position.set(0, doorH, dz);
    group.add(lintel);
    for (const dx of [-doorW / 2 - 0.09, doorW / 2 + 0.09]) {
      const post = new THREE.Mesh(new THREE.BoxGeometry(0.18, doorH, wallThick + 0.08), frameMat);
      post.position.set(dx, doorH / 2, dz);
      group.add(post);
    }
  }

  // gable roof — a peaked A-frame suits an elongated rectangle far better
  // than a single cone would
  const overhang = 0.35;
  const peakH = h * 0.42;
  const halfW = w / 2 + overhang;
  const panelLen = Math.hypot(halfW, peakH);
  const angle = Math.atan2(peakH, halfW);
  const roofMat = GFX.surfaceMaterial(surfaces.shingle, Math.max(1, Math.round(d / 2)), 2, { color: roofColor });
  const panelGeo = new THREE.BoxGeometry(panelLen, 0.12, d + overhang * 2);
  const roofLeft = new THREE.Mesh(panelGeo, roofMat);
  roofLeft.rotation.z = angle;
  roofLeft.position.set(-halfW / 2, h + peakH / 2, 0);
  roofLeft.castShadow = true;
  group.add(roofLeft);
  const roofRight = new THREE.Mesh(panelGeo, roofMat);
  roofRight.rotation.z = -angle;
  roofRight.position.set(halfW / 2, h + peakH / 2, 0);
  roofRight.castShadow = true;
  group.add(roofRight);

  const ridge = new THREE.Mesh(
    new THREE.BoxGeometry(0.4, 0.14, d + overhang * 2),
    new THREE.MeshStandardMaterial({ color: 0x3b2718, roughness: 0.8 })
  );
  ridge.position.set(0, h + peakH + 0.07, 0);
  ridge.castShadow = true;
  group.add(ridge);

  // stone plinth, corner posts and a chimney -- all flush enough with the
  // walls that the existing collision boxes still describe the building
  const trimMat = new THREE.MeshStandardMaterial({ color: 0x4a3220, roughness: 0.85 });
  const stoneMat = GFX.surfaceMaterial(surfaces.rock, 3, 0.4, { color: 0xb0a490 });
  for (const sx of [-1, 1]) {
    const plinth = new THREE.Mesh(new THREE.BoxGeometry(wallThick + 0.12, 0.42, d + 0.3), stoneMat);
    plinth.position.set(sx * w / 2, 0.21, 0);
    plinth.receiveShadow = true;
    group.add(plinth);
    for (const sz of [-1, 1]) {
      const post = new THREE.Mesh(new THREE.BoxGeometry(0.38, h, 0.38), trimMat);
      post.position.set(sx * w / 2, h / 2, sz * d / 2);
      post.castShadow = true;
      group.add(post);
    }
  }
  const chimney = new THREE.Mesh(new THREE.BoxGeometry(0.6, peakH + 1.1, 0.6), GFX.surfaceMaterial(surfaces.brick, 1, 2, { color: 0x9a5a3c }));
  chimney.position.set(w * 0.24, h + (peakH + 1.1) / 2, d * 0.28);
  chimney.castShadow = true;
  group.add(chimney);

  // a lit lantern over each doorway; bloom gives it the glow
  const lanternMat = new THREE.MeshBasicMaterial({ color: new THREE.Color(5, 2.7, 1.0) });
  for (const sz of [-1, 1]) {
    const lantern = new THREE.Mesh(new THREE.BoxGeometry(0.16, 0.24, 0.16), lanternMat);
    lantern.position.set(0, doorH + 0.32, sz * (d / 2 + 0.26));
    group.add(lantern);
  }

  const gableMat = GFX.surfaceMaterial(surfaces.wood, w / 2.2, peakH / 1.4, { side: THREE.DoubleSide });
  const gableGeo = new THREE.BufferGeometry();
  gableGeo.setAttribute("position", new THREE.BufferAttribute(new Float32Array([-w / 2, 0, 0, w / 2, 0, 0, 0, peakH, 0]), 3));
  gableGeo.setAttribute("uv", new THREE.Float32BufferAttribute([0, 0, 1, 0, 0.5, 1], 2));
  gableGeo.setIndex([0, 1, 2]);
  gableGeo.computeVertexNormals();
  const gableFront = new THREE.Mesh(gableGeo, gableMat);
  gableFront.position.set(0, h, -d / 2 - 0.02);
  group.add(gableFront);
  const gableBack = new THREE.Mesh(gableGeo, gableMat);
  gableBack.position.set(0, h, d / 2 + 0.02);
  group.add(gableBack);

  // windows along both long side walls
  const winW = 0.85, winH = 0.9, winY = h * 0.58;
  const winGlassMat = new THREE.MeshStandardMaterial({ color: 0x2a2018, roughness: 0.08, metalness: 0.2, emissive: 0xffa04a, emissiveIntensity: 1.5 });
  const winFrameMat = new THREE.MeshStandardMaterial({ color: 0xcdbd9f, roughness: 0.6 });
  for (const side of [-1, 1]) {
    const faceX = side * (w / 2 + wallThick / 2 + 0.02);
    for (const wz of [-d * 0.27, d * 0.27]) {
      const frame = new THREE.Mesh(new THREE.BoxGeometry(0.05, winH + 0.14, winW + 0.14), winFrameMat);
      frame.position.set(faceX, winY, wz);
      group.add(frame);
      const glass = new THREE.Mesh(new THREE.BoxGeometry(0.03, winH, winW), winGlassMat);
      glass.position.set(faceX + side * 0.03, winY, wz);
      group.add(glass);
    }
  }

  group.position.set(x, 0, z);
  scene.add(group);
  return localSegs.map((s) => ({ x1: s.x1 + x, x2: s.x2 + x, z1: s.z1 + z, z2: s.z2 + z, h: s.h }));
}

// SPREAD scales every hand-placed prop position out to match the doubled
// ARENA_HALF, so the town/cover/scatter keeps roughly the same relative
// layout instead of sitting bunched up in the middle of a much bigger map.
const SPREAD = 2.0;

const buildings = [
  makeBuilding(-14 * SPREAD, -10 * SPREAD, 4.4, 8.5, 4.4, 0xc9772f, 0x8a4f1e),
  makeBuilding(14 * SPREAD, 10 * SPREAD, 4.8, 9.5, 4.8, 0xd9a35c, 0x7a4a24),
  makeBuilding(-13 * SPREAD, 12 * SPREAD, 4, 7.5, 3.8, 0xb8895a, 0x6b3f22),
  makeBuilding(15 * SPREAD, -11 * SPREAD, 4.2, 8, 4, 0xc28a52, 0x71431f),
].flat();

const crateMat = GFX.surfaceMaterial(surfaces.metal, 1, 1, { metalness: 1 });
const crateFrameMat = new THREE.MeshStandardMaterial({ color: 0x3c4146, roughness: 0.45, metalness: 0.8 });
function makeCrate(x, z, s) {
  const group = new THREE.Group();
  const body = new THREE.Mesh(new THREE.BoxGeometry(s * 0.95, s * 0.95, s * 0.95), crateMat);
  body.position.y = s / 2;
  body.castShadow = body.receiveShadow = true;
  group.add(body);
  // raised steel frame: twelve edges, one instanced draw
  const t = s * 0.09, e = s / 2 - t / 2;
  const frame = new THREE.InstancedMesh(new THREE.BoxGeometry(1, 1, 1), crateFrameMat, 12);
  const m = new THREE.Matrix4();
  let n = 0;
  for (const a of [-e, e]) for (const b of [-e, e]) {
    frame.setMatrixAt(n++, m.makeScale(s, t, t).setPosition(0, s / 2 + a, b));
    frame.setMatrixAt(n++, m.makeScale(t, s, t).setPosition(a, s / 2, b));
    frame.setMatrixAt(n++, m.makeScale(t, t, s).setPosition(a, s / 2 + b, 0));
  }
  frame.computeBoundingSphere();
  frame.castShadow = frame.receiveShadow = true;
  group.add(frame);
  group.position.set(x, 0, z);
  scene.add(group);
  return { x1: x - s / 2, x2: x + s / 2, z1: z - s / 2, z2: z + s / 2, h: s };
}
const crates = [
  makeCrate(-6 * SPREAD, -3 * SPREAD, 1.7), makeCrate(6 * SPREAD, 4 * SPREAD, 1.7),
  makeCrate(-2 * SPREAD, 9 * SPREAD, 1.5), makeCrate(3 * SPREAD, -8 * SPREAD, 1.6),
  makeCrate(-20 * SPREAD, 3 * SPREAD, 1.5), makeCrate(19 * SPREAD, -4 * SPREAD, 1.5),
];

// scattered pine trees — visual variety plus light cover away from the
// buildings/crate clusters, thin trunk collision so they're a peek-around
// obstacle rather than a wall
// (the trees themselves are drawn as one instanced mesh, see `pines` below)
function treeBlocker(x, z, scale) {
  const r = 0.14 * scale * 1.6;
  return { x1: x - r, x2: x + r, z1: z - r, z2: z + r, h: 1.6 * scale * 0.9 };
}
const treeSpotsScaled = [
  [-20, -18, 1.1], [-22, -6, 0.9], [-19, 6, 1.0],
  [20, -14, 1.0], [22, 2, 1.15], [18, 17, 0.95],
  [-4, -20, 1.05], [9, -19, 0.9], [-9, 19, 1.0],
  [3, 20, 0.95], [-18, -22, 1.1], [16, -22, 1.0],
];
// extra scatter for the space the doubled arena opened up, already at final
// world scale (not run through SPREAD) -- includes stands along each team's
// long walk in from their spawn end at the arena's far edges
const treeSpotsOuter = [
  [-32, 10, 1.05], [-34, -14, 1.0], [-40, 4, 0.95],
  [32, -9, 1.0], [35, 13, 1.1], [40, -3, 0.9],
  [-6, 34, 1.0], [8, -34, 1.05], [-28, -30, 0.95], [27, 30, 1.0],
];
const treeSpots = [...treeSpotsScaled.map(([x, z, s]) => [x * SPREAD, z * SPREAD, s]), ...treeSpotsOuter];
const trees = treeSpots.map(([x, z, s]) => treeBlocker(x, z, s));
const pines = WORLD.createPines(scene, treeSpots, { layers: 13, perLayer: 13, castShadow: true, seed: 5 });
const forest = WORLD.createPines(scene, WORLD.forestSpots(ARENA_HALF, 340), { layers: 6, perLayer: 7, castShadow: false, seed: 6 });

// scattered gold ingots — purely decorative, a nod to the character's gold
// theme, echoing the broken gold props in the reference art. Not solid.
function makeGoldIngot(x, z, rotY) {
  const mesh = new THREE.Mesh(
    new THREE.BoxGeometry(0.55, 0.24, 0.3),
    new THREE.MeshStandardMaterial({ color: 0xffc04a, roughness: 0.2, metalness: 1 })
  );
  mesh.position.set(x, 0.12, z);
  mesh.rotation.y = rotY;
  mesh.castShadow = true;
  mesh.receiveShadow = true;
  scene.add(mesh);
}
[
  [-7.4, -2.1, 0.3],
  [6.9, 3.1, -0.5],
  [-13.6, 9.4, 1.1],
  [1.1, -1.6, 2.0],
  [13.4, 8.7, 0.8],
].forEach(([gx, gz, gr]) => makeGoldIngot(gx * SPREAD, gz * SPREAD, gr));

const platformH = 2.2;
const woodMat = GFX.surfaceMaterial(surfaces.wood, 2, 1.6);
const platformMesh = new THREE.Mesh(new THREE.BoxGeometry(4.5, platformH, 4.5), woodMat);
platformMesh.position.set(0, platformH / 2, 0);
platformMesh.castShadow = true;
platformMesh.receiveShadow = true;
scene.add(platformMesh);
const centerPlatform = { x1: -2.25, x2: 2.25, z1: -2.25, z2: 2.25, h: platformH };

// ---------- trampolines, floating platforms, health drop ----------
const trampolines = WORLD.createTrampolines(scene, TRAMPOLINE_SPOTS, TRAMPOLINE);
WORLD.createPlatforms(scene, PLATFORMS, PLATFORM, woodMat);
const healthMarker = WORLD.createHealthMarker(scene);
// speed that peaks exactly TRAMPOLINE.apex above the ground, starting on the mat
const TRAMPOLINE_SPEED = Math.sqrt(2 * -GRAVITY * (TRAMPOLINE.apex - TRAMPOLINE.h));
const onTrampoline = (x, z) => TRAMPOLINE_SPOTS.some(([tx, tz]) => Math.hypot(x - tx, z - tz) < TRAMPOLINE.radius);
const insidePlatform = (x, y, z) => y < PLATFORM.h && y > PLATFORM.h - PLATFORM.thick && PLATFORMS.some((p) => footprintXZ(p, x, z));

// ---------- abandoned cars ----------
// solid cover scattered along the road and the long walk between the two spawn
// ends. This is only the collision footprint; world.js draws the cars.
function carBlocker(x, z) {
  // square, generous approximation of the rotated footprint (matches the
  // level of collision fidelity used for trees/buildings elsewhere here)
  const half = 1.1;
  return { x1: x - half, x2: x + half, z1: z - half, z2: z + half, h: 1.42 };
}
const CAR_COLORS = [0xc0392b, 0x2c6fbb, 0x3a7d3a, 0xd4ac0d, 0x7f8c8d, 0x8e44ad];
const CAR_SPOTS = [
  // strung out along the central road
  [0, -18, 0.15], [0, -6, -0.1], [0, 12, 0.25], [0, 26, -0.2],
  // flanking the long walk from each spawn end, and around the town
  [-24, -2, 1.1], [-30, 22, 0.6], [24, 6, -1.0], [30, -20, -0.5],
  [-8, -30, 0.4], [10, 30, -0.7],
];
const cars = CAR_SPOTS.map(([x, z]) => carBlocker(x, z));
// one wreck on fire on each side of the map, so neither team gets the smoke
const BURNING_CARS = [4, 6];
WORLD.createCars(scene, CAR_SPOTS.map(([x, z, rot], i) => [x, z, rot, CAR_COLORS[i % CAR_COLORS.length], BURNING_CARS.includes(i)]));
const fires = WORLD.createFires(scene, BURNING_CARS.map((i) => {
  const [x, z, rot] = CAR_SPOTS[i];
  return [x + Math.sin(rot) * 0.6, 0.72, z + Math.cos(rot) * 0.6]; // out of the engine bay
}));

const buildingFootprints = [[-28, -20, 4.4, 8.5], [28, 20, 4.8, 9.5], [-26, 24, 4, 7.5], [30, -22, 4.2, 8]]
  .map(([x, z, w, d]) => ({ x1: x - w / 2 - 0.3, x2: x + w / 2 + 0.3, z1: z - d / 2 - 0.3, z2: z + d / 2 + 0.3 }));
const grass = WORLD.createGrass(scene, noiseTex, GFX.QUALITY.high.grass, [...buildingFootprints, { x1: -2.3, x2: 2.3, z1: -2.3, z2: 2.3 }, ...crates]);
const fx = new Effects(scene);
const lake = WORLD.createLake(scene, noiseTex, woodMat);
lake.capture(renderer, [grass.mesh]);

// ---------- graphics quality ----------
const post = new GFX.PostFX(renderer);
let qualityChoice = GFX.getQualityChoice();             // "auto" or a level
let qualityLevel = qualityChoice === "auto" ? GFX.guessQuality(renderer) : qualityChoice;
let resolutionScale = 1;

function resize() {
  const q = GFX.QUALITY[qualityLevel];
  camera.aspect = innerWidth / innerHeight;
  camera.updateProjectionMatrix();
  renderer.setPixelRatio(Math.min(window.devicePixelRatio || 1, q.maxPixelRatio) * resolutionScale);
  renderer.setSize(innerWidth, innerHeight, false); // CSS already stretches the canvas
  if (q.post) post.configure(renderer.domElement.width, renderer.domElement.height, q);
  else post.dispose();
  fx.configure(q, renderer.domElement.height, camera.fov);
}
function applyQuality(level) {
  qualityLevel = level;
  const q = GFX.QUALITY[level];
  if (sun.shadow.mapSize.x !== q.shadow) {
    sun.shadow.mapSize.set(q.shadow, q.shadow);
    if (sun.shadow.map) { sun.shadow.map.dispose(); sun.shadow.map = null; }
  }
  grass.setCount(q.grass);
  fires.configure(q);
  road.setReflections(q.reflections);
  resize();
}
window.addEventListener("resize", resize);
applyQuality(qualityLevel);

// Keep the match playable on whatever machine this is: if frames stay slow for
// a couple of seconds, first render fewer pixels, then (only when the player
// has not chosen a level themselves) drop a quality level. It never climbs back
// mid-match -- bouncing between levels looks worse than either one.
// Below 30 on purpose: some laptops cap the display at 30Hz to save power, and
// a machine that is comfortably holding its cap must not be treated as slow.
const SLOW_FRAME_S = 1 / 27;
let perfTime = 0, perfFrames = 0, perfWarmup = 2.5;
function watchFrameRate(rawDt) {
  if (rawDt > 0.4) return; // a tab switch, not a slow frame
  if (perfWarmup > 0) { perfWarmup -= rawDt; return; }
  perfTime += rawDt; perfFrames++;
  if (perfTime < 2) return;
  const average = perfTime / perfFrames;
  perfTime = perfFrames = 0;
  if (average < SLOW_FRAME_S) return;
  const idx = GFX.QUALITY_ORDER.indexOf(qualityLevel);
  if (resolutionScale > 0.75) {
    resolutionScale -= 0.15;
    resize();
  } else if (qualityChoice === "auto" && idx > 0) {
    resolutionScale = 1;
    applyQuality(GFX.QUALITY_ORDER[idx - 1]);
    GFX.rememberAutoQuality(qualityLevel);
  } else return;
  perfWarmup = 1;
}

const QUALITY_CHOICES = ["auto", ...GFX.QUALITY_ORDER];
function cycleQuality() {
  qualityChoice = QUALITY_CHOICES[(QUALITY_CHOICES.indexOf(qualityChoice) + 1) % QUALITY_CHOICES.length];
  GFX.setQualityChoice(qualityChoice);
  resolutionScale = 1;
  perfWarmup = 1.5;
  applyQuality(qualityChoice === "auto" ? GFX.guessQuality(renderer) : qualityChoice);
  gameHud.toast(`GRAPHICS: ${qualityChoice.toUpperCase()}`);
}

const gameHud = createHud({ half: ARENA_HALF, lake: WORLD.LAKE, roadWidth: 5.5, buildings: buildingFootprints, blocks: [...crates, ...cars, centerPlatform], trees, platforms: PLATFORMS, trampolines: TRAMPOLINE_SPOTS });

// ---------- team indicator (small floating arrow over each bot's head) ----------
function makeArrowTexture(color) {
  return makeCanvasTexture(64, (c, s) => {
    c.clearRect(0, 0, s, s);
    c.fillStyle = color;
    c.strokeStyle = "rgba(0,0,0,0.45)";
    c.lineWidth = 3;
    c.beginPath();
    c.moveTo(s / 2, s * 0.92); // point, aimed down at the head
    c.lineTo(s * 0.16, s * 0.32);
    c.lineTo(s * 0.38, s * 0.32);
    c.lineTo(s * 0.38, s * 0.08);
    c.lineTo(s * 0.62, s * 0.08);
    c.lineTo(s * 0.62, s * 0.32);
    c.lineTo(s * 0.84, s * 0.32);
    c.closePath();
    c.fill();
    c.stroke();
  });
}
const teamArrowMat = {
  [TEAM_BLUE]: new THREE.SpriteMaterial({ map: makeArrowTexture("#3f8dff"), transparent: true, depthTest: false }),
  [TEAM_RED]: new THREE.SpriteMaterial({ map: makeArrowTexture("#ff4d4d"), transparent: true, depthTest: false }),
};
function makeTeamArrow(team) {
  const sprite = new THREE.Sprite(teamArrowMat[team].clone());
  sprite.scale.set(0.4, 0.4, 1);
  sprite.position.set(0, ARROW_HEIGHT, 0);
  sprite.renderOrder = 10;
  return sprite;
}

// name/handle tag just below the arrow -- mock handles for bots until real
// X login exists (see profile.js), same placeholder-first approach as the
// dashboard's leaderboard.
const BOT_NAME_POOL = [
  "@duneRider", "@goldjackal", "@snipeQueen", "@crateking", "@lowpoly_lars",
  "@ricochet_rae", "@nightcrate", "@ambervolt", "@ghostplate", "@ironmesa",
  "@duskrunner", "@bramblefox", "@saltflat_sam", "@vaultbreaker", "@copperwolf",
];
function pickBotNames(count) {
  const pool = [...BOT_NAME_POOL].sort(() => Math.random() - 0.5);
  return Array.from({ length: count }, (_, i) => pool[i % pool.length]);
}
function roundedRectPath(c, x, y, w, h, r) {
  c.beginPath();
  c.moveTo(x + r, y);
  c.arcTo(x + w, y, x + w, y + h, r);
  c.arcTo(x + w, y + h, x, y + h, r);
  c.arcTo(x, y + h, x, y, r);
  c.arcTo(x, y, x + w, y, r);
  c.closePath();
}
const NAME_TAG_W = 320, NAME_TAG_H = 96;
function makeNameTagTexture(text, accentColor) {
  const cnv = document.createElement("canvas");
  cnv.width = NAME_TAG_W;
  cnv.height = NAME_TAG_H;
  const c = cnv.getContext("2d");
  c.font = "bold 40px 'Trebuchet MS', sans-serif";
  c.textAlign = "center";
  c.textBaseline = "middle";

  // dark pill "holder" behind the text so it reads against sky, grass, or
  // anything else bright/busy behind it
  const padX = 24;
  const boxW = Math.min(NAME_TAG_W - 6, c.measureText(text).width + padX * 2);
  const boxH = 62;
  const boxX = NAME_TAG_W / 2 - boxW / 2, boxY = NAME_TAG_H / 2 - boxH / 2;
  roundedRectPath(c, boxX, boxY, boxW, boxH, 16);
  c.fillStyle = "rgba(8, 12, 20, 0.78)";
  c.fill();
  c.lineWidth = 3;
  c.strokeStyle = accentColor;
  c.stroke();

  c.fillStyle = "#ffffff";
  c.fillText(text, NAME_TAG_W / 2, boxY + boxH / 2 + 2);

  const tex = new THREE.CanvasTexture(cnv);
  tex.colorSpace = THREE.SRGBColorSpace;
  return tex;
}
function makeNameTag(team, name) {
  const color = team === TEAM_BLUE ? "#8fc4ff" : "#ff9d9d";
  const mat = new THREE.SpriteMaterial({ map: makeNameTagTexture(name, color), transparent: true, depthTest: false });
  const sprite = new THREE.Sprite(mat);
  sprite.userData.ownsTexture = true;
  sprite.scale.set(1.0, (1.0 * NAME_TAG_H) / NAME_TAG_W, 1);
  sprite.position.set(0, ARROW_HEIGHT - 0.32, 0);
  sprite.renderOrder = 10;
  return sprite;
}

// ---------- character model (Blender-built glTF, loaded via character.js) ----------
// Every fighter (player + all bots, both teams) uses the rigged shooter-pack
// model. The glb is fetched exactly once via loadRiggedCharacterAsset() and
// each of the 8 fighters gets its own cheap instance (skeleton clone + fresh
// mixer + cloned materials) via instantiateRiggedCharacter() -- see
// character.js for why a plain scene clone doesn't work for skinned meshes.
let assetsReady = false;
let characterAsset = null;
// Characters other than Neegy, by id. Loaded only when a match has one in it.
const otherAssets = new Map();
// Unfinished guns can be looked at with ?gun=SMG, on this computer only.
const PREVIEW_GUN = ["localhost", "127.0.0.1"].includes(location.hostname)
  ? new URLSearchParams(location.search).get("gun") : null;

async function loadCharacters(ids) {
  if (!ids.includes("hazmat") || otherAssets.has("hazmat")) return;
  try {
    otherAssets.set("hazmat", await loadHazmatAsset(PREVIEW_GUN));
  } catch (err) {
    // a match as Neegy beats no match
    console.error("Failed to load Hazmat:", err);
  }
}

// Who we play as offline. A paid character needs the account that bought it.
let offlineCharacter;
const assetOf = (character) => otherAssets.get(character) || characterAsset;

startBtn.disabled = true;
startBtn.textContent = "LOADING…";

const gltfLoader = new GLTFLoader();
loadRiggedCharacterAsset()
  .then((asset) => {
    characterAsset = asset;
    assetsReady = true;
    startBtn.disabled = false;
    startBtn.textContent = LAUNCHED_FROM_DASHBOARD ? "ENTER ARENA" : "DROP IN";
    if (LAUNCHED_FROM_DASHBOARD) startGame();
  })
  .catch((err) => {
    console.error("Failed to load character model:", err);
    startBtn.textContent = "LOAD FAILED";
  });

// ---------- world/game state ----------
// `fighters` holds all 8 combatants; `player` points at whichever one is
// human-controlled (fighters[0] by convention, set fresh in resetMatch).
let fighters = [], player, bullets, structures, buildCooldown;
let state = "idle"; // idle | playing | over
let matchStats = { kills: 0, deaths: 0 };
let pointerLocked = false;
const keys = new Set();
let mouseDown = false;
let yaw = Math.PI; // camera yaw, radians
let pitch = -0.18;

// once the player dies, their body vanishes and control switches to a free
// fly-cam so they can keep watching the rest of the match instead of
// staring at a black screen or a frozen corpse
let spectatorMode = false;
const spectatorPos = { x: 0, y: 0, z: 0 };
const SPECTATOR_SPEED = 13;

function makeFighter(opts) {
  return {
    x: opts.x, z: opts.z, y: 0, vy: 0,
    facing: opts.facing, // radians, world-space heading
    team: opts.team,
    isPlayer: !!opts.isPlayer,
    onGround: true,
    ducking: false,
    hp: MAX_HP,
    cooldown: 0,
    hitFlash: 0,
    alive: true,
    isAI: !opts.isPlayer,
    currentTarget: null,
    model: opts.model,
    phase: 0,
    lastX: opts.x, lastZ: opts.z,
    stuckTimer: 0,
    hitReactionTimer: 0,
    firingTimer: 0,
    burstShotsLeft: 0,
    stats: opts.stats || NEEGY_STATS,
    followUps: 0, // bullets of the last click still to come
    followUpTimer: 0,
    _animFwd: 0,
    _animRight: 0,
  };
}

// generates `count` spawn slots clustered near the team's edge of the arena
// (blue at the far -X end, red at the far +X end), spread out in Z so a
// whole squad doesn't clump into one hitbox, and staggered slightly inward
// for the outer pairs. Works for any team size (1v1/3v3/5v5/...). With
// ARENA_HALF=52 that's roughly a 90-unit gap between the squads -- they have
// to actively push in and search each other out instead of colliding within
// a few seconds.
function generateTeamSpawns(edgeX, count) {
  const dirIn = edgeX < 0 ? 1 : -1; // step back toward the center for outer rings
  const facing = edgeX < 0 ? 0 : Math.PI;
  const slots = [{ x: edgeX, z: 0, facing }];
  for (let ring = 1; slots.length < count; ring++) {
    const z = ring * 4;
    const x = edgeX + dirIn * (ring - 1) * 2;
    slots.push({ x, z, facing });
    if (slots.length < count) slots.push({ x, z: -z, facing });
  }
  return slots.slice(0, count);
}
const TEAM_SPAWNS = {
  [TEAM_BLUE]: generateTeamSpawns(-44, TEAM_SIZE),
  [TEAM_RED]: generateTeamSpawns(44, TEAM_SIZE),
};

function resetMatch() {
  bullets && bullets.forEach((b) => scene.remove(b.mesh));
  structures && structures.forEach((s) => s.meshes.forEach((m) => { scene.remove(m); m.geometry.dispose(); }));
  fighters.forEach((f) => {
    scene.remove(f.model.group);
    // per-fighter GPU objects; the geometry and body textures are shared
    f.model.group.traverse((o) => {
      if (o.isSkinnedMesh) o.skeleton.dispose();
      if (o.userData.ownsTexture) { o.material.map.dispose(); o.material.dispose(); }
    });
  });
  fx.clear();

  bullets = [];
  structures = [];
  healthDrop = createHealthDrop(performance.now());
  shownHealthSpot = null;
  buildCooldown = 0;
  fighters = [];
  matchStats = { kills: 0, deaths: 0 };
  spectatorMode = false;
  hideRevivePrompt();

  const botNames = pickBotNames(TEAM_SIZE * 2 - 1);
  let botNameIdx = 0;

  if (mp.active) {
    buildMultiplayerFighters(botNames);
  } else {
    for (const team of [TEAM_BLUE, TEAM_RED]) {
      TEAM_SPAWNS[team].forEach((spawn, i) => {
        const isPlayer = team === TEAM_BLUE && i === 0;
        const asset = isPlayer ? assetOf(offlineCharacter) : characterAsset;
        const model = instantiateRiggedCharacter(asset);
        scene.add(model.group);
        const name = isPlayer ? "YOU" : botNames[botNameIdx++];
        if (!isPlayer) {
          model.group.add(makeTeamArrow(team));
          model.group.add(makeNameTag(team, name));
        }
        const f = makeFighter({ x: spawn.x, z: spawn.z, facing: spawn.facing, team, isPlayer, model, stats: asset.stats });
        f.netName = name;
        fighters.push(f);
        if (isPlayer) player = f;
      });
    }
  }

  // start out looking at the enemy's end of the map, not off to one side
  yaw = player && player.x > 0 ? -Math.PI / 2 : Math.PI / 2;
  pitch = -0.12;
}

// The server's roster is the single source of truth for who is in the match:
// every client builds the same fighters, at the same spawns, from the same
// (team, slot) pairs -- so an entity is the same character on every screen.
//
// Which ones we actually *simulate* is the only thing that differs per client:
//   ours + human  -> the player, driven by input
//   ours + bot    -> the existing single-player AI
//   someone elses -> not simulated at all; interpolated from snapshots
function buildMultiplayerFighters(botNames) {
  let botNameIdx = 0;
  for (const ent of mp.roster) {
    const team = ent.team === 0 ? TEAM_BLUE : TEAM_RED;
    const spawn = TEAM_SPAWNS[team][ent.slot] || TEAM_SPAWNS[team][0];
    const isMine = mp.owned.has(ent.id);
    const isPlayer = ent.id === mp.myEntityId;

    const asset = assetOf(ent.character);
    const model = instantiateRiggedCharacter(asset);
    scene.add(model.group);

    const label = ent.name || (ent.isBot ? botNames[botNameIdx++] : "player");
    if (!isPlayer) {
      model.group.add(makeTeamArrow(team));
      model.group.add(makeNameTag(team, label));
    }

    const f = makeFighter({ x: spawn.x, z: spawn.z, facing: spawn.facing, team, isPlayer, model, stats: asset.stats });
    f.hp = ent.hp;
    f.alive = ent.alive;
    f.netName = label;
    // Only run AI for bots we own. A remote player's character must never be
    // driven by our AI -- it is driven by their machine, via the server.
    f.isAI = isMine && !isPlayer;
    MP.bindFighter(ent.id, f);
    fighters.push(f);
    if (isPlayer) player = f;
  }
  // Safety net: if the roster never arrived we would have no player at all.
  if (!player && fighters.length) player = fighters[0];
}

// ---------- structures ----------
function footprintXZ(s, x, z) {
  return x > s.x1 && x < s.x2 && z > s.z1 && z < s.z2;
}

function rampHeightAt(ramp, x, z) {
  const relX = x - ramp.baseX, relZ = z - ramp.baseZ;
  const along = relX * ramp.dirX + relZ * ramp.dirZ;
  const perp = relX * -ramp.dirZ + relZ * ramp.dirX;
  if (along < -0.2 || along > ramp.length || Math.abs(perp) > ramp.width / 2) return null;
  const t = Math.max(0, Math.min(1, along / ramp.length));
  return t * ramp.height;
}

const MAX_BUILD_Y = 4;
function placeStructure(f, type) {
  if (buildCooldown > 0) return;
  // walls and ramps stand on the ground, so from up here one would appear far below
  if (f.y > MAX_BUILD_Y) {
    if (f.isPlayer) gameHud.toast("CAN'T BUILD UP HERE");
    return;
  }
  buildCooldown = BUILD_COOLDOWN;
  const dirX = Math.sin(f.facing), dirZ = Math.cos(f.facing);
  const baseX = f.x + dirX * BUILD_OFFSET;
  const baseZ = f.z + dirZ * BUILD_OFFSET;

  if (type === "wall") {
    const perpX = dirZ, perpZ = -dirX;
    const mesh = new THREE.Mesh(
      new THREE.BoxGeometry(WALL_LEN, WALL_H, WALL_THICK),
      woodMat
    );
    mesh.position.set(baseX, WALL_H / 2, baseZ);
    mesh.rotation.y = Math.atan2(perpX, perpZ);
    mesh.castShadow = true;
    mesh.receiveShadow = true;
    scene.add(mesh);
    const halfLen = WALL_LEN / 2;
    structures.push({
      type: "wall",
      x1: baseX - Math.abs(perpX) * halfLen - Math.abs(dirX) * WALL_THICK,
      x2: baseX + Math.abs(perpX) * halfLen + Math.abs(dirX) * WALL_THICK,
      z1: baseZ - Math.abs(perpZ) * halfLen - Math.abs(dirZ) * WALL_THICK,
      z2: baseZ + Math.abs(perpZ) * halfLen + Math.abs(dirZ) * WALL_THICK,
      h: WALL_H, hp: STRUCT_HP, maxHp: STRUCT_HP, meshes: [mesh],
    });
  } else {
    const mesh = new THREE.Mesh(
      new THREE.BoxGeometry(RAMP_WIDTH, 0.4, RAMP_LEN * 1.02),
      woodMat
    );
    const slope = Math.atan2(RAMP_H, RAMP_LEN);
    mesh.position.set(baseX + dirX * RAMP_LEN / 2, RAMP_H / 2, baseZ + dirZ * RAMP_LEN / 2);
    mesh.rotation.y = Math.atan2(dirX, dirZ);
    mesh.rotation.x = -slope;
    mesh.castShadow = true;
    mesh.receiveShadow = true;
    scene.add(mesh);
    structures.push({
      type: "ramp",
      baseX, baseZ, dirX, dirZ, length: RAMP_LEN, width: RAMP_WIDTH, height: RAMP_H,
      x1: Math.min(baseX, baseX + dirX * RAMP_LEN) - RAMP_WIDTH,
      x2: Math.max(baseX, baseX + dirX * RAMP_LEN) + RAMP_WIDTH,
      z1: Math.min(baseZ, baseZ + dirZ * RAMP_LEN) - RAMP_WIDTH,
      z2: Math.max(baseZ, baseZ + dirZ * RAMP_LEN) + RAMP_WIDTH,
      hp: STRUCT_HP, maxHp: STRUCT_HP, meshes: [mesh],
    });
  }

  if (structures.length > MAX_STRUCTURES) {
    const old = structures.shift();
    old.meshes.forEach((m) => scene.remove(m));
  }
  playBuildSfx();
}

function destroyStructure(s) {
  s.meshes.forEach((m) => {
    const { width, height, depth } = m.geometry.parameters;
    fx.fracture(m, width, height, depth);
    scene.remove(m);
    m.geometry.dispose();
  });
  const i = structures.indexOf(s);
  if (i >= 0) structures.splice(i, 1);
}

// ---------- collision ----------
function surfaceHeightAt(x, z) {
  let best = 0;
  for (const b of buildings) if (footprintXZ(b, x, z)) best = Math.max(best, b.h);
  for (const c of crates) if (footprintXZ(c, x, z)) best = Math.max(best, c.h);
  for (const c of cars) if (footprintXZ(c, x, z)) best = Math.max(best, c.h);
  if (footprintXZ(centerPlatform, x, z)) best = Math.max(best, centerPlatform.h);
  if (onTrampoline(x, z)) best = Math.max(best, TRAMPOLINE.h);
  for (const s of structures) {
    if (s.type === "wall") {
      if (footprintXZ(s, x, z)) best = Math.max(best, s.h);
    } else {
      const rh = rampHeightAt(s, x, z);
      if (rh !== null) best = Math.max(best, rh);
    }
  }
  return best;
}

// What this fighter would land on. A floating platform only counts from above:
// from below you pass up through it, so a bounce never ends on its underside.
function groundUnder(f) {
  const ground = surfaceHeightAt(f.x, f.z);
  if (f.y >= PLATFORM.h - 0.01 && PLATFORMS.some((p) => footprintXZ(p, f.x, f.z))) return Math.max(ground, PLATFORM.h);
  return ground;
}

function resolveBlockersXZ(f, nextX, nextZ) {
  const blockers = [...buildings, ...crates, ...trees, ...cars];
  for (const s of structures) if (s.type === "wall") blockers.push(s);
  for (const b of blockers) {
    const highEnough = f.y >= b.h - 0.05;
    if (highEnough) continue;
    if (nextX > b.x1 - PLAYER_RADIUS && nextX < b.x2 + PLAYER_RADIUS && nextZ > b.z1 - PLAYER_RADIUS && nextZ < b.z2 + PLAYER_RADIUS) {
      const overlapX = Math.min(nextX - (b.x1 - PLAYER_RADIUS), (b.x2 + PLAYER_RADIUS) - nextX);
      const overlapZ = Math.min(nextZ - (b.z1 - PLAYER_RADIUS), (b.z2 + PLAYER_RADIUS) - nextZ);
      if (overlapX < overlapZ) {
        nextX = f.x <= (b.x1 + b.x2) / 2 ? b.x1 - PLAYER_RADIUS : b.x2 + PLAYER_RADIUS;
      } else {
        nextZ = f.z <= (b.z1 + b.z2) / 2 ? b.z1 - PLAYER_RADIUS : b.z2 + PLAYER_RADIUS;
      }
    }
  }
  return [nextX, nextZ];
}

// ---------- combat ----------
// a glowing streak along the flight path; brighter than 1.0 so it blooms
const bulletGeo = new THREE.CylinderGeometry(0.022, 0.012, 0.85, 6).rotateX(Math.PI / 2);
const bulletMat = new THREE.MeshBasicMaterial({ color: new THREE.Color(6, 3.6, 1.2), fog: false });
const _z = new THREE.Vector3(0, 0, 1), _dir = new THREE.Vector3();
function makeTracer(x, y, z, dx, dy, dz) {
  const mesh = new THREE.Mesh(bulletGeo, bulletMat);
  mesh.position.set(x, y, z);
  mesh.quaternion.setFromUnitVectors(_z, _dir.set(dx, dy, dz).normalize());
  scene.add(mesh);
  return mesh;
}

// A bullet's real path starts at the chest, so that a gun poking through a wall
// cannot shoot past it. It is drawn from the tip of the gun instead, easing onto
// the real path over the first few units. Called once the shooter is posed.
const TRACER_JOIN = 8;
const _tip = new THREE.Vector3();
function leaveGun(b) {
  b.owner.model.muzzle(_tip);
  fx.muzzle(_tip.x, _tip.y, _tip.z);
  b.offset = { x: _tip.x - b.x, y: _tip.y - b.y, z: _tip.z - b.z };
  b.flown = 0;
  _dir.set(b.dirX, b.dirY, b.dirZ).multiplyScalar(TRACER_JOIN).sub(b.offset).normalize();
  b.mesh.quaternion.setFromUnitVectors(_z, _dir);
}

// Would a bullet at this point be stopped? The same solids the bullet loop in
// update() tests: cars and ramps are deliberately not among them.
function stopsBullet(x, y, z) {
  if (y <= 0 || insidePlatform(x, y, z)) return true;
  const inside = (b) => y < b.h && footprintXZ(b, x, z);
  return crates.some(inside) || trees.some(inside) || buildings.some(inside)
    || structures.some((s) => s.type === "wall" && inside(s));
}

// The camera looks past the player's shoulder, so the crosshair's line and the
// gun's line are different lines. Find what the crosshair is actually on, then
// aim the gun at that point.
const AIM_RANGE = 90, AIM_STEP = 0.15;
function aimFromMuzzle(f) {
  const lx = Math.sin(yaw) * Math.cos(pitch), ly = Math.sin(pitch), lz = Math.cos(yaw) * Math.cos(pitch);
  const ox = f.x, oy = f.y + PLAYER_EYE_H * 0.85, oz = f.z;
  const cam = cameraSpot(f);
  // start level with the player: things between camera and player are behind the gun
  let t = Math.max(0, (ox - cam.x) * lx + (oy - cam.y) * ly + (oz - cam.z) * lz) + 0.6;
  for (; t < AIM_RANGE; t += AIM_STEP) {
    const x = cam.x + lx * t, y = cam.y + ly * t, z = cam.z + lz * t;
    if (stopsBullet(x, y, z)) break;
    if (fighters.some((o) => o.alive && o.team !== f.team
      && Math.hypot(x - o.x, z - o.z) < 0.4 && Math.abs(y - (o.y + SPRITE_H * 0.5)) < SPRITE_H * 0.55)) break;
  }
  // Nose to a wall the point is almost beside the gun; without a floor on the
  // distance the shot would fly off sideways.
  t = Math.max(t, cam.back + 2.5);
  const dx = cam.x + lx * t - ox, dy = cam.y + ly * t - oy, dz = cam.z + lz * t - oz;
  const len = Math.hypot(dx, dy, dz);
  return [dx / len, dy / len, dz / len, len];
}

// The camera can see past a tree or corner that the gun cannot shoot past.
function gunBlocked(f) {
  const [dx, dy, dz, len] = aimFromMuzzle(f);
  const oy = f.y + PLAYER_EYE_H * 0.85;
  for (let d = 0.6; d < len - 0.8; d += 0.2) {
    if (stopsBullet(f.x + dx * d, oy + dy * d, f.z + dz * d)) return true;
  }
  return false;
}

function shoot(f) {
  if (f.cooldown > 0) return;
  f.cooldown = f.isAI ? AI_SHOOT_COOLDOWN : SHOOT_COOLDOWN;
  f.followUps = f.stats.shots - 1;
  f.followUpTimer = FOLLOW_UP_DELAY;
  fireBullet(f);
}

function fireFollowUps(f, dt) {
  if (!f.followUps) return;
  f.followUpTimer -= dt;
  if (f.followUpTimer > 0) return;
  f.followUps--;
  f.followUpTimer += FOLLOW_UP_DELAY;
  fireBullet(f);
}

function fireBullet(f) {
  f.firingTimer = 0.25;

  let dirX, dirY, dirZ;
  if (f.isAI) {
    // aim a real 3D vector at this bot's chosen target, so height differences matter
    const target = f.currentTarget;
    if (!target) return;
    const tx = target.x - f.x;
    const ty = (target.y + SPRITE_H * 0.5) - (f.y + PLAYER_EYE_H * 0.85);
    const tz = target.z - f.z;
    const len = Math.hypot(tx, ty, tz) || 1;
    dirX = tx / len; dirY = ty / len; dirZ = tz / len;
  } else {
    [dirX, dirY, dirZ] = aimFromMuzzle(f);
  }

  const bx = f.x + dirX * 0.6, by = f.y + PLAYER_EYE_H * 0.85 + dirY * 0.3, bz = f.z + dirZ * 0.6;
  const mesh = makeTracer(bx, by, bz, dirX, dirY, dirZ);
  bullets.push({ x: bx, y: by, z: bz, dirX, dirY, dirZ, dmg: (f.isAI ? AI_BULLET_DAMAGE : BULLET_DAMAGE) * f.stats.damage, owner: f, mesh, life: 2.2 });
  playShootSfx(f.isAI);
  // Let the other clients draw the muzzle flash. Only the bullet's *effect*
  // (a hit claim) is authoritative; this is purely so shots are visible.
  if (mp.active && f.entityId && !f.isRemote) {
    MP.reportShot(f.entityId, bx, by, bz, dirX, dirY, dirZ);
  }
}

// records who got credit for a kill/death this match -- used at match end to
// write XP back to the local profile (see profile.js)
function registerKill(killerFighter, victimFighter) {
  gameHud.kill(killerFighter, victimFighter, player);
  if (killerFighter && killerFighter.isPlayer) matchStats.kills++;
  if (victimFighter && victimFighter.isPlayer) matchStats.deaths++;
}

function endMatch(winningTeam) {
  state = "over";
  document.exitPointerLock && document.exitPointerLock();
  const won = winningTeam === player.team;
  const title = won ? "YOU WIN" : "YOU DIED";

  recordMatchResult(loadProfile(), { kills: matchStats.kills, deaths: matchStats.deaths, won });
  const xpEarned = matchStats.kills * XP_PER_KILL + XP_PER_GAME;
  const subtitle = (won ? "Your squad cleared the arena." : "Your squad was wiped out.")
    + ` — ${matchStats.kills} kill${matchStats.kills === 1 ? "" : "s"}, +${xpEarned} XP`;

  showOverlay(title, subtitle, "PLAY AGAIN", true);

  // Also push the result to the server so it lands on the global ranking
  // under the player's X handle. Fire-and-forget on purpose: the local
  // profile above is already saved, so a signed-out player or an offline
  // backend costs the shared leaderboard entry and nothing else. The
  // overlay is already on screen; append to it only if this succeeds.
  submitMatchResult({ kills: matchStats.kills, deaths: matchStats.deaths, xp: xpEarned })
    .then((serverPlayer) => {
      if (!serverPlayer || state !== "over") return;
      appendOverlaySubtitle(` · saved to @${serverPlayer.handle} (${serverPlayer.xp} XP total)`);
    })
    .catch(() => {});
}

// call once per frame from update(dt) -- ends the match the instant either
// team has no fighters left alive
function checkMatchEnd() {
  if (state !== "playing") return;
  // In multiplayer the server decides, and tells everyone at once -- deciding
  // locally would let two clients disagree about who won.
  if (mp.active) return;
  const blueAlive = fighters.some((f) => f.team === TEAM_BLUE && f.alive);
  const redAlive = fighters.some((f) => f.team === TEAM_RED && f.alive);
  if (!blueAlive) endMatch(TEAM_RED);
  else if (!redAlive) endMatch(TEAM_BLUE);
}

// ---------- AI ----------
function nearestCover(x, z) {
  let best = null, bestDist = Infinity;
  const candidates = [...buildings, ...crates, ...trees, ...cars];
  for (const s of structures) if (s.type === "wall") candidates.push(s);
  for (const c of candidates) {
    const cx = (c.x1 + c.x2) / 2, cz = (c.z1 + c.z2) / 2;
    const d = Math.hypot(cx - x, cz - z);
    if (d < bestDist) { bestDist = d; best = c; }
  }
  return best;
}

// nearest living fighter on a different team from f -- each bot re-picks
// every frame, so a squad naturally redistributes fire as targets die
function findNearestEnemy(f) {
  let best = null, bestDist = Infinity;
  for (const other of fighters) {
    if (other === f || !other.alive || other.team === f.team) continue;
    const d = Math.hypot(other.x - f.x, other.z - f.z);
    if (d < bestDist) { bestDist = d; best = other; }
  }
  return best;
}

// how many bots on the SAME team are allowed to be actively firing (i.e.
// mid-burst) at the same instant -- keeps a squad from turning into a
// constant wall of gunfire and forces the rest to hold, move, or hide instead
const MAX_CONCURRENT_AI_SHOOTERS_PER_TEAM = 2;
function countActiveAITeamShooters(f) {
  let n = 0;
  for (const other of fighters) {
    if (other !== f && other.isAI && other.team === f.team && other.firingTimer > 0) n++;
  }
  return n;
}

// ---- errands: a bot breaking off to fetch the health drop, or to take the
// high ground on a floating platform ----
const between = (lo, hi) => lo + Math.random() * (hi - lo);
const platformAt = (x, z) => PLATFORMS.find((p) => footprintXZ(p, x, z));
const nearestTo = (f, list, at = (o) => o) => list.reduce((best, o) => {
  const d = Math.hypot(at(o)[0] - f.x, at(o)[1] - f.z);
  return !best || d < best.d ? { o, d } : best;
}, null);

function chooseErrand(f, target) {
  const mates = fighters.filter((o) => o !== f && o.isAI && o.alive && o.team === f.team && !o.isRemote);
  const drop = healthSpot();
  if (drop && f.hp <= 80) {
    const far = (o) => Math.hypot(o.x - drop.x, o.z - drop.z);
    // one runner per squad, the closest hurt one, and that can be a human the
    // bot should leave it to -- unless this bot is desperate
    const closer = fighters.some((o) => o !== f && o.alive && o.team === f.team && o.hp <= 80 && far(o) < far(f));
    const mine = !closer && !mates.some((o) => o.errand?.kind === "health");
    if (mine || f.hp <= 40) return { kind: "health", drop, x: drop.x, z: drop.z, platform: drop.y > 1 ? platformAt(drop.x, drop.z) : null, left: 25 };
  }
  if (f.perchWait > 0) return null;
  const pad = nearestTo(f, TRAMPOLINE_SPOTS);
  if (pad.d > 30) return null;
  f.perchWait = between(5, 9);
  // much keener when the enemy is already up there
  if (Math.random() > (target.y > 8 ? 0.95 : 0.6)) return null;
  if (mates.filter((o) => o.errand?.kind === "perch").length >= (TEAM_SIZE > 3 ? 2 : 1)) return null;
  const free = PLATFORMS.filter((p) => p.z === pad.o[1] && !mates.some((o) => o.errand?.platform === p));
  if (!free.length) return null;
  const platform = free[Math.floor(Math.random() * free.length)];
  return { kind: "perch", platform, x: platform.x, z: platform.z, left: 25, stay: between(5, 9) };
}

// Where the current errand wants the bot to walk right now, or null when there
// is none. Worked out from its position alone, so a missed bounce or a shove
// off the edge just sends it round again.
function errandStep(f, target, dt) {
  f.perchWait = (f.perchWait ?? between(3, 10)) - dt;
  f.errandCheck = (f.errandCheck ?? Math.random() * 0.4) - dt;
  let e = f.errand;
  if (e) {
    e.left -= dt;
    if (e.left <= 0 || (e.kind === "health" && (healthSpot()?.x !== e.drop.x || healthSpot()?.z !== e.drop.z || f.hp >= MAX_HP))) e = f.errand = null;
  }
  // a bot on its way up to a perch still drops that for health it needs
  if ((!e || e.kind === "perch") && f.errandCheck <= 0) {
    f.errandCheck = 0.4;
    const next = chooseErrand(f, target);
    if (next && (!e || next.kind === "health")) e = f.errand = next;
  }
  if (!e) return null;

  const p = e.platform;
  if (!p) return { x: e.x, z: e.z, stop: 0.2 };
  if (f.y > PLATFORM.h - 0.05 && f.onGround && footprintXZ(p, f.x, f.z)) {
    if (e.kind === "health") return { x: e.x, z: e.z, stop: 0.2 };
    e.stay -= dt;
    if (e.stay <= 0) { f.errand = null; f.perchWait = between(12, 24); return null; }
    // stand at the edge nearest the enemy, or the floor blocks every shot down
    const clamp = (v, lo, hi) => Math.max(lo + 0.45, Math.min(hi - 0.45, v));
    return { x: clamp(target.x, p.x1, p.x2), z: clamp(target.z, p.z1, p.z2), stop: 0.25, perched: true };
  }
  if (f.bounced) return { x: p.x, z: p.z, stop: 0.3 };
  const [padX, padZ] = nearestTo(f, TRAMPOLINE_SPOTS.filter((t) => t[1] === p.z)).o;
  if (f.onGround && Math.abs(f.y - TRAMPOLINE.h) < 0.05 && Math.hypot(f.x - padX, f.z - padZ) < TRAMPOLINE.radius * 0.7) jump(f);
  return { x: padX, z: padZ, stop: 0.2 };
}

// Straight at the goal, stepping round whatever stops it.
function steerTo(f, step, dt) {
  const dx = step.x - f.x, dz = step.z - f.z, d = Math.hypot(dx, dz);
  if (d < step.stop) { f.detour = 0; return [0, 0]; }
  const made = Math.hypot(f.x - (f.steerX ?? f.x), f.z - (f.steerZ ?? f.z));
  f.steerX = f.x; f.steerZ = f.z;
  f.slowFor = f.onGround && made < MOVE_SPEED * dt * 0.4 ? (f.slowFor || 0) + dt : 0;
  if (f.slowFor > 0.2) {
    f.detour = between(0.5, 1.1);
    f.detourSide = Math.random() < 0.5 ? -1 : 1;
    f.slowFor = 0;
  }
  const ux = dx / d, uz = dz / d;
  if (!(f.detour > 0)) return [ux, uz];
  f.detour -= dt;
  return [ux * 0.25 - uz * f.detourSide, uz * 0.25 + ux * f.detourSide];
}

function updateAI(f, dt) {
  const target = findNearestEnemy(f);
  f.currentTarget = target;
  if (!target) { f.ducking = false; f._animFwd = 0; f._animRight = 0; return; } // f's whole opposing team is already down -- just hold position

  const dx = target.x - f.x, dz = target.z - f.z;
  const dist = Math.hypot(dx, dz);
  f.facing = Math.atan2(dx, dz);

  // ---- tactical state machine: alternate between pushing/engaging in the
  // open and falling back to cover to break line of sight, instead of
  // dueling head-on nonstop like a turret ----
  if (f.aiState === undefined) { f.aiState = "engage"; f.aiStateTimer = 1.0 + Math.random() * 1.5; }
  f.aiStateTimer -= dt;
  if (f.aiStateTimer <= 0) {
    if (f.aiState === "engage") {
      f.aiState = "cover";
      f.aiStateTimer = 1.4 + Math.random() * 1.8;
      f.coverTarget = nearestCover(f.x, f.z);
    } else {
      f.aiState = "engage";
      f.aiStateTimer = 1.2 + Math.random() * 1.8;
    }
  }
  // badly hurt overrides whatever it was doing and forces a retreat to cover
  if (f.hp < 45 && f.aiState !== "cover") {
    f.aiState = "cover";
    f.aiStateTimer = Math.max(f.aiStateTimer, 1.6);
    f.coverTarget = nearestCover(f.x, f.z);
  }

  let moveX = 0, moveZ = 0;
  let wantsToDuck = false;
  let atCover = false;

  if (f.aiState === "cover" && f.coverTarget) {
    const cx = (f.coverTarget.x1 + f.coverTarget.x2) / 2, cz = (f.coverTarget.z1 + f.coverTarget.z2) / 2;
    const cdx = cx - f.x, cdz = cz - f.z, clen = Math.hypot(cdx, cdz) || 1;
    if (clen > 1.6) {
      moveX = cdx / clen; moveZ = cdz / clen;
    } else {
      atCover = true;
      wantsToDuck = true; // hunkered down behind cover
    }
  } else {
    // engage: approach/retreat to hold a preferred range, like before
    if (dist > AI_PREFERRED_RANGE + 3) { moveX = dx / dist; moveZ = dz / dist; }
    else if (dist < AI_PREFERRED_RANGE - 4) { moveX = -dx / dist; moveZ = -dz / dist; }

    // strafe perpendicular to the target, flipping direction every second
    // or so, so it isn't just a straight line walking into fire
    f.strafeTimer = (f.strafeTimer ?? 0) - dt;
    if (f.strafeTimer <= 0) {
      f.strafeDir = Math.random() < 0.5 ? -1 : 1;
      f.strafeTimer = 0.6 + Math.random() * 0.9;
    }
    if (dist > 0.001) {
      moveX += (-dz / dist) * f.strafeDir * 0.8;
      moveZ += (dx / dist) * f.strafeDir * 0.8;
    }
  }

  // an errand beats both of the above, but the bot still shoots on the way
  const errand = errandStep(f, target, dt);
  if (errand) {
    [moveX, moveZ] = steerTo(f, errand, dt);
    wantsToDuck = atCover = false;
    // look where it is running unless there is someone near enough to fight
    if (!errand.perched && dist > AI_PREFERRED_RANGE + 7 && Math.hypot(moveX, moveZ) > 0.01) f.facing = Math.atan2(moveX, moveZ);
  }
  const engaging = Boolean(errand) || f.aiState === "engage";

  const mlen = Math.hypot(moveX, moveZ);
  if (mlen > 0.001) { moveX /= mlen; moveZ /= mlen; }

  // animation intent from the steering vector itself (stable) rather than
  // the position delta it produces after collision resolution (noisy)
  f._animFwd = moveX * Math.sin(f.facing) + moveZ * Math.cos(f.facing);
  f._animRight = moveX * Math.sin(f.facing - Math.PI / 2) + moveZ * Math.cos(f.facing - Math.PI / 2);

  const nextX = f.x + moveX * MOVE_SPEED * dt;
  const nextZ = f.z + moveZ * MOVE_SPEED * dt;
  const [rx, rz] = resolveBlockersXZ(f, nextX, nextZ);
  f.x = Math.max(-ARENA_HALF, Math.min(ARENA_HALF, rx));
  f.z = Math.max(-ARENA_HALF, Math.min(ARENA_HALF, rz));
  f.ducking = wantsToDuck && f.onGround;

  if (f.onGround) {
    const moved = Math.hypot(f.x - f.lastX, f.z - f.lastZ);
    if (moved < 0.01 && (moveX !== 0 || moveZ !== 0)) f.stuckTimer += dt;
    else f.stuckTimer = 0;
    // occasional tactical hop while pushing (dodges shots, breaks up the
    // silhouette) on top of the anti-stuck fallback jump
    const tacticalJumpChance = errand ? 0 : engaging && !atCover ? 0.006 : 0.0012;
    if (f.stuckTimer > 0.25 || Math.random() < tacticalJumpChance) {
      jump(f);
      f.stuckTimer = 0;
    }
  }
  f.lastX = f.x; f.lastZ = f.z;

  // tactical build: drop a wall for cover when caught in the open at
  // close-mid range, instead of only ever building near ambush range
  if (engaging && !errand && dist < 9 && structures.length < MAX_STRUCTURES && Math.random() < 0.01) {
    placeStructure(f, "wall");
  }

  // ---- firing discipline: short bursts with a real pause after, and only
  // if the squad hasn't already got its cap of shooters going right now ----
  const inFiringRange = dist < AI_PREFERRED_RANGE + (errand?.perched ? 18 : 7);
  if (engaging && !f.ducking && inFiringRange) {
    if (f.burstShotsLeft > 0 && f.cooldown <= 0) {
      if (countActiveAITeamShooters(f) < MAX_CONCURRENT_AI_SHOOTERS_PER_TEAM) {
        shoot(f);
        f.burstShotsLeft--;
        if (f.burstShotsLeft <= 0) f.cooldown = Math.max(f.cooldown, 0.9 + Math.random() * 1.1);
      }
    } else if (!f.burstShotsLeft && f.cooldown <= 0 && Math.random() < 0.05) {
      f.burstShotsLeft = 2 + Math.floor(Math.random() * 3); // 2-4 round burst, then holds fire
    }
  } else if (atCover && wantsToDuck && dist < AI_PREFERRED_RANGE + 4 && Math.random() < 0.01) {
    // occasional defensive pot-shot from behind cover, same squad cap applies
    if (countActiveAITeamShooters(f) < MAX_CONCURRENT_AI_SHOOTERS_PER_TEAM) shoot(f);
  }

}

// ---------- input ----------
window.addEventListener("keydown", (e) => {
  const k = e.key.toLowerCase();
  // One key for one item. R spends it whichever way is currently legal: a
  // refill while you are hurt and standing, or a revive inside the window
  // after a death too fast to react to. It does nothing the rest of the time.
  if (k === "r") useExtraLife();
  if (k === "o" && !e.repeat) cycleQuality();
  if (k === "v" && !e.repeat && !spectatorMode) shoulder = -shoulder;
  keys.add(k);
});
window.addEventListener("keyup", (e) => keys.delete(e.key.toLowerCase()));
// If the window/tab loses focus for even an instant while a movement key is
// held -- taking a screenshot, alt-tabbing, clicking outside the game -- the
// browser doesn't reliably deliver the matching keyup once focus returns.
// That leaves a key like "s" permanently stuck "held" in this Set, silently
// fighting whatever the player is actually pressing (e.g. walking forward
// while a phantom "back" is also active), which reads as random backward
// jumps during otherwise-normal forward movement. Clearing all held keys on
// blur means a real physical hold always requires a fresh keydown after
// refocusing, which is standard behavior in browser games for this reason.
window.addEventListener("blur", () => {
  keys.clear();
  mouseDown = false;
});
canvas.addEventListener("mousedown", () => (mouseDown = true));
window.addEventListener("mouseup", () => (mouseDown = false));
const lockHint = document.getElementById("lockHint");

function updateLockHint() {
  if (!lockHint) return;
  lockHint.classList.toggle("hidden", pointerLocked || state !== "playing");
}

document.addEventListener("pointerlockchange", () => {
  pointerLocked = document.pointerLockElement === canvas;
  updateLockHint();
});

// Capture the mouse on click, every time it is not already captured.
//
// Requesting it once inside startGame() is not enough, and that is what broke
// looking around entirely: arriving from the dashboard starts the match
// automatically, with no user gesture for the browser to attach the request
// to, and startGame() is async besides -- so by the time it asked, any user
// activation from a click had already been consumed by the awaits. A click
// handler is the one place the gesture is guaranteed to be live.
canvas.addEventListener("click", () => {
  if (state !== "playing" || pointerLocked) return;
  canvas.requestPointerLock && canvas.requestPointerLock();
});
window.addEventListener("mousemove", (e) => {
  if (!pointerLocked) return;
  yaw -= e.movementX * 0.0022;
  pitch -= e.movementY * 0.0018;
  // spectating gets a much wider look range (near-vertical) to freely scan
  // the arena; normal play stays clamped to a natural FPS-style range
  pitch = spectatorMode ? Math.max(-1.5, Math.min(1.5, pitch)) : Math.max(-0.9, Math.min(0.5, pitch));
});

// ---------- fighter update ----------
// How far up or down this character should be looking. Only ever used to bend
// the drawn skeleton; shots are aimed by shoot() and never read it.
function aimPitchOf(f, dt) {
  let want = 0;
  if (f.isPlayer) want = pitch;
  else if (f.currentTarget && f.currentTarget.alive) {
    const t = f.currentTarget;
    want = Math.atan2(t.y - f.y, Math.hypot(t.x - f.x, t.z - f.z) || 1);
  }
  f.aimPitch = (f.aimPitch ?? 0) + (want - (f.aimPitch ?? 0)) * Math.min(1, dt * 14);
  return f.aimPitch;
}

// Remote characters still need their model positioned, their clip played and
// their death handled -- just none of the input/AI/physics that would move them.
function updateRemoteFighter(f, dt) {
  if (!f.alive) {
    if (f.model.group.visible) {
      f.model.group.visible = false;
      fx.burst(f.x, f.y + 0.6, f.z, f.team === TEAM_BLUE ? 0x3f8dff : 0xff4d4d);
    }
    return;
  }
  if (f.hitFlash > 0) f.hitFlash -= dt;

  const clipName = f._netAnim || "RifleAimingIdle";
  f._lastClipName = clipName;
  const oneShot = clipName === "HitReaction";
  f.model.play(clipName, { loop: !oneShot, clampWhenFinished: oneShot });
  f.model.group.scale.set(RIGGED_MODEL_SCALE, RIGGED_MODEL_SCALE, RIGGED_MODEL_SCALE);
  f.model.beforeMix();
  f.model.mixer.update(dt);

  f.model.group.position.set(f.x, f.y, f.z);
  f.model.group.rotation.y = f.facing;
  f.model.aim(f.facing, aimPitchOf(f, dt));

  const flashMix = f.hitFlash > 0 ? Math.max(0, Math.sin(f.hitFlash * 40)) : 0;
  f.model.bodyMat.color.copy(f.model.bodyBase).lerp(WHITE, flashMix);
}

// Off a trampoline any jump is the big one.
function jump(f) {
  f.bounced = onTrampoline(f.x, f.z) && Math.abs(f.y - TRAMPOLINE.h) < 0.05;
  f.vy = f.bounced ? TRAMPOLINE_SPEED : JUMP_SPEED;
  f.onGround = false;
  if (!f.bounced) { playJumpSfx(); return; }
  playBounceSfx();
  for (let i = 0; i < 4; i++) fx.footstep(f.x, f.y, f.z);
}

function updateFighter(f, dt) {
  // A character owned by another player: their machine decides where it is and
  // what it is doing. We only play the animation clip they told us about and
  // let mp.applyRemoteTransforms() move it. Running any of the code below for
  // them would fight the network state and desync the two screens.
  if (f.isRemote) {
    updateRemoteFighter(f, dt);
    return;
  }
  if (!f.alive) {
    // vanish once, right when they die -- stop moving/shooting/animating
    // entirely rather than leaving a corpse that keeps acting
    f.followUps = 0;
    if (f.model.group.visible) {
      f.model.group.visible = false;
      fx.burst(f.x, f.y + 0.6, f.z, f.team === TEAM_BLUE ? 0x3f8dff : 0xff4d4d);
    }
    return;
  }

  fireFollowUps(f, dt); // before any new click, which restarts the count
  if (!f.isAI) {
    const forward = keys.has("w");
    const back = keys.has("s");
    const left = keys.has("a");
    const right = keys.has("d");
    const wantsJump = keys.has(" ");
    const duck = keys.has("shift") || keys.has("c");
    const fire = keys.has("f") || mouseDown;

    f.ducking = duck && f.onGround;
    f.holdsDuck = duck;

    const camForwardX = Math.sin(yaw), camForwardZ = Math.cos(yaw);
    const camRightX = Math.sin(yaw - Math.PI / 2), camRightZ = Math.cos(yaw - Math.PI / 2);

    let mx = 0, mz = 0;
    if (!f.ducking) {
      if (forward) { mx += camForwardX; mz += camForwardZ; }
      if (back) { mx -= camForwardX; mz -= camForwardZ; }
      if (right) { mx += camRightX; mz += camRightZ; }
      if (left) { mx -= camRightX; mz -= camRightZ; }
    }
    f.facing = yaw; // player always faces the camera direction, like a real TPS
    const mlen = Math.hypot(mx, mz);
    if (mlen > 0.001) {
      mx /= mlen; mz /= mlen;
      const nextX = f.x + mx * MOVE_SPEED * dt;
      const nextZ = f.z + mz * MOVE_SPEED * dt;
      const [rx, rz] = resolveBlockersXZ(f, nextX, nextZ);
      f.x = Math.max(-ARENA_HALF, Math.min(ARENA_HALF, rx));
      f.z = Math.max(-ARENA_HALF, Math.min(ARENA_HALF, rz));
    }
    // animation intent straight from the held keys (camera-relative, and
    // facing === yaw for the player) -- immune to the collision/position
    // jitter that made realized-displacement-based picking flicker
    f._animFwd = f.ducking ? 0 : (forward ? 1 : 0) - (back ? 1 : 0);
    f._animRight = f.ducking ? 0 : (right ? 1 : 0) - (left ? 1 : 0);

    if (wantsJump && f.onGround) jump(f);
    if (fire) shoot(f);
    if (keys.has("q")) placeStructure(f, "wall");
    if (keys.has("e")) placeStructure(f, "ramp");
  } else {
    updateAI(f, dt);
  }

  if (f.cooldown > 0) f.cooldown = Math.max(0, f.cooldown - dt);
  if (f.hitReactionTimer > 0) f.hitReactionTimer = Math.max(0, f.hitReactionTimer - dt);
  if (f.firingTimer > 0) f.firingTimer = Math.max(0, f.firingTimer - dt);

  const ground = groundUnder(f);
  f.vy += GRAVITY * dt;
  // the half-step term keeps a bounce the same height at any frame rate
  const nextY = f.y + (f.vy - (f.bounced ? GRAVITY * dt / 2 : 0)) * dt;
  if (f.vy <= 0 && nextY <= ground) {
    const falling = !f.onGround;
    f.y = ground;
    f.vy = 0;
    f.onGround = true;
    f.bounced = false;
    // Dropping onto a trampoline bounces too; walking on does not. Holding
    // duck soaks it up, so there is a way to stop.
    if (falling && !f.holdsDuck && ground === TRAMPOLINE.h && onTrampoline(f.x, f.z)) jump(f);
  } else {
    f.y = nextY;
    f.onGround = false;
  }

  if (f.hitFlash > 0) f.hitFlash -= dt;

  const dxMoved = f.x - (f.lastX2 ?? f.x);
  const dzMoved = f.z - (f.lastZ2 ?? f.z);
  const moved = Math.hypot(dxMoved, dzMoved);
  f.lastX2 = f.x; f.lastZ2 = f.z;
  const poseKey = f.ducking ? "ducking" : !f.onGround ? "jumping" : (moved > 0.0015 ? "running" : "walking");
  if (poseKey === "running" || poseKey === "walking") f.phase += dt;

  // f._animFwd/_animRight are set from *intended* movement (raw WASD for the
  // player, the pre-resolution steering vector for AI) by whichever branch
  // just ran above -- not from this frame's realized position delta. Deltas
  // are noisy (collision resolution, and for AI, facing itself is
  // recalculated every frame toward a moving target) and occasionally flip
  // sign for a single frame, which was swapping in the wrong clip (even
  // briefly into WalkingBackwards) and reading as the character stepping
  // backward while otherwise moving forward.
  const clip = pickRiggedClip(f, f._animFwd, f._animRight);
  f._lastClipName = clip.name;
  f.model.play(clip.name, { loop: clip.loop, clampWhenFinished: !clip.loop });
  f.model.group.scale.set(RIGGED_MODEL_SCALE, RIGGED_MODEL_SCALE * (f.ducking ? 0.62 : 1), RIGGED_MODEL_SCALE);
  f.model.beforeMix();
  f.model.mixer.update(dt);

  if (f.onGround && poseKey === "running") {
    f.footstepTimer = (f.footstepTimer || 0) + dt;
    if (f.footstepTimer > 0.28) {
      f.footstepTimer = 0;
      fx.footstep(f.x, f.y, f.z);
    }
  } else {
    f.footstepTimer = 0;
  }

  f.model.group.position.set(f.x, f.y, f.z);
  // only the drawing: f.facing itself steers building and is sent to others
  const drawnFacing = f.isPlayer ? f.facing + (shoulderNow > 0 ? BODY_TURN_RIGHT : BODY_TURN_LEFT) * shoulderNow : f.facing;
  f.model.group.rotation.y = drawnFacing;
  f.model.aim(drawnFacing, aimPitchOf(f, dt));

  const flashMix = f.hitFlash > 0 ? Math.max(0, Math.sin(f.hitFlash * 40)) : 0;
  f.model.bodyMat.color.copy(f.model.bodyBase).lerp(WHITE, flashMix);
}

// Priority order for the rigged model's full-body animation clip: hit
// reaction / firing / airborne take over completely, otherwise pick a
// movement clip from the fighter's intended forward/right movement
// (f._animFwd/_animRight, unit-vector-scale -- see updateFighter/updateAI).
// NB: the rig still ships a TossGrenade clip -- grenades were pulled before
// launch and will come back, so the clip is left in the asset unused.
function pickRiggedClip(f, fwdAmount, rightAmount) {
  if (f.hitReactionTimer > 0) return { name: "HitReaction", loop: false };
  if (f.firingTimer > 0) return { name: "FiringRifle", loop: true };
  if (!f.onGround) return { name: "RifleJump", loop: true };
  const MOVE_EPS = 0.25;
  if (fwdAmount > MOVE_EPS) return { name: "RifleRun", loop: true };
  if (fwdAmount < -MOVE_EPS) return { name: "WalkingBackwards", loop: true };
  if (rightAmount > MOVE_EPS) return { name: "StrafeRight", loop: true };
  if (rightAmount < -MOVE_EPS) return { name: "StrafeLeft", loop: true };
  return { name: "RifleAimingIdle", loop: true };
}

// free fly-cam movement while spectating: forward/back/strafe follow the
// look direction (including pitch, so looking up and pressing forward
// climbs), jump/duck move straight up/down, no gravity or collision --
// spectators can drift anywhere to watch the rest of the fight.
function updateSpectator(dt) {
  const forward = keys.has("w"), back = keys.has("s"), left = keys.has("a"), right = keys.has("d");
  const up = keys.has(" "), down = keys.has("shift") || keys.has("c");

  const dirX = Math.sin(yaw) * Math.cos(pitch), dirY = Math.sin(pitch), dirZ = Math.cos(yaw) * Math.cos(pitch);
  const rightX = Math.sin(yaw - Math.PI / 2), rightZ = Math.cos(yaw - Math.PI / 2);

  let mx = 0, my = 0, mz = 0;
  if (forward) { mx += dirX; my += dirY; mz += dirZ; }
  if (back) { mx -= dirX; my -= dirY; mz -= dirZ; }
  if (right) { mx += rightX; mz += rightZ; }
  if (left) { mx -= rightX; mz -= rightZ; }
  if (up) my += 1;
  if (down) my -= 1;

  const len = Math.hypot(mx, my, mz);
  if (len > 0.001) {
    spectatorPos.x += (mx / len) * SPECTATOR_SPEED * dt;
    spectatorPos.y += (my / len) * SPECTATOR_SPEED * dt;
    spectatorPos.z += (mz / len) * SPECTATOR_SPEED * dt;
  }
  spectatorPos.y = Math.max(1.2, spectatorPos.y);
}

// ---------- health drop ----------
// Offline we run the rules in layout.mjs ourselves. In a real match the server
// runs the same ones, and tells us where the drop is and who took it.
let healthDrop = createHealthDrop(0);
let shownHealthSpot = null;
const healthSpot = () => (mp.active ? mp.healthSpot : healthDrop.spot);

function showHeal(f) {
  fx.burst(f.x, f.y + 0.4, f.z, 0x2bff7a);
  if (f !== player) return;
  playHealSfx();
  gameHud.toast(`+${HEALTH.amount}% HEALTH`);
}

function updateHealthDrop() {
  if (!mp.active) {
    const healed = stepHealthDrop(healthDrop, fighters, performance.now());
    if (healed) showHeal(healed);
  }
  const spot = healthSpot();
  if (spot && !shownHealthSpot) gameHud.toast(spot.y > 1 ? "HEALTH ON A PLATFORM" : "HEALTH DROPPED IN THE ARENA");
  shownHealthSpot = spot;
}

// ---------- main update ----------
// Has this bullet reached an enemy? If so it lands: the hit is shown, and
// claimed or applied. Returns whether the bullet is spent.
function hitFighter(b) {
  for (const target of fighters) {
    if (!target.alive || target.team === b.owner.team) continue;
    const dx = b.x - target.x, dz = b.z - target.z, dy = b.y - (target.y + SPRITE_H * 0.5);
    if (Math.hypot(dx, dz) < 0.55 && Math.abs(dy) < SPRITE_H * 0.55) {
      // Feedback (spark, sound, bullet consumed) is immediate either way --
      // waiting a round trip to show a hit would feel broken.
      fx.impact(b.x, b.y, b.z, 0xff5f6d, 7);
      if (b.owner === player) gameHud.hitMarker();
      scene.remove(b.mesh);
      b.life = -1;
      playHitSfx();

      if (mp.active) {
        // Health is the server's to decide, so only bullets we are actually
        // responsible for get to file a claim -- otherwise every client in
        // the match would report the same hit and multiply the damage.
        if (!b.owner.isRemote) MP.claimHit(target, b.dmg);
        target.hitFlash = 0.35;
        return true;
      }

      target.hp = Math.max(0, target.hp - b.dmg);
      target.hitFlash = 0.35;
      target.hitReactionTimer = HIT_REACTION_DURATION;
      if (target.hp <= 0) { target.alive = false; registerKill(b.owner, target); }
      return true;
    }
  }
  return false;
}

function update(dt) {
  // Pull remote characters toward the latest snapshot before anything reads
  // their positions this frame (AI targeting, bullet collision, the camera).
  MP.applyRemoteTransforms(fighters, dt);
  for (const f of fighters) updateFighter(f, dt);
  MP.reportOwned(fighters);
  updateHealthDrop();
  if (buildCooldown > 0) buildCooldown = Math.max(0, buildCooldown - dt);

  // The bar drains against the server's deadline, so it can only ever promise
  // less time than the server will honour, never more.
  if (!revivePrompt.classList.contains("hidden")) {
    const remaining = MP.reviveMsRemaining();
    reviveTimerFill.style.transform = `scaleX(${Math.max(0, remaining / reviveWindowTotalMs)})`;
    if (remaining <= 0) hideRevivePrompt();
  }

  if (!spectatorMode && player && !player.alive) {
    spectatorMode = true;
    spectatorPos.x = player.x; spectatorPos.y = player.y + PLAYER_EYE_H + 2.5; spectatorPos.z = player.z;
    crosshair.style.display = "none";
    buildHint.classList.add("hidden");
    spectatorNote.classList.remove("hidden");
  }
  if (spectatorMode) updateSpectator(dt);

  // move bullets in short substeps and check solids after each one — at
  // BULLET_SPEED a single full-frame step can be wider than a thin wall
  // (0.35 units), which let bullets tunnel straight through without ever
  // landing on a point inside the wall's footprint. Buildings are checked
  // here too; before, only player-built walls and crates stopped bullets.
  const BULLET_SUBSTEP = 0.12;
  for (const b of bullets) {
    if (b.dead) continue;
    if (!b.offset) leaveGun(b);
    const totalDist = BULLET_SPEED * dt;
    const steps = Math.max(1, Math.ceil(totalDist / BULLET_SUBSTEP));
    const stepDist = totalDist / steps;

    for (let i = 0; i < steps; i++) {
      b.x += b.dirX * stepDist;
      b.y += b.dirY * stepDist;
      b.z += b.dirZ * stepDist;

      let hitColor = null;
      for (const s of structures) {
        if (s.type !== "wall") continue;
        if (footprintXZ(s, b.x, b.z) && b.y < s.h) {
          s.hp -= b.dmg;
          if (s.hp <= 0) destroyStructure(s);
          hitColor = 0xe8a55c;
          break;
        }
      }
      if (!hitColor) {
        for (const c of crates) {
          if (footprintXZ(c, b.x, b.z) && b.y < c.h) { hitColor = 0xc7cdd4; break; }
        }
      }
      if (!hitColor) {
        for (const t of trees) {
          if (footprintXZ(t, b.x, b.z) && b.y < t.h) { hitColor = 0x4a3420; break; }
        }
      }
      if (!hitColor) {
        for (const bd of buildings) {
          if (footprintXZ(bd, b.x, b.z) && b.y < bd.h) { hitColor = 0xd9a35c; break; }
        }
      }
      if (!hitColor && insidePlatform(b.x, b.y, b.z)) hitColor = 0xc7cdd4;
      if (hitColor) {
        fx.impact(b.x, b.y, b.z, hitColor, 5);
        b.dead = true;
        break;
      }
      // Every step, like the walls: on a slow device one frame's travel is
      // wider than a player.
      if (hitFighter(b)) { b.dead = true; break; }
    }

    b.life -= dt;
    if (!b.dead) {
      b.flown += totalDist;
      const k = Math.max(0, 1 - b.flown / TRACER_JOIN);
      if (k === 0) b.mesh.quaternion.setFromUnitVectors(_z, _dir.set(b.dirX, b.dirY, b.dirZ).normalize());
      b.mesh.position.set(b.x + b.offset.x * k, b.y + b.offset.y * k, b.z + b.offset.z * k);
    }
  }

  bullets = bullets.filter((b) => {
    if (b.dead || b.life <= 0 || b.y < -0.2 || b.y > 40 || Math.abs(b.x) > ARENA_HALF + 4 || Math.abs(b.z) > ARENA_HALF + 4) {
      scene.remove(b.mesh);
      return false;
    }
    return true;
  });

  checkMatchEnd();

  structCountEl.textContent = `${structures.length}/${MAX_STRUCTURES}`;
  hpFillYou.style.width = Math.max(0, player.hp) + "%";
  updateExtraLifeButton();

  const enemyTeam = player.team === TEAM_BLUE ? TEAM_RED : TEAM_BLUE;
  let enemyHpSum = 0, blueAlive = 0, redAlive = 0;
  for (const f of fighters) {
    if (f.team === enemyTeam) enemyHpSum += Math.max(0, f.hp);
    if (f.alive) { if (f.team === TEAM_BLUE) blueAlive++; else redAlive++; }
  }
  hpFillRival.style.width = (enemyHpSum / (TEAM_SIZE * MAX_HP)) * 100 + "%";
  blueAliveCountEl.textContent = blueAlive;
  redAliveCountEl.textContent = redAlive;

  for (const f of fighters) {
    if (f.firingTimer > 0) f.radarTimer = 1.6;
    else if (f.radarTimer > 0) f.radarTimer -= dt;
  }
  gameHud.update({ health: healthSpot(), fighters, player, yaw, spectating: spectatorMode ? spectatorPos : null });
}

// ---------- camera ----------
// Over the shoulder: the camera looks in the exact (yaw, pitch) direction, from
// beside the player rather than behind, so the character stays in view without
// ever covering the crosshair. aimFromMuzzle() makes shots land on it.
const CAM_BACK = 2.15, CAM_SIDE = 0.86, CAM_UP = 0.1;
// How far the drawn body angles in toward the crosshair. More on the right,
// where a straight back would hide the rifle.
const BODY_TURN_LEFT = 0.16, BODY_TURN_RIGHT = 0.4;
let shoulder = -1;      // 1: character on the right of the screen, -1: left (V swaps)
let shoulderNow = -1, camBackNow = CAM_BACK, camSideNow = CAM_SIDE;

// The camera has some thickness: a bare point can slide flush along a wall and
// show the inside of it.
const CAM_RADIUS = 0.25;
const CAM_PROBES = [[0, 0], [CAM_RADIUS, 0], [-CAM_RADIUS, 0], [0, CAM_RADIUS], [0, -CAM_RADIUS]];
function cameraBlocked(x, y, z) {
  return CAM_PROBES.some(([ox, oz]) => y < surfaceHeightAt(x + ox, z + oz) + CAM_RADIUS
    || trees.some((t) => y < t.h && footprintXZ(t, x + ox, z + oz))
    || (Math.abs(y - PLATFORM.h + PLATFORM.thick / 2) < PLATFORM.thick / 2 + CAM_RADIUS && PLATFORMS.some((p) => footprintXZ(p, x + ox, z + oz))));
}

// Furthest clear distance along a line, up to `want`.
function clearDistance(x, y, z, dx, dy, dz, want) {
  const blockedAt = (d) => cameraBlocked(x + dx * d, y + dy * d, z + dz * d);
  let clear = 0;
  while (clear < want) {
    const next = Math.min(want, clear + 0.15);
    if (blockedAt(next)) {
      // close in on the exact spot, or the camera moves in visible steps
      let hit = next;
      for (let i = 0; i < 5; i++) {
        const mid = (clear + hit) / 2;
        if (blockedAt(mid)) hit = mid; else clear = mid;
      }
      return clear;
    }
    clear = next;
  }
  return want;
}

// Where the camera goes for this player: out to the side, then straight back.
// With no room at the side (a wall there, or a narrow window) it rises instead,
// and looks over the character's head.
const CAM_LIFT = 0.75;
function cameraSpot(f) {
  const lx = Math.sin(yaw) * Math.cos(pitch), ly = Math.sin(pitch), lz = Math.cos(yaw) * Math.cos(pitch);
  const baseY = f.y + PLAYER_EYE_H + CAM_UP;
  // the player's left when the character sits on the right of the screen
  const sign = Math.sign(shoulderNow) || 1;
  const sx = Math.cos(yaw) * sign, sz = -Math.sin(yaw) * sign;
  const want = CAM_SIDE * Math.abs(shoulderNow) * Math.min(1, camera.aspect / 1.3);
  const side = Math.min(camSideNow, clearDistance(f.x, baseY, f.z, sx, 0, sz, want));
  const px = f.x + sx * side, pz = f.z + sz * side;
  const eyeY = baseY + CAM_LIFT * (1 - side / CAM_SIDE);
  const back = Math.min(camBackNow, clearDistance(px, eyeY, pz, -lx, -ly, -lz, CAM_BACK));
  return { x: px - lx * back, y: eyeY - ly * back, z: pz - lz * back, back, side };
}

function updateCamera(dt) {
  if (spectatorMode) {
    crosshair.classList.remove("blocked");
    // free-floating: look exactly where the mouse points, no eye offset or
    // ground clamping -- a spectator can float anywhere to watch the fight
    const dirX = Math.sin(yaw) * Math.cos(pitch), dirY = Math.sin(pitch), dirZ = Math.cos(yaw) * Math.cos(pitch);
    camera.position.set(spectatorPos.x, spectatorPos.y, spectatorPos.z);
    camera.lookAt(spectatorPos.x + dirX * 10, spectatorPos.y + dirY * 10, spectatorPos.z + dirZ * 10);
    return;
  }

  shoulderNow += (shoulder - shoulderNow) * Math.min(1, dt * 12);
  // in at once when something is in the way, back out gently
  camSideNow = Math.min(CAM_SIDE, camSideNow + dt * 5);
  camBackNow = Math.min(CAM_BACK, camBackNow + dt * 5);
  const cam = cameraSpot(player);
  camBackNow = cam.back;
  camSideNow = cam.side;
  camera.position.set(cam.x, cam.y, cam.z);
  camera.lookAt(
    cam.x + Math.sin(yaw) * Math.cos(pitch) * 10,
    cam.y + Math.sin(pitch) * 10,
    cam.z + Math.cos(yaw) * Math.cos(pitch) * 10,
  );
  const eyeX = player.x, eyeY = player.y + PLAYER_EYE_H, eyeZ = player.z;
  crosshair.classList.toggle("blocked", player.alive && gunBlocked(player));
  // Squeezed against a wall the camera ends up inside the character's head.
  if (player.alive) player.model.group.visible = Math.hypot(cam.x - eyeX, cam.y - eyeY, cam.z - eyeZ) > 0.75;

  if (DEBUG_READOUT) {
    const actualDist = Math.hypot(camera.position.x - eyeX, camera.position.y - eyeY, camera.position.z - eyeZ);
    // Hips is the rig's root bone: whatever the animation clips do to it
    // happens *on top of* player.x/y/z. Leftover horizontal root motion here
    // is the character sliding away from the camera independently of its
    // logical position -- so watch that the first two numbers stay rock
    // constant while walking, and only the third (the vertical bob) moves.
    if (player._hipsBone === undefined) {
      // GLTFLoader strips the colon out of Mixamo's "mixamorig:Hips"
      let found = null;
      player.model.group.traverse((o) => {
        if (!found && o.isBone && /hips/i.test(o.name)) found = o;
      });
      player._hipsBone = found;
    }
    const hips = player._hipsBone;
    debugReadout.textContent =
      `pos ${player.x.toFixed(3)}, ${player.y.toFixed(3)}, ${player.z.toFixed(3)}\n` +
      `camDist(target)=${CAM_BACK.toFixed(3)}  camDist(actual)=${actualDist.toFixed(3)}\n` +
      `clip=${player._lastClipName || "?"}  onGround=${player.onGround}\n` +
      `hipsLocal=${hips ? `${hips.position.x.toFixed(3)}, ${hips.position.y.toFixed(3)}, ${hips.position.z.toFixed(3)}` : "n/a"} (first two must not move)\n` +
      `keys held: [${[...keys].join(", ")}]  mouseDown=${mouseDown}`;
  }
}

// ---------- loop ----------
const clock = new THREE.Clock();

// requestAnimationFrame stops firing whenever the browser decides the page is
// not worth drawing: a hidden tab, a throttled background tab, an occluded or
// non-compositing window. Offline that is exactly right -- a paused
// single-player game is fine. In a live multiplayer match it is not: we would
// stop reporting our position and stand frozen on everyone else's screen while
// still being shootable.
//
// Note this is deliberately NOT keyed on document.hidden. A page can report
// visibilityState "visible" and still never receive a frame (verified: an
// unfocused/non-compositing window does exactly that), so the only reliable
// signal is that frames have actually stopped arriving. Hence a watchdog: if
// no frame has run recently and a match is live, simulate on a timer and skip
// the render. The timestamp guard also stops the two paths double-stepping if
// rAF resumes.
const STALL_TICK_MS = 50; // 20Hz -- enough to stay in sync, cheap when unseen
let lastStepAt = performance.now();
let sceneTime = 0;
const reflectionSkips = [grass.mesh, ground, fx.debris, fx.puffs.mesh, fx.sparks.mesh, fx.pollen];

function step(render) {
  lastStepAt = performance.now();
  const rawDt = clock.getDelta();
  const dt = Math.min(rawDt, 0.05);
  sceneTime += dt;
  updateAtmosphere(dt);
  if (state === "playing") {
    update(dt);
  }
  if (player) updateCamera(dt);
  if (!render) return;
  camera.updateMatrixWorld();
  updateSun();
  grass.update(sceneTime, camera);
  pines.update(sceneTime);
  forest.update(sceneTime);
  fires.update(sceneTime, dt, fx);
  lake.update(sceneTime);
  trampolines.update(dt, fighters);
  healthMarker.update(sceneTime, state === "playing" ? healthSpot() : null);
  fx.update(dt, sceneTime, camera);
  road.renderReflection(renderer, scene, camera, reflectionSkips);
  if (GFX.QUALITY[qualityLevel].post) post.render(scene, camera, rawDt);
  else {
    renderer.setRenderTarget(null);
    renderer.render(scene, camera);
  }
  if (state === "playing") watchFrameRate(rawDt);
}

function loop() {
  step(true);
  requestAnimationFrame(loop);
}

setInterval(() => {
  if (!mp.active) return; // never burn CPU ticking an unseen offline match
  if (performance.now() - lastStepAt < STALL_TICK_MS * 1.5) return; // rAF is healthy
  step(false);
}, STALL_TICK_MS);

document.addEventListener("visibilitychange", () => {
  if (document.hidden) return;
  // getDelta() has been accumulating the whole time frames were stalled; drop
  // that gap so the first frame back is not one huge dt teleport.
  clock.getDelta();
});

// Appends to the result line of the overlay that is already on screen --
// used when an async result (e.g. the server confirming a match was saved)
// lands after the overlay was shown. Uses textContent, never innerHTML: the
// text includes a handle that came from an external API.
function appendOverlaySubtitle(text) {
  const line = overlay.querySelector(".result");
  if (line) line.textContent += text;
}

function showOverlay(title, subtitle, buttonText, showDashboardBtn) {
  overlay.innerHTML = `
    <h1>${title}</h1>
    <p class="result">${subtitle}</p>
    <button id="startBtn">${buttonText}</button>
    ${showDashboardBtn ? `<button id="dashboardBtn" class="secondary-btn">BACK TO DASHBOARD</button>` : ""}
    <p class="footnote">V3 preview &mdash; 3D build, not linked from the live site yet.</p>
  `;
  overlay.classList.remove("hidden");
  hud.classList.add("hidden");
  squadStatus.classList.add("hidden");
  buildHint.classList.add("hidden");
  spectatorNote.classList.add("hidden");
  revivePrompt.classList.add("hidden");
  extraLifeBtn.classList.add("hidden");
  debugReadout.classList.add("hidden");
  gameHud.hide();
  lockHint && lockHint.classList.add("hidden");
  crosshair.style.display = "none";
  document.getElementById("startBtn").addEventListener("click", startGame);
  const dashBtn = document.getElementById("dashboardBtn");
  if (dashBtn) dashBtn.addEventListener("click", () => { location.href = "/arena3d/dashboard.html"; });
}

// ---------- sound effects (synthesized) ----------
let audioCtx = null;
let sfxGain = null;

function initAudio() {
  if (audioCtx) {
    if (audioCtx.state === "suspended") audioCtx.resume();
    return;
  }
  const AudioCtx = window.AudioContext || window.webkitAudioContext;
  if (!AudioCtx) return;
  audioCtx = new AudioCtx();
  sfxGain = audioCtx.createGain();
  sfxGain.gain.value = 1;
  sfxGain.connect(audioCtx.destination);
}

function playSweep(startFreq, endFreq, duration, type, level) {
  if (!audioCtx) return;
  const t0 = audioCtx.currentTime;
  const osc = audioCtx.createOscillator();
  const gain = audioCtx.createGain();
  osc.type = type;
  osc.frequency.setValueAtTime(startFreq, t0);
  osc.frequency.exponentialRampToValueAtTime(Math.max(endFreq, 1), t0 + duration);
  gain.gain.setValueAtTime(0, t0);
  gain.gain.linearRampToValueAtTime(level, t0 + 0.01);
  gain.gain.exponentialRampToValueAtTime(0.0001, t0 + duration);
  osc.connect(gain);
  gain.connect(sfxGain);
  osc.start(t0);
  osc.stop(t0 + duration + 0.03);
}

function playShootSfx(isAI) { playSweep(isAI ? 700 : 950, isAI ? 180 : 220, 0.09, "square", 0.11); }
function playJumpSfx() { playSweep(220, 660, 0.14, "triangle", 0.14); }
function playBounceSfx() { playSweep(130, 1050, 0.38, "sine", 0.22); }
function playHealSfx() { playSweep(520, 1320, 0.28, "triangle", 0.18); }
function playHitSfx() { playSweep(180, 60, 0.12, "sawtooth", 0.15); }
function playBuildSfx() { playSweep(300, 500, 0.08, "square", 0.14); }

// ---------- server-driven match events ----------
// These are the only things allowed to change health, kill a fighter, or end
// the match while mp.active -- see the authority split in mp.js.

function applyNetDamage(msg) {
  const f = MP.fighterFor(msg.id);
  if (!f) return;
  f.hp = msg.hp;
  f.hitFlash = 0.35;
  if (!f.isRemote) f.hitReactionTimer = HIT_REACTION_DURATION;
}

function applyNetHeal(msg) {
  const f = MP.fighterFor(msg.id);
  if (!f) return;
  f.hp = msg.hp;
  showHeal(f);
}

function applyNetDeath(msg) {
  const f = MP.fighterFor(msg.id);
  if (!f || !f.alive) return;
  f.alive = false;
  f.hp = 0;
  // Local match stats still drive the end-of-match overlay text; the
  // authoritative tally comes back in the `over` message.
  // The server credits a bot's kill to whoever hosts that bot, so naming a
  // killer here could name the wrong person. Only our own kills are certain.
  const mine = !!msg.by && !!mp.myEntityId && msg.by === clientIdOf(mp.myEntityId) && f.team !== player.team;
  gameHud.kill(mine ? player : null, f, player);
  if (f === player) matchStats.deaths++;
  else if (msg.by && mp.myEntityId && msg.by === clientIdOf(mp.myEntityId)) matchStats.kills++;
}

// Entity ids for humans are "p:<clientId>", which is how a `by` client id in a
// death event maps back to whether it was us who got the kill.
function clientIdOf(entityId) {
  return entityId.startsWith("p:") ? entityId.slice(2) : null;
}

// ---------- extra lives ----------
//
// The server holds the result open for a few seconds when a team is wiped and
// someone on it can still buy back in. That pause is the only moment this
// prompt makes sense, so it is driven entirely by the server's message rather
// than by our own death: dying with no lives left, or as the first casualty of
// a 5v5, must not put a buy button on screen.

// The window's full length, as the server reported it -- only used to scale
// the draining bar, so it must come from the message, not a constant here.
let reviveWindowTotalMs = 7000;

// Three states, updated every frame alongside the health bar it sits under:
// gone (no life to spend, or already spent this match), locked (holding one but
// not hurt enough yet), ready (press it). Showing it locked rather than hiding
// it is deliberate -- the player learns the button exists, and where, before
// the moment they are too busy to go looking for it.
function updateExtraLifeButton() {
  if (!MP.hasExtraLife() || !player || !player.alive) {
    extraLifeBtn.classList.add("hidden");
    return;
  }
  const ready = MP.canRefill(player.hp);
  extraLifeBtn.classList.remove("hidden");
  extraLifeBtn.classList.toggle("ready", ready);
  extraLifeBtn.classList.toggle("locked", !ready);
  extraLifeCount.textContent = `x${mp.extraLives}`;
  extraLifeBtn.title = ready
    ? "Refill to full health (R)"
    : `Available at ${mp.lowHealth} health or below`;
}

function useExtraLife() {
  if (!player) return;
  // Both routes spend the same credit under the same one-per-match rule, so
  // either being legal is enough.
  if (!MP.canRefill(player.hp) && !MP.canRevive()) return;
  extraLifeBtn.classList.add("hidden");
  hideRevivePrompt();
  MP.requestExtraLife();
}

extraLifeBtn.addEventListener("click", (e) => {
  e.preventDefault();
  useExtraLife();
});

function showRevivePrompt() {
  if (!MP.canRevive() || !player || player.alive) return;
  reviveCount.textContent = `(${mp.extraLives} left)`;
  reviveBtn.disabled = false;
  revivePrompt.classList.remove("hidden");
  // Spending a life needs a click, and a click needs a cursor.
  document.exitPointerLock && document.exitPointerLock();
}

function hideRevivePrompt() {
  revivePrompt.classList.add("hidden");
}

function requestRevive() {
  if (revivePrompt.classList.contains("hidden") || reviveBtn.disabled) return;
  reviveBtn.disabled = true;
  MP.requestExtraLife();
}

reviveBtn.addEventListener("click", requestRevive);

function applyNetReviveWindow(msg) {
  reviveWindowTotalMs = msg.ms || reviveWindowTotalMs;
  showRevivePrompt();
}

// Anyone can be revived, not just us -- a squadmate coming back has to reappear
// on our screen too, or we would keep shooting at a body the server considers
// alive.
// Covers both routes. `wasDead` is the server's word for which one it was --
// a refill only needs the health bar to jump, while a revive has a whole death
// transition to undo.
function applyNetRevived(msg) {
  const f = MP.fighterFor(msg.id);
  if (!f) return;
  f.alive = true;
  f.hp = msg.hp;
  f.hitFlash = 0;
  hideRevivePrompt();
  reviveBtn.disabled = false;
  if (f !== player) return;

  if (msg.wasDead) {
    // Back on our feet: undo everything the death transition did.
    spectatorMode = false;
    spectatorNote.classList.add("hidden");
    buildHint.classList.remove("hidden");
    crosshair.style.display = "block";
    updateLockHint();
  }
}

function applyNetShot(msg) {
  playShootSfx(true);

  // Spawn the actual round, not just the flash. Showing only a muzzle flash
  // meant a player saw their own tracers and nothing else -- incoming fire was
  // invisible, so there was no way to tell where you were being shot from.
  const shooter = MP.fighterFor(msg.from);
  if (!shooter || !Number.isFinite(msg.dx)) return;
  shooter.radarTimer = 1.6;

  const mesh = makeTracer(msg.x, msg.y, msg.z, msg.dx, msg.dy, msg.dz);
  bullets.push({
    x: msg.x, y: msg.y, z: msg.z,
    dirX: msg.dx, dirY: msg.dy, dirZ: msg.dz,
    // Visual only. Damage for this shot is the shooter's own hit claim, ruled
    // by the server -- and because `owner` is a remote fighter, the collision
    // loop will not file a second claim for it here. Both halves matter: drop
    // either and every shot would be counted twice.
    dmg: 0,
    owner: shooter,
    mesh,
    life: 2.2,
  });
}

// The server restarted (or otherwise forgot this room) while we were playing.
// Say so plainly and give the player a way out -- the alternative is standing
// in a frozen arena with no idea why nothing responds.
function applyNetMatchLost(reason) {
  if (state !== "playing") return;
  state = "over";
  hideRevivePrompt();
  document.exitPointerLock && document.exitPointerLock();
  showOverlay(
    "MATCH ENDED",
    "The game server restarted, so this match could not continue. It was not scored — "
      + "your saved stats are unaffected. Jump back into the lobby to start another.",
    "BACK TO LOBBY",
    true
  );
  console.warn("multiplayer: match lost —", reason);
}

function applyNetOver(msg) {
  if (state !== "playing") return;
  state = "over";
  hideRevivePrompt();
  document.exitPointerLock && document.exitPointerLock();
  const mine = msg.results.find((r) => r.id === clientIdOf(mp.myEntityId || ""));
  const won = mine ? mine.won : msg.winningTeam === (player.team === TEAM_BLUE ? 0 : 1);
  const scoreboard = msg.results
    .slice()
    .sort((a, b) => b.kills - a.kills)
    .map((r) => `${r.name}: ${r.kills}k / ${r.deaths}d`)
    .join("  ·  ");
  showOverlay(
    won ? "YOU WIN" : "YOU DIED",
    (won ? "Your squad cleared the arena." : "Your squad was wiped out.") + ` — ${scoreboard}`,
    "BACK TO LOBBY",
    true
  );
}

async function startGame() {
  if (!assetsReady) return;

  // Opened with ?room= -- join the live match before building the scene, so
  // resetMatch() can construct exactly the roster the server says is playing.
  // If the join fails for any reason we fall through to the normal offline
  // match rather than leaving the player staring at a dead button.
  if (MP.isMultiplayerRequested() && !mp.active) {
    startBtn.disabled = true;
    startBtn.textContent = "CONNECTING…";
    const joined = await MP.joinMatch({
      onDamage: applyNetDamage,
      onDeath: applyNetDeath,
      onHeal: applyNetHeal,
      onOver: applyNetOver,
      onReviveWindow: applyNetReviveWindow,
      onRevived: applyNetRevived,
      onShot: applyNetShot,
      onMatchLost: applyNetMatchLost,
      onError: (message) => {
        // requestExtraLife() marks the life spent optimistically so a
        // double-click cannot ask twice. A refusal has to hand that back, or
        // the button vanishes for the rest of the match over an attempt that
        // never cost anything.
        if (mp.revivedThisMatch && /extra li|health|match/i.test(message)) {
          mp.revivedThisMatch = false;
          reviveBtn.disabled = false;
        }
        console.warn("multiplayer:", message);
      },
    });
    if (joined) await MP.waitForRoster();
    startBtn.disabled = false;
    startBtn.textContent = LAUNCHED_FROM_DASHBOARD ? "ENTER ARENA" : "DROP IN";
    if (!joined) {
      console.warn("multiplayer: could not join room, falling back to an offline match");
    }
  }

  // Online, the server says who everyone is, ourselves included.
  if (!mp.active) offlineCharacter = playableCharacter(loadCharacter(), (await getAccount()).player);
  await loadCharacters(mp.active ? mp.roster.map((ent) => ent.character) : [offlineCharacter]);
  resetMatch();
  state = "playing";
  overlay.classList.add("hidden");
  hud.classList.remove("hidden");
  squadStatus.classList.remove("hidden");
  buildHint.classList.remove("hidden");
  spectatorNote.classList.add("hidden");
  debugReadout.classList.toggle("hidden", !DEBUG_READOUT);
  gameHud.show();
  crosshair.style.display = "block";
  initAudio();
  // May well be refused (no live user gesture after the awaits above); the
  // canvas click handler is what actually gets us locked.
  canvas.requestPointerLock && canvas.requestPointerLock();
  updateLockHint();
}

startBtn.addEventListener("click", startGame);

// ?debug only: lets the console pose the camera, step frames and time them
if (DEBUG_READOUT) {
  window.__arena = {
    renderer, scene, camera, post, grass, road, lake, pines, forest, fires, fx, sun, applyQuality, step, destroyStructure, placeStructure,
    get player() { return player; }, get fighters() { return fighters; }, get structures() { return structures; },
    get quality() { return { choice: qualityChoice, level: qualityLevel, resolutionScale }; },
    look(y, p) { yaw = y; pitch = p; },
    get bullets() { return bullets; }, shoot, aimFromMuzzle, cameraSpot, gunBlocked,
    surfaceHeightAt, get health() { return healthSpot(); }, get healthDrop() { return healthDrop; },
  };
}

requestAnimationFrame(loop);
