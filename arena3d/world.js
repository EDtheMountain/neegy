// Scenery for the arena: instanced grass, conifers and cars, craggy mountains,
// the wet road, and fire. Purely visual -- every collision box still lives in
// arena3d.js, and the shapes here are built to stay inside those boxes.
import * as THREE from "three";
import { mergeGeometries } from "three/addons/utils/BufferGeometryUtils.js";
import { Reflector } from "three/addons/objects/Reflector.js";
import { SUN_DIR, fbm, mulberry } from "/arena3d/gfx.js?v=46";

const sunGlsl = `vec3(${SUN_DIR.x.toFixed(4)}, ${SUN_DIR.y.toFixed(4)}, ${SUN_DIR.z.toFixed(4)})`;

// Light passing through a leaf toward the viewer. It scales the direct light
// already computed for the pixel, so foliage in shadow correctly stays dark.
const TRANSLUCENCY = `
  #include <lights_fragment_end>
  float leafBack = pow( max( dot( normalize( vLeafRay ), ${sunGlsl} ), 0.0 ), 3.0 );
  reflectedLight.directDiffuse *= 1.0 + leafBack * vec3( 3.0, 3.2, 1.0 ) * vLeafThin;`;

function paint(geo, color, colorTop) {
  const pos = geo.attributes.position, a = new THREE.Color(color), b = new THREE.Color(colorTop ?? color), c = new THREE.Color();
  geo.computeBoundingBox();
  const { min, max } = geo.boundingBox;
  const arr = new Float32Array(pos.count * 3);
  for (let i = 0; i < pos.count; i++) {
    c.lerpColors(a, b, (pos.getY(i) - min.y) / Math.max(max.y - min.y, 1e-4)).toArray(arr, i * 3);
  }
  geo.setAttribute("color", new THREE.BufferAttribute(arr, 3));
  return geo;
}
// mergeGeometries needs every input to agree on indexing and attributes
function merge(list) {
  return mergeGeometries(list.map((g) => {
    const out = g.index ? g.toNonIndexed() : g;
    out.deleteAttribute("uv");
    return out;
  }));
}
function box(w, h, d, x, y, z) {
  return new THREE.BoxGeometry(w, h, d).translate(x, y, z);
}

// ---------- grass ----------
// A fixed budget of tufts that wraps around the camera, so the field looks
// endless while the cost stays constant. It is kept ankle-high on purpose:
// it must never hide a player.
export function createGrass(scene, noiseTex, maxCount, noGrowRects) {
  const HALF = 26, BLADES = 6, rand = mulberry(7);
  const pos = [], tip = [];
  for (let b = 0; b < BLADES; b++) {
    const a = (b / BLADES) * Math.PI * 2 + rand(), r = 0.05 + rand() * 0.16;
    const x = Math.cos(a) * r, z = Math.sin(a) * r, face = rand() * Math.PI, w = 0.022;
    const dx = Math.cos(face) * w, dz = Math.sin(face) * w, h = 0.65 + rand() * 0.35;
    const lx = Math.cos(a) * 0.12, lz = Math.sin(a) * 0.12;
    const A = [x - dx, 0, z - dz], B = [x + dx, 0, z + dz];
    const C = [x - dx * 0.7 + lx * 0.35, h * 0.55, z - dz * 0.7 + lz * 0.35], D = [x + dx * 0.7 + lx * 0.35, h * 0.55, z + dz * 0.7 + lz * 0.35];
    const T = [x + lx, h, z + lz];
    pos.push(...A, ...B, ...C, ...B, ...D, ...C, ...C, ...D, ...T);
    tip.push(0, 0, 0.55, 0, 0.55, 0.55, 0.55, 0.55, 1);
  }
  const geo = new THREE.InstancedBufferGeometry();
  geo.setAttribute("position", new THREE.Float32BufferAttribute(pos, 3));
  geo.setAttribute("normal", new THREE.Float32BufferAttribute(pos.map((_, i) => (i % 3 === 1 ? 1 : 0)), 3));
  geo.setAttribute("aTip", new THREE.Float32BufferAttribute(tip, 1));
  const inst = new Float32Array(maxCount * 4);
  for (let i = 0; i < maxCount; i++) inst.set([rand() * HALF * 2, rand() * HALF * 2, rand() * Math.PI * 2, 0.6 + rand() * 0.8], i * 4);
  geo.setAttribute("aInst", new THREE.InstancedBufferAttribute(inst, 4));

  const uniforms = {
    uTime: { value: 0 }, uCam: { value: new THREE.Vector3() }, uNoise: { value: noiseTex },
    uRects: { value: noGrowRects.map((r) => new THREE.Vector4(r.x1, r.x2, r.z1, r.z2)) },
  };
  const mat = new THREE.MeshLambertMaterial({ side: THREE.DoubleSide });
  mat.onBeforeCompile = (s) => {
    Object.assign(s.uniforms, uniforms);
    s.vertexShader = s.vertexShader
      .replace("#include <common>", `#include <common>
        attribute float aTip; attribute vec4 aInst;
        uniform float uTime; uniform vec3 uCam; uniform sampler2D uNoise; uniform vec4 uRects[${noGrowRects.length}];
        varying float vTip; varying float vTone; varying vec3 vLeafRay; varying float vLeafThin;`)
      .replace("#include <begin_vertex>", `
        vec2 rel = mod( aInst.xy - uCam.xz, ${(HALF * 2).toFixed(1)} ) - ${HALF.toFixed(1)};
        vec2 gp = uCam.xz + rel;
        vec4 gn = texture2D( uNoise, gp * 0.021 );
        float grow = smoothstep( ${HALF.toFixed(1)}, ${(HALF * 0.72).toFixed(1)}, length( rel ) );
        grow *= smoothstep( 0.05, 0.3, gn.r ) * smoothstep( 2.9, 3.4, abs( gp.x ) );
        grow *= smoothstep( 1.02, 1.07, ${lakeGlsl("gp")} );
        for ( int i = 0; i < ${noGrowRects.length}; i ++ ) {
          vec4 r = uRects[ i ];
          if ( gp.x > r.x && gp.x < r.y && gp.y > r.z && gp.y < r.w ) grow = 0.0;
        }
        float gs = sin( aInst.z ), gc = cos( aInst.z );
        vec3 transformed = position;
        transformed.xz = mat2( gc, gs, - gs, gc ) * transformed.xz * 1.25;
        float gh = aInst.w * ( 0.16 + gn.g * 0.2 );
        transformed.y *= gh;
        float gust = sin( uTime * 1.6 + gp.x * 0.35 + gp.y * 0.22 ) + 0.5 * sin( uTime * 3.7 + gp.x * 1.3 );
        transformed.xz += vec2( 0.05, 0.03 ) * gust * aTip * aTip;
        transformed *= grow;
        transformed.xz += gp;
        vTip = aTip; vTone = gn.b; vLeafRay = transformed - uCam; vLeafThin = aTip;`);
    s.fragmentShader = s.fragmentShader
      .replace("#include <common>", `#include <common>
        varying float vTip; varying float vTone; varying vec3 vLeafRay; varying float vLeafThin;`)
      .replace("#include <color_fragment>", `
        diffuseColor.rgb = mix( vec3( 0.035, 0.055, 0.012 ), mix( vec3( 0.09, 0.17, 0.03 ), vec3( 0.21, 0.23, 0.05 ), vTone ), vTip );`)
      // blades are lit as if they were the ground, or half of them go black
      .replace("#include <normal_fragment_begin>", "vec3 normal = normalize( vNormal ); vec3 nonPerturbedNormal = normal; float faceDirection = 1.0;")
      .replace("#include <lights_fragment_end>", TRANSLUCENCY);
  };
  const mesh = new THREE.Mesh(geo, mat);
  mesh.frustumCulled = false;
  mesh.receiveShadow = true;
  scene.add(mesh);
  return {
    mesh,
    setCount(n) { geo.instanceCount = Math.min(n, maxCount); },
    update(time, camera) { uniforms.uTime.value = time; uniforms.uCam.value.copy(camera.position); },
  };
}

