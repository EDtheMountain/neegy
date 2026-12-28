// Short-lived effects, all pooled: debris and fractured planks, dust, smoke,
// sparks, muzzle light and the pollen hanging in the sun. Pools are allocated
// once, so a long firefight never creates (or leaks) GPU objects.
import * as THREE from "three";

const DEBRIS_MAX = 260, PUFF_MAX = 220, SPARK_MAX = 260, POLLEN = 220;

function pointsPool(scene, max, additive) {
  const geo = new THREE.BufferGeometry();
  const pos = new Float32Array(max * 3), col = new Float32Array(max * 4), size = new Float32Array(max);
  geo.setAttribute("position", new THREE.BufferAttribute(pos, 3).setUsage(THREE.DynamicDrawUsage));
  geo.setAttribute("aColor", new THREE.BufferAttribute(col, 4).setUsage(THREE.DynamicDrawUsage));
  geo.setAttribute("aSize", new THREE.BufferAttribute(size, 1).setUsage(THREE.DynamicDrawUsage));
  const mat = new THREE.ShaderMaterial({
    transparent: true, depthWrite: false, blending: additive ? THREE.AdditiveBlending : THREE.NormalBlending,
    uniforms: { uScale: { value: 600 } },
    vertexShader: `attribute vec4 aColor; attribute float aSize; uniform float uScale; varying vec4 vC;
      void main(){ vC = aColor; vec4 mv = modelViewMatrix * vec4(position, 1.0); gl_Position = projectionMatrix * mv;
        gl_PointSize = min(aSize * uScale / max(-mv.z, 0.1), 220.0); }`,
    fragmentShader: `varying vec4 vC; void main(){ float d = length(gl_PointCoord - 0.5) * 2.0;
      float a = ${additive ? "pow(max(1.0 - d, 0.0), 1.5)" : "smoothstep(1.0, 0.15, d)"} * vC.a; if (a < 0.004) discard;
      gl_FragColor = vec4(vC.rgb, a);
      #include <tonemapping_fragment>
      #include <colorspace_fragment>
    }`,
  });
  const mesh = new THREE.Points(geo, mat);
  mesh.frustumCulled = false;
  scene.add(mesh);
  const items = Array.from({ length: max }, () => ({ life: 0 }));
  let next = 0;
  return {
    mesh, mat,
    spawn(o) { Object.assign(items[next], { drag: 0, gravity: 0, grow: 0 }, o, { total: o.life }); next = (next + 1) % max; },
    clear() { items.forEach((p) => (p.life = 0)); },
    update(dt) {
      let n = 0;
      for (const p of items) {
        if (p.life <= 0) continue;
        p.life -= dt;
        if (p.life <= 0) continue;
        const k = Math.exp(-p.drag * dt);
        p.vx *= k; p.vz *= k; p.vy = p.vy * k - p.gravity * dt;
        p.x += p.vx * dt; p.y += p.vy * dt; p.z += p.vz * dt;
        p.size += p.grow * dt;
        const t = p.life / p.total;
        pos.set([p.x, p.y, p.z], n * 3);
        col.set([p.r, p.g, p.b, p.a * t * Math.min(1, (1 - t) * 8 + 0.2)], n * 4);
        size[n++] = p.size;
      }
      geo.setDrawRange(0, n);
      for (const key of ["position", "aColor", "aSize"]) geo.attributes[key].needsUpdate = true;
    },
  };
}

