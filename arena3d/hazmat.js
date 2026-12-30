import * as THREE from "three";
import { GLTFLoader } from "three/addons/loaders/GLTFLoader.js";
import { findMuzzle } from "/arena3d/character.js?v=45";

// "Character Hazmat" by Quaternius (CC0), https://poly.pizza/m/z3TSQYx1Kn
//
// He has his own skeleton and clips, so this turns his file into the same
// shape of asset loadRiggedCharacterAsset() returns: Neegy's height, one
// gun in his hand, and clips under Neegy's clip names. The game (and the network, which
// sends clip names) then can't tell the two apart.
const HAZMAT_GLB_URL = "/arena3d/assets/hazmat_character.glb?a=1";

const UPPER_BODY = /^(Abdomen|Torso|Neck|Head|Shoulder|UpperArm|LowerArm|Pinky|Middle|Index|Thumb)/;
const STRAFE_TURN = 1.15; // radians the legs turn toward a sideways run
const DAMAGE = 1.1; // he hits 10% harder than Neegy
// `shots` is bullets per click (Neegy's gun fires 1). Only the AK is in use;
// the others are waiting to be added and still fire like Neegy's gun.
export const HAZMAT_GUNS = {
  AK: { shots: 2 },
  RocketLauncher: { shots: 1 },
  SMG: { shots: 1 },
  Sniper: { shots: 1 },
  Shotgun: { shots: 1 },
};
const DEFAULT_GUN = "AK";
const HEIGHT = 1.1; // Neegy's standing height, before the game scales both of them up
const UP = new THREE.Vector3(0, 1, 0);

function heightOf(object) {
  object.updateMatrixWorld(true); // not updateWorldMatrix: only this one refreshes skinned meshes
  const box = new THREE.Box3();
  object.traverse((o) => { if (o.isSkinnedMesh) box.union(new THREE.Box3().setFromObject(o, true)); });
  return box.max.y - box.min.y;
}

// His backpack hangs off the pelvis bone, so it floated away whenever he bent
// to aim. Move it to the chest. It is the only thing on that bone behind his
// back (+Y in the mesh's own space) and above the waist (+Z).
function wearBackpack(body) {
  body.traverse((o) => {
    if (!o.isSkinnedMesh) return;
    const { position, skinIndex, skinWeight } = o.geometry.attributes;
    const bones = o.skeleton.bones.map((b) => b.name);
    const pelvis = bones.indexOf("Body"), chest = bones.indexOf("Torso");
    for (let i = 0; i < position.count; i++) {
      if (position.getY(i) < 0.0005 || position.getZ(i) < 0.015) continue;
      for (let k = 0; k < 4; k++) {
        if (skinWeight.getComponent(i, k) > 0 && skinIndex.getComponent(i, k) === pelvis) skinIndex.setComponent(i, k, chest);
      }
    }
  });
}

// Every track of `clip` held at its first frame, i.e. a still pose.
function still(clip) {
  return clip.tracks.map((t) => {
    const size = t.getValueSize();
    return new t.constructor(t.name, [0], Array.from(t.values.slice(0, size)));
  });
}

function reversed(track) {
  const size = track.getValueSize(), count = track.times.length, end = track.times[count - 1];
  const times = [], values = [];
  for (let i = count - 1; i >= 0; i--) {
    times.push(end - track.times[i]);
    values.push(...track.values.slice(i * size, (i + 1) * size));
  }
  return new track.constructor(track.name, times, values);
}

// Turn a bone about the world's vertical axis for the whole clip.
function turnBone(tracks, bone, angle) {
  const parent = bone.parent.getWorldQuaternion(new THREE.Quaternion());
  const turn = parent.clone().invert()
    .multiply(new THREE.Quaternion().setFromAxisAngle(UP, angle)).multiply(parent);
  const name = `${bone.name}.quaternion`;
  const old = tracks.find((t) => t.name === name);
  const times = old ? Array.from(old.times) : [0];
  const values = old ? Array.from(old.values) : bone.quaternion.toArray();
  const q = new THREE.Quaternion();
  for (let i = 0; i < values.length; i += 4) q.fromArray(values, i).premultiply(turn).toArray(values, i);
  return [...tracks.filter((t) => t !== old), new THREE.QuaternionKeyframeTrack(name, times, values)];
}

// `wanted` is one of HAZMAT_GUNS; anything else gets the default gun.
export async function loadHazmatAsset(wanted) {
  const gun = Object.hasOwn(HAZMAT_GUNS, wanted) ? wanted : DEFAULT_GUN;
  const gltf = await new GLTFLoader().loadAsync(HAZMAT_GLB_URL);
  const body = gltf.scene;
  wearBackpack(body);
  const source = Object.fromEntries(gltf.animations.map((c) => [c.name.split("|").pop(), c]));

  // the file has all of the kit's weapons in his hand at once: keep one
  const hand = body.getObjectByName("Index1R");
  const weapons = hand.children.filter((o) => !o.isBone);
  const held = weapons.find((w) => w.name === gun);
  if (!held) throw new Error("hazmat_character.glb is missing its gun");
  weapons.forEach((w) => { if (w !== held) hand.remove(w); });

  const group = new THREE.Group();
  group.add(body);
  body.scale.setScalar(HEIGHT / heightOf(body));
  group.updateMatrixWorld(true);

  const isUpper = (t) => UPPER_BODY.test(t.name);
  const aiming = still(source.Idle_Shoot);
  const legs = (clip) => clip.tracks.filter((t) => !isUpper(t));
  const clip = (name, tracks, seconds = -1) => new THREE.AnimationClip(name, seconds, tracks);
  const renamed = (name, from) => clip(name, from.tracks);
  const rootBone = body.getObjectByName("Root"), waist = body.getObjectByName("Abdomen");
  // no sideways run in the pack: turn the legs, and turn the waist back again
  const strafe = (name, angle) => clip(name, turnBone(
    turnBone([...legs(source.Run), ...aiming.filter(isUpper)], rootBone, angle), waist, -angle));

  const animations = [
    clip("RifleAimingIdle", aiming, 1), // a still pose has no length of its own
    renamed("FiringRifle", source.Idle_Shoot),
    renamed("HitReaction", source.HitReact),
    renamed("RifleJump", source.Jump_Idle),
    renamed("RifleRun", source.Run_Gun),
    clip("WalkingBackwards", [...legs(source.Walk).map(reversed), ...aiming.filter(isUpper)]),
    strafe("StrafeLeft", STRAFE_TURN),
    strafe("StrafeRight", -STRAFE_TURN),
  ];
  return {
    scene: group, animations, bodyMaterial: "Hazmat_Main",
    muzzle: findMuzzle(group, animations, gun),
    stats: { damage: DAMAGE, shots: HAZMAT_GUNS[gun].shots },
  };
}