// ---------- conifers ----------
function pineGeometry(rand, layers, perLayer) {
  const pos = [], nor = [], col = [];
  const dark = new THREE.Color(0x1b2c12), light = new THREE.Color(0x5f7a2e), c = new THREE.Color();
  const push = (p, n, t) => { pos.push(...p); nor.push(...n); c.lerpColors(dark, light, t).toArray(col, col.length); };
  for (let l = 0; l < layers; l++) {
    const t = l / (layers - 1), y = 1.75 + t * 2.15, reach = Math.pow(1 - t * 0.9, 0.85) * 1.05 * (l % 2 ? 0.86 : 1);
    for (let b = 0; b < perLayer; b++) {
      const a = ((b + (l % 2) * 0.5) / perLayer) * Math.PI * 2 + (rand() - 0.5) * 0.35;
      const len = reach * (0.8 + rand() * 0.35), droop = 0.16 + len * (0.22 + rand() * 0.12), w = len * 0.24;
      const cx = Math.cos(a), cz = Math.sin(a), px = -cz, pz = cx;
      const root = [0, y + 0.12, 0], tip = [cx * len, y - droop, cz * len];
      const mx = cx * len * 0.55, mz = cz * len * 0.55, my = y - droop * 0.35;
      const L = [mx + px * w, my - 0.1, mz + pz * w], R = [mx - px * w, my - 0.1, mz - pz * w], M = [mx, my + 0.05, mz];
      const nl = [cx * 0.4 + px * 0.5, 0.75, cz * 0.4 + pz * 0.5], nr = [cx * 0.4 - px * 0.5, 0.75, cz * 0.4 - pz * 0.5], nm = [cx * 0.3, 0.95, cz * 0.3];
      const v = rand() * 0.25;
      push(root, nm, 0); push(L, nl, 0.55 + v); push(M, nm, 0.3 + v);
      push(root, nm, 0); push(M, nm, 0.3 + v); push(R, nr, 0.55 + v);
      push(M, nm, 0.3 + v); push(L, nl, 0.55 + v); push(tip, nm, 0.85 + v * 0.6);
      push(M, nm, 0.3 + v); push(tip, nm, 0.85 + v * 0.6); push(R, nr, 0.55 + v);
    }
  }
  const leaves = new THREE.BufferGeometry();
  leaves.setAttribute("position", new THREE.Float32BufferAttribute(pos, 3));
  leaves.setAttribute("normal", new THREE.Float32BufferAttribute(nor, 3));
  leaves.setAttribute("color", new THREE.Float32BufferAttribute(col, 3));
  leaves.setAttribute("aThin", new THREE.Float32BufferAttribute(new Array(pos.length / 3).fill(1), 1));
  const trunk = paint(merge([new THREE.CylinderGeometry(0.03, 0.15, 3.7, 7).translate(0, 1.85, 0)]), 0x3a2616, 0x5a4128);
  trunk.setAttribute("aThin", new THREE.Float32BufferAttribute(new Array(trunk.attributes.position.count).fill(0), 1));
  return mergeGeometries([leaves, trunk]);
}