export class Effects {
  constructor(scene) {
    this.puffs = pointsPool(scene, PUFF_MAX, false);
    this.sparks = pointsPool(scene, SPARK_MAX, true);

    this.debris = new THREE.InstancedMesh(new THREE.BoxGeometry(1, 1, 1), new THREE.MeshStandardMaterial({ roughness: 0.85 }), DEBRIS_MAX);
    this.debris.frustumCulled = false;
    this.debris.castShadow = true;
    this.debris.count = 0;
    this.debris.setColorAt(0, new THREE.Color(1, 1, 1)); // allocate before first compile
    scene.add(this.debris);
    this.chunks = Array.from({ length: DEBRIS_MAX }, () => ({
      life: 0, p: new THREE.Vector3(), v: new THREE.Vector3(), s: new THREE.Vector3(), c: new THREE.Color(),
      q: new THREE.Quaternion(), axis: new THREE.Vector3(), spin: 0, ground: 0,
    }));
    this.nextChunk = 0;

    // two real lights shared by every muzzle flash; the count never changes, so
    // firing never forces a shader recompile
    this.lights = [0, 1].map(() => {
      const l = new THREE.PointLight(0xffb45a, 0, 9, 2);
      scene.add(l);
      return l;
    });
    this.nextLight = 0;
    this.m = new THREE.Matrix4(); this.q = new THREE.Quaternion(); this.sv = new THREE.Vector3();

    const pollen = new Float32Array(POLLEN * 3).map(() => Math.random() * 24);
    const geo = new THREE.BufferGeometry();
    geo.setAttribute("position", new THREE.BufferAttribute(pollen, 3));
    this.pollenMat = new THREE.ShaderMaterial({
      transparent: true, depthWrite: false, blending: THREE.AdditiveBlending,
      uniforms: { uTime: { value: 0 }, uCam: { value: new THREE.Vector3() }, uScale: { value: 600 } },
      vertexShader: `uniform float uTime, uScale; uniform vec3 uCam; varying float vA;
        void main(){ vec3 p = position + vec3(uTime * 0.35, sin(uTime * 0.5 + position.x) * 0.4, uTime * 0.12);
          vec3 w = uCam + mod(p - uCam, 24.0) - 12.0; vec4 mv = viewMatrix * vec4(w, 1.0); gl_Position = projectionMatrix * mv;
          float d = length(mv.xyz); vA = smoothstep(12.0, 7.0, d) * smoothstep(1.0, 2.5, d) * (0.5 + 0.5 * sin(uTime * 2.0 + position.z * 9.0));
          gl_PointSize = 0.03 * uScale / max(-mv.z, 0.1); }`,
      fragmentShader: `varying float vA; void main(){ float d = length(gl_PointCoord - 0.5) * 2.0; gl_FragColor = vec4(vec3(1.0, 0.8, 0.5) * vA * max(1.0 - d, 0.0) * 0.6, 1.0); }`,
    });
    this.pollen = new THREE.Points(geo, this.pollenMat);
    this.pollen.frustumCulled = false;
    scene.add(this.pollen);
  }

  configure(q, pixelHeight, fovDeg) {
    const scale = pixelHeight / (2 * Math.tan(THREE.MathUtils.degToRad(fovDeg) / 2));
    this.puffs.mat.uniforms.uScale.value = this.sparks.mat.uniforms.uScale.value = this.pollenMat.uniforms.uScale.value = scale;
    this.lights.forEach((l) => (l.visible = q.pointLights));
  }

  chunk(x, y, z, sx, sy, sz, color, speed, life, ground = 0, quat = null) {
    const c = this.chunks[this.nextChunk];
    this.nextChunk = (this.nextChunk + 1) % DEBRIS_MAX;
    c.life = life; c.ground = ground;
    c.p.set(x, y, z);
    c.v.set((Math.random() - 0.5) * speed, Math.random() * speed * 0.8 + 0.8, (Math.random() - 0.5) * speed);
    c.s.set(sx, sy, sz);
    c.c.set(color);
    if (quat) c.q.copy(quat); else c.q.random();
    c.axis.randomDirection();
    c.spin = (Math.random() - 0.5) * 16;
    return c;
  }

  // a surface being hit: chips, sparks and a puff of dust in its colour
  impact(x, y, z, color, count) {
    const c = new THREE.Color(color);
    for (let i = 0; i < count; i++) {
      const s = 0.02 + Math.random() * 0.035;
      this.chunk(x, y, z, s, s * 0.7, s * 1.3, color, 4, 0.7 + Math.random() * 0.6);
    }
    for (let i = 0; i < 5; i++) this.sparks.spawn({ x, y, z, vx: (Math.random() - 0.5) * 7, vy: Math.random() * 5, vz: (Math.random() - 0.5) * 7, r: 3, g: 1.5, b: 0.5, a: 1, size: 0.05, life: 0.15 + Math.random() * 0.2, gravity: 12 });
    this.puffs.spawn({ x, y, z, vx: 0, vy: 0.4, vz: 0, r: c.r * 0.8, g: c.g * 0.8, b: c.b * 0.8, a: 0.4, size: 0.15, grow: 0.9, life: 0.5 });
  }

  burst(x, y, z, color) {
    const c = new THREE.Color(color);
    for (let i = 0; i < 46; i++) {
      const a = Math.random() * Math.PI * 2, s = 1 + Math.random() * 4;
      this.sparks.spawn({ x, y: y + Math.random() * 0.8, z, vx: Math.cos(a) * s, vy: Math.random() * 5, vz: Math.sin(a) * s, r: c.r * 3, g: c.g * 3, b: c.b * 3, a: 1, size: 0.13, life: 0.4 + Math.random() * 0.6, gravity: 6, drag: 1.5 });
    }
    for (let i = 0; i < 8; i++) this.puffs.spawn({ x, y: y + Math.random(), z, vx: (Math.random() - 0.5) * 1.5, vy: 0.5, vz: (Math.random() - 0.5) * 1.5, r: 0.4, g: 0.36, b: 0.32, a: 0.35, size: 0.5, grow: 1, life: 0.9, drag: 1 });
  }

