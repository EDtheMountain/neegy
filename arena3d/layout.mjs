// Trampolines, floating platforms and the health drop: the one part of the
// arena the browser and the server must agree on, so both import this file.
// Pure data and logic -- nothing from three.js or the page belongs here.

export const TRAMPOLINE = { radius: 1.6, h: 0.35, apex: 15 };
// on the road, which runs down the middle, so both teams are equally close
export const TRAMPOLINE_SPOTS = [[0, -12], [0, 19]];

const SIZE = 5;
export const PLATFORM = { h: 12, thick: 0.5 };
// one each side of each trampoline: clear of a straight-up bounce, and well
// inside the ten or so metres a player can drift on the way
const PLATFORM_SPOTS = [[-7, -12], [7, -12], [-7, 19], [7, 19]];
export const PLATFORMS = PLATFORM_SPOTS.map(([x, z]) => ({
  x, z, x1: x - SIZE / 2, x2: x + SIZE / 2, z1: z - SIZE / 2, z2: z + SIZE / 2, h: PLATFORM.h,
}));

// Open ground, clear of every building, crate, car and tree. Move or add an
// obstacle in arena3d.js and this list needs checking again.
export const GROUND_SPOTS = [[0,35],[10,-24],[-26,3],[12,21],[-25,11],[25,-37],[-33,26],[33,16],[-33,34],[13,-14],[-5,-17],[34,5],[-26,32],[20,1],[-15,-26],[33,-37],[-13,-13],[24,36],[-12,3],[22,-22],[-33,-4],[18,16],[-21,-13],[4,27],[-3,-8],[36,-24],[-23,-30],[16,8],[-3,-42],[27,-1],[-32,-22],[13,33],[-7,39],[8,5],[-2,23],[5,16],[-32,-39],[32,30],[-9,19],[8,-8]];

export const HEALTH = { amount: 20, max: 100, delayMs: 15000, reach: 1.3 };

// A random platform half the time, a random patch of ground the other half.
function pickSpot() {
  const any = (list) => list[Math.floor(Math.random() * list.length)];
  if (Math.random() < 0.5) {
    const p = any(PLATFORMS);
    return { x: p.x, y: p.h, z: p.z };
  }
  const [x, z] = any(GROUND_SPOTS);
  return { x, y: 0, z };
}

export function createHealthDrop(now) {
  return { spot: null, nextAt: now + HEALTH.delayMs };
}

// Only ever one drop at a time, and the countdown to the next starts when this
// one is taken. Returns whoever just took it, already healed, or null. Someone
// at full health walks through it, so it is never wasted.
export function stepHealthDrop(drop, fighters, now) {
  if (!drop.spot) {
    if (now >= drop.nextAt) drop.spot = pickSpot();
    return null;
  }
  const { x, y, z } = drop.spot;
  for (const f of fighters) {
    if (!f.alive || f.hp >= HEALTH.max) continue;
    if (Math.hypot(f.x - x, f.z - z) > HEALTH.reach || Math.abs(f.y - y) > 1.5) continue;
    f.hp = Math.min(HEALTH.max, f.hp + HEALTH.amount);
    drop.spot = null;
    drop.nextAt = now + HEALTH.delayMs;
    return f;
  }
  return null;
}