export function createPines(scene, spots, { layers, perLayer, castShadow, seed }) {
  const rand = mulberry(seed);
  const uniforms = { uTime: { value: 0 } };
  const mat = new THREE.MeshLambertMaterial({ vertexColors: true, side: THREE.DoubleSide });
  mat.onBeforeCompile = (s) => {
    Object.assign(s.uniforms, uniforms);
    s.vertexShader = s.vertexShader
      .replace("#include <common>", "#include <common>\nattribute float aThin; uniform float uTime; varying vec3 vLeafRay; varying float vLeafThin;")
      .replace("#include <begin_vertex>", `#include <begin_vertex>
        float sway = sin( uTime * 1.1 + instanceMatrix[3].x + instanceMatrix[3].z ) * 0.012 * position.y;
        transformed.x += sway * aThin; vLeafThin = aThin * 0.7;`)
      .replace("#include <project_vertex>", `#include <project_vertex>
        vLeafRay = transpose( mat3( viewMatrix ) ) * mvPosition.xyz;`);
    s.fragmentShader = s.fragmentShader
      .replace("#include <common>", "#include <common>\nvarying vec3 vLeafRay; varying float vLeafThin;")
      .replace("#include <normal_fragment_begin>", "vec3 normal = normalize( vNormal ); vec3 nonPerturbedNormal = normal; float faceDirection = 1.0;")
      .replace("#include <lights_fragment_end>", TRANSLUCENCY);
  };
  const mesh = new THREE.InstancedMesh(pineGeometry(rand, layers, perLayer), mat, spots.length);
  const m = new THREE.Matrix4(), q = new THREE.Quaternion(), up = new THREE.Vector3(0, 1, 0), tint = new THREE.Color();
  spots.forEach(([x, z, s], i) => {
    m.compose(new THREE.Vector3(x, 0, z), q.setFromAxisAngle(up, rand() * Math.PI * 2), new THREE.Vector3(s, s * (0.94 + rand() * 0.12), s));
    mesh.setMatrixAt(i, m);
    mesh.setColorAt(i, tint.setHSL(0.2 + rand() * 0.06, 0.12, 0.72 + rand() * 0.25));
  });
  mesh.castShadow = castShadow;
  mesh.receiveShadow = castShadow;
  mesh.computeBoundingSphere();
  scene.add(mesh);
  return { mesh, update(time) { uniforms.uTime.value = time; } };
}

// the tree line just outside the playable square: one tree copied into a forest
export function forestSpots(arenaHalf, count) {
  const rand = mulberry(99), out = [];
  while (out.length < count) {
    const x = (rand() * 2 - 1) * (arenaHalf + 24), z = (rand() * 2 - 1) * (arenaHalf + 24);
    const d = Math.max(Math.abs(x), Math.abs(z));
    if (d < arenaHalf + 4 || Math.abs(x) < 5) continue;
    if (rand() > 1.15 - (d - arenaHalf) / 40) continue;
    if (nearLake(x, z, 1.12)) { count--; continue; } // the rest of the forest stays where it was
    out.push([x, z, 1.2 + rand() * 1.3]);
  }
  return out;
}

// ---------- mountains ----------
export function createMountains(scene, material, ring) {
  const rand = mulberry(31), parts = [];
  const rock = new THREE.Color(0x6f6257), moss = new THREE.Color(0x49502c), snow = new THREE.Color(0xf4ece6), c = new THREE.Color();
  const add = (x, z, radius, height, seed) => {
    const geo = new THREE.ConeGeometry(radius, height, 40, 16, true);
    const p = geo.attributes.position, col = new Float32Array(p.count * 3);
    for (let i = 0; i < p.count; i++) {
      const t = (p.getY(i) + height / 2) / height;
      const a = Math.atan2(p.getZ(i), p.getX(i)) / (Math.PI * 2) + 0.5;
      const ridge = 1 - Math.abs(fbm(a, t * 0.6, 6, 5, seed) - 0.5) * 4.5;
      const k = 1 + ridge * 0.34 * (1 - t * 0.55) - 0.12;
      p.setXYZ(i, p.getX(i) * k, p.getY(i) + ridge * height * 0.06 * (1 - t), p.getZ(i) * k);
      const line = t + (fbm(a, t, 12, 3, seed + 5) - 0.5) * 0.35;
      c.copy(moss).lerp(rock, THREE.MathUtils.smoothstep(line, 0.12, 0.38)).lerp(snow, THREE.MathUtils.smoothstep(line, 0.58, 0.68));
      c.toArray(col, i * 3);
    }
    geo.setAttribute("color", new THREE.BufferAttribute(col, 3));
    geo.computeVertexNormals();
    parts.push(geo.translate(x, height / 2 - 0.8, z));
  };
  const peaks = 11;
  for (let i = 0; i < peaks; i++) {
    const a = (i / peaks) * Math.PI * 2 + rand() * 0.25, r = ring + rand() * 14;
    const R = 13 + rand() * 9, H = 16 + rand() * 15, x = Math.cos(a) * r, z = Math.sin(a) * r;
    add(x, z, R, H, 100 + i * 7);
    for (let k = 0; k < 2; k++) add(x + (rand() - 0.5) * R * 1.8, z + (rand() - 0.5) * R * 1.8, R * (0.5 + rand() * 0.3), H * (0.45 + rand() * 0.35), 200 + i * 7 + k);
  }
  material.vertexColors = true;
  scene.add(new THREE.Mesh(mergeGeometries(parts), material));
}