  // break a slab into the planks it was made of
  fracture(mesh, w, h, d, ground = 0) {
    mesh.updateMatrixWorld();
    const rows = 9, cols = 3, p = new THREE.Vector3(), out = new THREE.Vector3();
    for (let r = 0; r < rows; r++) for (let c = 0; c < cols; c++) {
      p.set(((c + 0.5) / cols - 0.5) * w, h > d ? ((r + 0.5) / rows - 0.5) * h : 0, h > d ? 0 : ((r + 0.5) / rows - 0.5) * d);
      out.copy(p).applyMatrix4(mesh.matrixWorld);
      const k = 0.75 + Math.random() * 0.3;
      this.chunk(out.x, Math.max(out.y, 0.1), out.z, (w / cols) * k, (h > d ? h / rows : h * 0.35) * 0.8, h > d ? d * 0.3 : (d / rows) * 0.8,
        Math.random() < 0.5 ? 0x7d6048 : 0x5c4433, 4.5, 2.2 + Math.random() * 1.2, ground, mesh.quaternion);
      if (c === 1) this.puffs.spawn({ x: out.x, y: out.y, z: out.z, vx: (Math.random() - 0.5), vy: 0.4, vz: (Math.random() - 0.5), r: 0.42, g: 0.33, b: 0.23, a: 0.4, size: 0.5, grow: 1.3, life: 0.9, drag: 1 });
    }
  }

  footstep(x, y, z) {
    for (let i = 0; i < 2; i++) this.puffs.spawn({ x: x + (Math.random() - 0.5) * 0.2, y: y + 0.06, z: z + (Math.random() - 0.5) * 0.2, vx: (Math.random() - 0.5) * 0.5, vy: 0.25, vz: (Math.random() - 0.5) * 0.5, r: 0.5, g: 0.4, b: 0.28, a: 0.22, size: 0.14, grow: 0.7, life: 0.5, drag: 2 });
  }

  smoke(x, y, z) {
    this.puffs.spawn({ x: x + (Math.random() - 0.5) * 0.3, y, z: z + (Math.random() - 0.5) * 0.3, vx: 0.35, vy: 1.3 + Math.random() * 0.5, vz: 0.12, r: 0.075, g: 0.065, b: 0.06, a: 0.34, size: 0.6, grow: 0.55, life: 3.2 });
    if (Math.random() < 0.6) this.sparks.spawn({ x, y: y - 0.8, z, vx: (Math.random() - 0.3) * 1.2, vy: 1.6 + Math.random() * 1.5, vz: (Math.random() - 0.5), r: 3, g: 1.1, b: 0.25, a: 1, size: 0.05, life: 1.2 + Math.random(), gravity: -0.3, drag: 0.4 });
  }

  muzzle(x, y, z) {
    this.sparks.spawn({ x, y, z, vx: 0, vy: 0, vz: 0, r: 2.2, g: 1.4, b: 0.6, a: 1, size: 0.3, life: 0.05 });
    const l = this.lights[this.nextLight];
    this.nextLight = (this.nextLight + 1) % this.lights.length;
    l.position.set(x, y + 0.1, z);
    l.intensity = 9;
  }

  clear() { this.puffs.clear(); this.sparks.clear(); this.chunks.forEach((c) => (c.life = 0)); }

  update(dt, time, camera) {
    this.puffs.update(dt);
    this.sparks.update(dt);
    for (const l of this.lights) l.intensity *= Math.exp(-dt * 26);
    this.pollenMat.uniforms.uTime.value = time;
    this.pollenMat.uniforms.uCam.value.copy(camera.position);
    let n = 0;
    for (const c of this.chunks) {
      if (c.life <= 0) continue;
      c.life -= dt;
      c.v.y -= 15 * dt;
      c.p.addScaledVector(c.v, dt);
      const rest = c.ground + Math.min(c.s.x, c.s.y, c.s.z) / 2;
      if (c.p.y < rest) {
        c.p.y = rest;
        if (c.v.y < -1) { c.v.y *= -0.35; c.spin *= 0.5; } else { c.v.y = 0; c.spin = 0; }
        c.v.x *= 0.6; c.v.z *= 0.6;
      }
      if (c.spin) c.q.premultiply(this.q.setFromAxisAngle(c.axis, c.spin * dt));
      this.sv.copy(c.s).multiplyScalar(Math.max(0.001, Math.min(1, c.life * 2.5)));
      this.debris.setMatrixAt(n, this.m.compose(c.p, c.q, this.sv));
      this.debris.setColorAt(n++, c.c);
    }
    this.debris.count = n;
    if (n) { this.debris.instanceMatrix.needsUpdate = true; this.debris.instanceColor.needsUpdate = true; }
  }
}