// ---------- cars ----------
// Panels are extruded from a side profile with a bevel, so edges catch a
// highlight. Same 2.2 x 1.05 x ~1.25 envelope as the old boxes.
function extrude(points, width, bevel = 0.035, arches = null) {
  const s = new THREE.Shape();
  if (arches) {
    s.moveTo(-1.07, 0.34); s.lineTo(-1.0, 0.24);
    for (const z of arches) { s.lineTo(z - 0.31, 0.24); s.absarc(z, 0.27, 0.31, Math.PI, 0, true); }
    s.lineTo(1.0, 0.24);
  } else s.moveTo(...points.shift());
  points.forEach((p) => s.lineTo(...p));
  s.closePath();
  const w = width - bevel * 2;
  // profile is drawn as (length, height); turn it so length runs along z
  return new THREE.ExtrudeGeometry(s, { depth: w, bevelEnabled: bevel > 0, bevelThickness: bevel, bevelSize: bevel * 0.7, bevelSegments: 2, curveSegments: 8 })
    .translate(0, 0, -w / 2).rotateY(-Math.PI / 2);
}
function buildCarParts() {
  const paintGeo = [
    extrude([[1.06, 0.36], [1.05, 0.62], [0.98, 0.69], [0.5, 0.77], [-0.86, 0.79], [-1.05, 0.73], [-1.07, 0.5]], 1.02, 0.04, [-0.68, 0.68]),
    extrude([[0.17, 1.15], [0.1, 1.215], [-0.5, 1.22], [-0.57, 1.16]], 0.86, 0.02),
  ];
  for (const side of [-1, 1]) for (const pts of [
    [[0.56, 0.76], [0.16, 1.17], [0.1, 1.17], [0.48, 0.76]],
    [[-0.14, 0.76], [-0.15, 1.17], [-0.22, 1.17], [-0.22, 0.76]],
    [[-0.92, 0.78], [-0.58, 1.17], [-0.46, 1.17], [-0.72, 0.78]],
  ]) paintGeo.push(extrude(pts, 0.05, 0).translate(side * 0.425, 0, 0));
  for (const side of [-1, 1]) paintGeo.push(box(0.1, 0.07, 0.12, side * 0.55, 0.84, 0.4)); // mirrors

  const dark = [box(0.96, 0.1, 1.9, 0, 0.24, 0), box(0.6, 0.12, 0.03, 0, 0.5, 1.075)];
  const chrome = [box(1.0, 0.09, 0.09, 0, 0.35, 1.08), box(1.0, 0.09, 0.09, 0, 0.35, -1.08)];
  for (const side of [-1, 1]) {
    chrome.push(box(0.02, 0.025, 0.12, side * 0.515, 0.66, -0.3));
    dark.push(box(0.012, 0.42, 0.012, side * 0.512, 0.54, -0.18), box(0.012, 0.42, 0.012, side * 0.512, 0.54, 0.38));
    for (const z of [-0.68, 0.68]) {
      dark.push(new THREE.CylinderGeometry(0.26, 0.26, 0.2, 20).rotateZ(Math.PI / 2).translate(side * 0.44, 0.27, z));
      chrome.push(new THREE.CylinderGeometry(0.06, 0.06, 0.215, 10).rotateZ(Math.PI / 2).translate(side * 0.44, 0.27, z));
      chrome.push(new THREE.TorusGeometry(0.165, 0.018, 6, 18).rotateY(Math.PI / 2).translate(side * 0.543, 0.27, z));
      for (let k = 0; k < 5; k++) chrome.push(new THREE.BoxGeometry(0.02, 0.16, 0.045).translate(0, 0.09, 0).rotateX((k / 5) * Math.PI * 2).translate(side * 0.54, 0.27, z));
    }
  }
  const lamps = [];
  for (const side of [-1, 1]) {
    lamps.push(paint(merge([box(0.22, 0.1, 0.05, side * 0.36, 0.56, 1.075)]), 0xffe2b0));
    lamps.push(paint(merge([box(0.24, 0.09, 0.05, side * 0.36, 0.6, -1.07)]), 0xff2010));
  }
  return {
    paint: merge(paintGeo), dark: merge(dark), chrome: merge(chrome), lamps: mergeGeometries(lamps),
    glass: merge([extrude([[0.52, 0.76], [0.14, 1.17], [-0.54, 1.17], [-0.86, 0.78]], 0.82, 0.01)]),
  };
}
// spots: [x, z, rotY, color, burning]
export function createCars(scene, spots) {
  const parts = buildCarParts();
  const mats = {
    paint: new THREE.MeshStandardMaterial({ color: 0xffffff, roughness: 0.3, metalness: 0.55 }),
    dark: new THREE.MeshStandardMaterial({ color: 0x121315, roughness: 0.85 }),
    chrome: new THREE.MeshStandardMaterial({ color: 0xc9ccd0, roughness: 0.22, metalness: 1 }),
    glass: new THREE.MeshStandardMaterial({ color: 0x0c1216, roughness: 0.06, metalness: 0.4 }),
    lamps: new THREE.MeshBasicMaterial({ vertexColors: true }),
  };
  mats.lamps.color.setScalar(2.6); // over 1.0 so bloom picks the lamps up
  const m = new THREE.Matrix4(), c = new THREE.Color();
  for (const key of Object.keys(parts)) {
    const list = key === "lamps" ? spots.filter((s) => !s[4]) : spots; // burnt-out cars have no lights
    const mesh = new THREE.InstancedMesh(parts[key], mats[key], list.length);
    list.forEach(([x, z, rot, color, burning], i) => {
      mesh.setMatrixAt(i, m.makeRotationY(rot).setPosition(x, 0, z));
      if (key === "paint") mesh.setColorAt(i, c.set(burning ? 0x1b1512 : color));
    });
    mesh.castShadow = key === "paint" || key === "dark" || key === "glass";
    mesh.receiveShadow = key !== "lamps";
    mesh.computeBoundingSphere();
    scene.add(mesh);
  }
}

// ---------- wet road ----------
export function createRoad(scene, material, noiseTex, width, length) {
  const geo = new THREE.PlaneGeometry(width, length);
  const uniforms = {
    uNoise: { value: noiseTex }, uRefl: { value: null }, uReflMat: { value: new THREE.Matrix4() }, uReflOn: { value: 0 },
  };
  material.onBeforeCompile = (s) => {
    Object.assign(s.uniforms, uniforms);
    s.vertexShader = s.vertexShader
      .replace("#include <common>", "#include <common>\nuniform mat4 uReflMat; varying vec4 vRefl; varying vec2 vRoad;")
      .replace("#include <begin_vertex>", "#include <begin_vertex>\nvRoad = position.xy; vRefl = uReflMat * vec4( position, 1.0 );");
    s.fragmentShader = s.fragmentShader
      .replace("#include <common>", "#include <common>\nuniform sampler2D uNoise, uRefl; uniform float uReflOn; varying vec4 vRefl; varying vec2 vRoad;")
      .replace("#include <map_fragment>", `#include <map_fragment>
        vec4 rn = texture2D( uNoise, vRoad * vec2( 0.09, 0.055 ) );
        float worn = texture2D( uNoise, vRoad * 0.6 ).b;
        float dash = step( abs( vRoad.x ), 0.13 ) * step( fract( vRoad.y / 4.0 ), 0.45 );
        dash = max( dash, step( abs( abs( vRoad.x ) - ${(width / 2 - 0.32).toFixed(2)} ), 0.06 ) );
        diffuseColor.rgb = mix( diffuseColor.rgb, vec3( 0.62, 0.5, 0.2 ), dash * smoothstep( 0.36, 0.5, worn ) * 0.85 );
        float puddle = smoothstep( 0.6, 0.7, rn.r + ( worn - 0.5 ) * 0.12 );
        float damp = smoothstep( 0.42, 0.66, rn.r );
        diffuseColor.rgb *= mix( 1.0, 0.42, max( damp * 0.7, puddle ) );`)
      .replace("#include <roughnessmap_fragment>", `#include <roughnessmap_fragment>
        roughnessFactor = mix( roughnessFactor * mix( 1.0, 0.6, damp ), 0.05, puddle );`)
      .replace("#include <normal_fragment_maps>", `#include <normal_fragment_maps>
        normal = normalize( mix( normal, normalize( vNormal ), puddle * 0.97 ) );`)
      .replace("#include <opaque_fragment>", `
        if ( uReflOn > 0.5 && vRefl.w > 0.0 ) {
          float fres = 0.06 + 0.94 * pow( 1.0 - saturate( dot( normalize( vNormal ), normalize( vViewPosition ) ) ), 4.0 );
          vec3 mirror = texture2D( uRefl, vRefl.xy / vRefl.w + ( worn - 0.5 ) * 0.01 ).rgb;
          outgoingLight = mix( outgoingLight, mirror, puddle * saturate( fres * 1.15 ) );
        }
        #include <opaque_fragment>`);
  };
  const road = new THREE.Mesh(geo, material);
  road.rotation.x = -Math.PI / 2;
  road.position.y = 0.01;
  road.receiveShadow = true;
  scene.add(road);

  // Not added to the scene: it is only driven by hand to produce the mirrored
  // view that the puddles above sample. It shares the road's exact transform,
  // which is what makes its texture matrix valid in the road's shader.
  let mirror = null;
  return {
    mesh: road,
    setReflections(on) {
      uniforms.uReflOn.value = on ? 1 : 0;
      if (on && !mirror) {
        mirror = new Reflector(geo, { textureWidth: 512, textureHeight: 384, clipBias: 0.003, multisample: 0 });
        mirror.rotation.copy(road.rotation);
        mirror.position.copy(road.position);
        mirror.updateMatrixWorld();
        uniforms.uRefl.value = mirror.getRenderTarget().texture;
        uniforms.uReflMat.value = mirror.material.uniforms.textureMatrix.value;
      }
    },
    // hide: things too small to matter in a puddle
    renderReflection(renderer, scene_, camera, hide) {
      if (!uniforms.uReflOn.value || Math.abs(camera.position.x) > 30) return;
      const shown = hide.map((o) => o.visible);
      hide.forEach((o) => (o.visible = false));
      road.visible = false; // it samples the texture being drawn into
      mirror.onBeforeRender(renderer, scene_, camera);
      road.visible = true;
      hide.forEach((o, i) => (o.visible = shown[i]));
    },
  };
}

// ---------- lake ----------
// Scenery only: it starts just past the line players are clamped to, and is
// centred between the two spawns so neither team gets a better backdrop.
export const LAKE = { x: 0, z: -77, rx: 40, rz: 21 };
// 1.0 is the waterline; the same wobble is used by the water and the grass
const lakeGlsl = (p) => `( length( ( ${p} - vec2( ${LAKE.x.toFixed(1)}, ${LAKE.z.toFixed(1)} ) ) / vec2( ${LAKE.rx.toFixed(1)}, ${LAKE.rz.toFixed(1)} ) ) + ( texture2D( uNoise, ${p} * 0.013 ).r - 0.5 ) * 0.16 )`;
export const nearLake = (x, z, margin) => Math.hypot((x - LAKE.x) / LAKE.rx, (z - LAKE.z) / LAKE.rz) < margin;

export function createLake(scene, noiseTex, woodMat) {
  const uniforms = { uNoise: { value: noiseTex }, uTime: { value: 0 }, uAround: { value: null } };
  const mat = new THREE.MeshStandardMaterial({ color: 0x0b2226, roughness: 0.16, metalness: 0, envMapIntensity: 0, transparent: true });
  mat.onBeforeCompile = (s) => {
    Object.assign(s.uniforms, uniforms);
    s.vertexShader = s.vertexShader
      .replace("#include <common>", "#include <common>\nvarying vec3 vLake;")
      .replace("#include <begin_vertex>", "#include <begin_vertex>\nvLake = ( modelMatrix * vec4( position, 1.0 ) ).xyz;");
    s.fragmentShader = s.fragmentShader
      .replace("#include <common>", `#include <common>
        uniform sampler2D uNoise; uniform float uTime; uniform samplerCube uAround; varying vec3 vLake;
        float swell( vec2 p ) {
          return texture2D( uNoise, p * 0.11 + uTime * vec2( 0.006, 0.011 ) ).b + texture2D( uNoise, p * vec2( 0.31, 0.23 ) - uTime * vec2( 0.016, 0.009 ) ).b * 0.45;
        }`)
      .replace("#include <map_fragment>", `
        float shore = ${lakeGlsl("vLake.xz")};
        if ( shore > 1.09 ) discard;
        float water = smoothstep( 1.004, 0.996, shore );
        float lap = 0.982 + 0.008 * sin( uTime * 0.7 + vLake.x * 0.25 );
        float foam = smoothstep( 0.012, 0.0, abs( shore - lap ) ) * smoothstep( 0.4, 0.62, texture2D( uNoise, vLake.xz * 0.35 ).b ) * water;
        vec3 bed = mix( vec3( 0.05, 0.11, 0.1 ), diffuseColor.rgb, smoothstep( 1.0, 0.86, shore ) );
        vec3 sand = mix( vec3( 0.1, 0.075, 0.045 ), vec3( 0.26, 0.19, 0.11 ), smoothstep( 1.0, 1.06, shore ) );
        diffuseColor.rgb = mix( sand, bed + foam * 0.45, water );
        diffuseColor.a = smoothstep( 1.09, 1.035, shore );`)
      .replace("#include <roughnessmap_fragment>", "float roughnessFactor = mix( 0.85, roughness, water );")
      .replace("#include <normal_fragment_maps>", `
        vec3 toEye = cameraPosition - vLake;
        float calm = 1.0 / ( 1.0 + length( toEye ) * 0.03 );
        float s0 = swell( vLake.xz );
        vec3 rippled = normalize( vec3( ( s0 - swell( vLake.xz + vec2( 0.12, 0.0 ) ) ) * 0.9 * calm, 1.0, ( s0 - swell( vLake.xz + vec2( 0.0, 0.12 ) ) ) * 0.9 * calm ) );
        vec3 lakeUp = normalize( mix( vec3( 0.0, 1.0, 0.0 ), rippled, water ) );
        normal = normalize( ( viewMatrix * vec4( lakeUp, 0.0 ) ).xyz );`)
      .replace("#include <opaque_fragment>", `
        {
          vec3 ray = reflect( - normalize( toEye ), lakeUp );
          ray.y = abs( ray.y ) + 0.01;
          // the surroundings were captured from the middle of the lake: aim at
          // where this ray meets them, not just along its direction
          vec3 from = vLake - vec3( ${LAKE.x.toFixed(1)}, 0.0, ${LAKE.z.toFixed(1)} );
          float along = dot( from, ray ), reach = - along + sqrt( max( along * along - dot( from, from ) + 3600.0, 0.0 ) );
          vec3 around = textureCube( uAround, from + ray * reach ).rgb;
          float fres = 0.04 + 0.96 * pow( 1.0 - saturate( dot( lakeUp, normalize( toEye ) ) ), 4.0 );
          outgoingLight = mix( outgoingLight, min( around, vec3( 4.0 ) ), fres * water * ( 1.0 - foam * 0.6 ) );
        }
        #include <opaque_fragment>`);
  };
  const water = new THREE.Mesh(new THREE.PlaneGeometry(LAKE.rx * 2.5, LAKE.rz * 2.5), mat);
  water.rotation.x = -Math.PI / 2;
  water.position.set(LAKE.x, 0.06, LAKE.z);
  scene.add(water);

  const wood = [];
  for (let i = 0; i < 26; i++) wood.push(new THREE.BoxGeometry(2.3, 0.07, 0.33).translate(Math.sin(i * 7) * 0.04, 0.52, -54.6 - i * 0.38));
  for (let i = 0; i < 5; i++) for (const x of [-1.05, 1.05]) wood.push(new THREE.BoxGeometry(0.16, 1.25, 0.16).translate(x, 0.4, -54.8 - i * 2.3));
  for (const x of [-0.95, 0.95]) wood.push(new THREE.BoxGeometry(0.12, 0.14, 9.7).translate(x, 0.42, -59.3));
  const pier = new THREE.Mesh(mergeGeometries(wood), woodMat);
  pier.castShadow = pier.receiveShadow = true;
  scene.add(pier);

  return {
    mesh: water,
    // One capture at load, not a live mirror: nothing big enough to miss moves.
    capture(renderer, hide) {
      const target = new THREE.WebGLCubeRenderTarget(512, { type: THREE.HalfFloatType, generateMipmaps: true, minFilter: THREE.LinearMipmapLinearFilter });
      const eye = new THREE.CubeCamera(0.5, 400, target);
      eye.position.set(LAKE.x, 0.4, LAKE.z);
      const all = [water, pier, ...hide], shown = all.map((o) => o.visible);
      all.forEach((o) => (o.visible = false));
      eye.update(renderer, scene);
      all.forEach((o, i) => (o.visible = shown[i]));
      uniforms.uAround.value = target.texture;
    },
    update(time) { uniforms.uTime.value = time; },
  };
}

// ---------- volumetric fire ----------
// Ray-marched through a noise volume rather than a flat sprite, so it keeps
// its depth as you walk around it.
export function createFires(scene, spots) {
  const uniforms = { uTime: { value: 0 }, uSteps: { value: 12 } };
  const SIZE = new THREE.Vector3(1.3, 2.1, 1.3);
  const mat = new THREE.ShaderMaterial({
    transparent: true, depthWrite: false, blending: THREE.AdditiveBlending, side: THREE.BackSide, uniforms,
    vertexShader: `varying vec3 vP; varying vec3 vCam; varying float vSeed;
      void main(){ vP = position; vCam = (inverse(modelMatrix) * vec4(cameraPosition, 1.0)).xyz; vSeed = modelMatrix[3].x;
        gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0); }`,
    fragmentShader: `
      varying vec3 vP; varying vec3 vCam; varying float vSeed; uniform float uTime; uniform int uSteps;
      float h(vec3 p){ p = fract(p * 0.3183099 + 0.1); p *= 17.0; return fract(p.x * p.y * p.z * (p.x + p.y + p.z)); }
      float n(vec3 x){ vec3 i = floor(x), f = fract(x); f = f*f*(3.0-2.0*f);
        return mix(mix(mix(h(i), h(i+vec3(1,0,0)), f.x), mix(h(i+vec3(0,1,0)), h(i+vec3(1,1,0)), f.x), f.y),
                   mix(mix(h(i+vec3(0,0,1)), h(i+vec3(1,0,1)), f.x), mix(h(i+vec3(0,1,1)), h(i+vec3(1,1,1)), f.x), f.y), f.z); }
      void main(){
        vec3 hs = vec3(${(SIZE.x / 2).toFixed(2)}, ${(SIZE.y / 2).toFixed(2)}, ${(SIZE.z / 2).toFixed(2)});
        vec3 rd = normalize(vP - vCam);
        vec3 a = (-hs - vCam) / rd, b = (hs - vCam) / rd;
        vec3 lo = min(a, b), hi = max(a, b);
        float t0 = max(max(lo.x, max(lo.y, lo.z)), 0.0), t1 = min(hi.x, min(hi.y, hi.z));
        float dt = (t1 - t0) / float(uSteps);
        float t = t0 + dt * fract(sin(dot(gl_FragCoord.xy, vec2(12.9898, 78.233))) * 43758.5453);
        vec3 sum = vec3(0.0);
        for (int i = 0; i < uSteps; i++) {
          vec3 p = vCam + rd * t; t += dt;
          float y = p.y / ${SIZE.y.toFixed(2)} + 0.5;
          vec3 q = p * 2.6 + vec3(vSeed, -uTime * 3.4, 0.0);
          float turb = n(q) * 0.65 + n(q * 2.3 + 5.0) * 0.35;
          float r = length(p.xz) + (turb - 0.5) * (0.35 + y * 0.7);
          float d = smoothstep(0.52 * (1.0 - y * 0.85), 0.0, r) * smoothstep(1.0, 0.35, y + turb * 0.35) * smoothstep(0.0, 0.08, y);
          sum += mix(vec3(1.0, 0.16, 0.02), vec3(1.0, 0.62, 0.2), clamp(d * 1.5 - y * 0.5, 0.0, 1.0)) * d;
        }
        gl_FragColor = vec4(sum * dt * 7.5, 1.0);
        #include <tonemapping_fragment>
        #include <colorspace_fragment>
      }`,
  });
  const geo = new THREE.BoxGeometry(SIZE.x, SIZE.y, SIZE.z);
  const fires = spots.map(([x, y, z], i) => {
    const mesh = new THREE.Mesh(geo, mat);
    mesh.position.set(x, y + SIZE.y / 2 - 0.12, z);
    scene.add(mesh);
    const light = new THREE.PointLight(0xff7a2a, 30, 13, 2);
    light.position.set(x, y + 0.9, z);
    scene.add(light);
    return { mesh, light, x, y, z, smoke: i * 0.1 };
  });
  return {
    fires,
    configure(q) { uniforms.uSteps.value = q.fireSteps; fires.forEach((f) => (f.light.visible = q.pointLights)); },
    update(time, dt, fx) {
      uniforms.uTime.value = time;
      fires.forEach((f, i) => {
        f.light.intensity = 26 + Math.sin(time * 11 + i * 3) * 5 + Math.sin(time * 23 + i) * 4;
        f.smoke -= dt;
        if (f.smoke <= 0) { f.smoke = 0.16; fx.smoke(f.x, f.y + 1.7, f.z); }
      });
    },
  };
}

// ---------- trampolines ----------
export function createTrampolines(scene, spots, { radius, h }) {
  const frameMat = new THREE.MeshStandardMaterial({ color: 0xff8a1f, roughness: 0.35, metalness: 0.5, emissive: 0xff6a00, emissiveIntensity: 0.35 });
  const legMat = new THREE.MeshStandardMaterial({ color: 0x3c4146, roughness: 0.45, metalness: 0.8 });
  const matMat = new THREE.MeshStandardMaterial({ color: 0x1b2c55, roughness: 0.7, side: THREE.DoubleSide });
  const ringMat = new THREE.MeshBasicMaterial({ color: new THREE.Color(0.5, 2.2, 3), side: THREE.DoubleSide });
  const frameGeo = new THREE.TorusGeometry(radius, 0.12, 10, 40).rotateX(Math.PI / 2);
  // a shallow bowl one unit deep; its height scale is how far it is pressed in
  const bowl = (r0, r1, lift) => new THREE.LatheGeometry(
    Array.from({ length: 9 }, (_, i) => r0 + (r1 - r0) * (i / 8)).map((r) => new THREE.Vector2(r, (r / radius) ** 2 - 1 + lift)), 40);
  const matGeo = bowl(0, radius, 0), ringGeo = bowl(radius * 0.5, radius * 0.6, 0.02);
  const legs = merge(Array.from({ length: 8 }, (_, i) => {
    const a = (i / 8) * Math.PI * 2;
    return new THREE.CylinderGeometry(0.05, 0.07, h, 6).translate(Math.cos(a) * radius, h / 2, Math.sin(a) * radius);
  }));
  const pads = spots.map(([x, z]) => {
    const group = new THREE.Group();
    group.position.set(x, 0, z);
    const frame = new THREE.Mesh(frameGeo, frameMat);
    frame.position.y = h;
    const sheet = new THREE.Mesh(matGeo, matMat), ring = new THREE.Mesh(ringGeo, ringMat);
    sheet.position.y = h; ring.position.y = h + 0.015;
    group.add(frame, new THREE.Mesh(legs, legMat), sheet, ring);
    frame.castShadow = sheet.castShadow = frame.receiveShadow = sheet.receiveShadow = true;
    scene.add(group);
    return { x, z, sheet, ring, depth: 0.03, speed: 0 };
  });
  return {
    // works from positions alone, so other players' bounces show as well
    update(dt, fighters) {
      for (const p of pads) {
        const pressed = fighters.some((f) => f.alive && f.y < h + 0.5 && Math.hypot(f.x - p.x, f.z - p.z) < radius);
        p.speed += ((pressed ? 0.2 : 0.03) - p.depth) * 260 * dt;
        p.speed *= Math.exp(-dt * 7);
        p.depth = Math.max(-0.2, Math.min(h - 0.05, p.depth + p.speed * dt));
        const s = Math.abs(p.depth) < 0.01 ? 0.01 : p.depth;
        p.sheet.scale.y = p.ring.scale.y = s;
      }
    },
  };
}

// ---------- floating platforms ----------
export function createPlatforms(scene, platforms, { h, thick }, topMat) {
  const edgeMat = new THREE.MeshStandardMaterial({ color: 0x3c4146, roughness: 0.45, metalness: 0.8 });
  const glowMat = new THREE.MeshBasicMaterial({ color: new THREE.Color(0.5, 2.2, 3) });
  for (const p of platforms) {
    const w = p.x2 - p.x1, d = p.z2 - p.z1;
    const slab = new THREE.Mesh(new THREE.BoxGeometry(w - 0.1, thick - 0.02, d - 0.1), topMat);
    slab.position.set(p.x, h - thick / 2 - 0.01, p.z);
    const t = 0.16;
    const rim = (y, tall, inset) => merge([
      box(w - inset, tall, t, 0, y, d / 2 - t / 2 - inset / 2), box(w - inset, tall, t, 0, y, -d / 2 + t / 2 + inset / 2),
      box(t, tall, d - inset, w / 2 - t / 2 - inset / 2, y, 0), box(t, tall, d - inset, -w / 2 + t / 2 + inset / 2, y, 0),
    ]);
    const edge = new THREE.Mesh(merge([rim(-thick / 2, thick, 0), new THREE.CylinderGeometry(0.9, 0.35, 0.7, 12).translate(0, -thick - 0.35, 0)]), edgeMat);
    const glow = new THREE.Mesh(merge([rim(-thick - 0.03, 0.06, 0.3), new THREE.CylinderGeometry(0.3, 0.3, 0.06, 12).translate(0, -thick - 0.72, 0)]), glowMat);
    edge.position.set(p.x, h, p.z);
    glow.position.set(p.x, h, p.z);
    slab.castShadow = slab.receiveShadow = edge.castShadow = edge.receiveShadow = true;
    scene.add(slab, edge, glow);
  }
}

// ---------- health drop ----------
// One floating cross, moved to wherever the current drop is. The beam makes it
// findable from across the arena and from below a platform.
export function createHealthMarker(scene) {
  const group = new THREE.Group(), item = new THREE.Group();
  const cross = new THREE.Mesh(merge([box(0.75, 0.26, 0.26, 0, 0, 0), box(0.26, 0.75, 0.26, 0, 0, 0)]),
    new THREE.MeshStandardMaterial({ color: 0x12b84c, emissive: 0x0be055, emissiveIntensity: 0.45, roughness: 0.3 }));
  cross.castShadow = true;
  const halo = new THREE.Mesh(new THREE.TorusGeometry(0.62, 0.035, 8, 36), new THREE.MeshBasicMaterial({ color: new THREE.Color(0.15, 1.25, 0.4) }));
  item.add(cross, halo);
  const beam = new THREE.Mesh(
    new THREE.CylinderGeometry(0.4, 0.4, 9, 20, 1, true).translate(0, 6.4, 0),
    new THREE.ShaderMaterial({
      transparent: true, depthWrite: false, side: THREE.DoubleSide, blending: THREE.AdditiveBlending,
      vertexShader: "varying float vH; void main(){ vH = uv.y; gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0); }",
      fragmentShader: "varying float vH; void main(){ gl_FragColor = vec4(vec3(0.08, 0.7, 0.25) * pow(1.0 - vH, 2.0) * smoothstep(0.0, 0.12, vH) * 0.45, 1.0); }",
    }));
  group.add(item, beam);
  group.visible = false;
  scene.add(group);
  return {
    update(time, spot) {
      group.visible = Boolean(spot);
      if (!spot) return;
      group.position.set(spot.x, spot.y, spot.z);
      item.position.y = 1 + Math.sin(time * 2.4) * 0.12;
      item.rotation.y = time * 1.6;
    },
  };
}
