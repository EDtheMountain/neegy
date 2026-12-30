// Match HUD extras: minimap, kill feed, hit marker, objective line, low-health
// warning. Only reads game state, never changes it.
const BLUE = "#6fb3ff", RED = "#ff6f6f";

export function createHud(map) {
  const $ = (id) => document.getElementById(id);
  const minimap = $("minimap"), feed = $("killFeed"), marker = $("hitMarker");
  const objective = $("objective"), lowHealth = $("lowHealth"), toastEl = $("toast");
  const ctx = minimap.getContext("2d");
  const SIZE = minimap.width, VIEW = 34; // world units from the centre to the edge
  const SCALE = SIZE / 2 / VIEW;
  let toastTimer = 0, lastObjective = "";

  // the static map is drawn once, then just moved and turned every frame
  const pad = 40, world = document.createElement("canvas");
  world.width = world.height = (map.half + pad) * 2 * SCALE;
  const w = world.getContext("2d");
  const at = (v) => (v + map.half + pad) * SCALE;
  const rect = (r, grow = 0) => w.fillRect(at(r.x1 - grow), at(r.z1 - grow), (r.x2 - r.x1 + grow * 2) * SCALE, (r.z2 - r.z1 + grow * 2) * SCALE);
  w.fillStyle = "#4b5433";
  rect({ x1: -map.half, x2: map.half, z1: -map.half, z2: map.half });
  w.fillStyle = "#3f7f92";
  w.beginPath();
  w.ellipse(at(map.lake.x), at(map.lake.z), map.lake.rx * SCALE, map.lake.rz * SCALE, 0, 0, Math.PI * 2);
  w.fill();
  w.fillStyle = "#6d6a66";
  rect({ x1: -map.roadWidth / 2, x2: map.roadWidth / 2, z1: -map.half, z2: map.half });
  w.fillStyle = "#2c3a20";
  map.trees.forEach((t) => rect(t, 0.7));
  w.fillStyle = "#d2a266";
  map.buildings.forEach((b) => rect(b));
  w.fillStyle = "#b8b2a6";
  map.blocks.forEach((b) => rect(b));
  w.strokeStyle = "#7fe6ff";
  w.lineWidth = 3;
  map.platforms.forEach((p) => w.strokeRect(at(p.x1), at(p.z1), (p.x2 - p.x1) * SCALE, (p.z2 - p.z1) * SCALE));
  w.fillStyle = "#ff8a1f";
  map.trampolines.forEach(([x, z]) => { w.beginPath(); w.arc(at(x), at(z), 1.8 * SCALE, 0, Math.PI * 2); w.fill(); });

  function drawMinimap({ health, fighters, player, yaw, spectating }) {
    const cx = spectating ? spectating.x : player.x, cz = spectating ? spectating.z : player.z;
    // turn the map so whatever is ahead of the player is up
    const turn = yaw + Math.PI;
    const cos = Math.cos(turn), sin = Math.sin(turn);
    ctx.clearRect(0, 0, SIZE, SIZE);
    ctx.save();
    ctx.beginPath(); ctx.arc(SIZE / 2, SIZE / 2, SIZE / 2 - 4, 0, Math.PI * 2); ctx.clip();
    ctx.fillStyle = "rgba(14, 16, 12, 0.72)";
    ctx.fillRect(0, 0, SIZE, SIZE);
    ctx.save();
    ctx.globalAlpha = 0.8;
    ctx.translate(SIZE / 2, SIZE / 2);
    ctx.rotate(turn);
    ctx.drawImage(world, -at(cx), -at(cz));
    ctx.restore();
    // where something is on the round map, held at the rim when out of range
    const place = (o) => {
      const dx = (o.x - cx) * SCALE, dz = (o.z - cz) * SCALE;
      let x = dx * cos - dz * sin, y = dx * sin + dz * cos;
      const len = Math.hypot(x, y), max = SIZE / 2 - 18;
      if (len > max) { x *= max / len; y *= max / len; }
      return [SIZE / 2 + x, SIZE / 2 + y];
    };
    if (health) {
      const [x, y] = place(health);
      for (const [color, grow] of [["#0b2a14", 3], ["#3dff86", 0]]) {
        ctx.fillStyle = color;
        ctx.fillRect(x - 11 - grow, y - 4 - grow, 22 + grow * 2, 8 + grow * 2);
        ctx.fillRect(x - 4 - grow, y - 11 - grow, 8 + grow * 2, 22 + grow * 2);
      }
    }
    for (const f of fighters) {
      if (!f.alive || f === player) continue;
      const friendly = f.team === player.team;
      // enemies show only while (and just after) they fire, or once you are out
      if (!friendly && !spectating && !(f.radarTimer > 0)) continue;
      const [x, y] = place(f);
      ctx.fillStyle = f.team === "blue" ? BLUE : RED;
      ctx.strokeStyle = "rgba(0, 0, 0, 0.7)";
      ctx.lineWidth = 3;
      ctx.beginPath(); ctx.arc(x, y, 9, 0, Math.PI * 2); ctx.fill(); ctx.stroke();
    }
    ctx.translate(SIZE / 2, SIZE / 2);
    ctx.fillStyle = "#ffe9a8";
    ctx.strokeStyle = "#201530";
    ctx.lineWidth = 3;
    ctx.beginPath(); ctx.moveTo(0, -16); ctx.lineTo(11, 12); ctx.lineTo(0, 6); ctx.lineTo(-11, 12); ctx.closePath();
    ctx.fill(); ctx.stroke();
    ctx.restore();
  }

  function replay(el, cls) { el.classList.remove(cls); void el.offsetWidth; el.classList.add(cls); }

  return {
    show() { minimap.classList.remove("hidden"); objective.classList.remove("hidden"); feed.textContent = ""; },
    hide() { minimap.classList.add("hidden"); objective.classList.add("hidden"); lowHealth.style.opacity = 0; },
    hitMarker() { replay(marker, "show"); },
    toast(text) {
      toastEl.textContent = text;
      toastEl.classList.remove("hidden");
      clearTimeout(toastTimer);
      toastTimer = setTimeout(() => toastEl.classList.add("hidden"), 1600);
    },
    // textContent throughout: names can come from other players
    kill(killer, victim, player) {
      const row = document.createElement("div");
      const tag = (f) => {
        const el = document.createElement("span");
        el.textContent = f === player ? "YOU" : f.netName || "player";
        el.style.color = f.team === "blue" ? BLUE : RED;
        return el;
      };
      if (killer) row.append(tag(killer), " eliminated ", tag(victim));
      else row.append(tag(victim), victim === player ? " are down" : " is down");
      if (killer && killer === player) row.className = "mine";
      feed.prepend(row);
      while (feed.children.length > 4) feed.lastChild.remove();
      setTimeout(() => row.remove(), 5000);
    },
    update(state) {
      const { fighters, player, spectating } = state;
      drawMinimap(state);
      const left = fighters.filter((f) => f.alive && f.team !== player.team).length;
      const text = spectating ? "Your squad fights on" : left === 1 ? "Eliminate the last enemy" : `Eliminate ${left} enemies`;
      if (text !== lastObjective) objective.textContent = lastObjective = text;
      lowHealth.style.opacity = player.alive ? Math.max(0, 1 - player.hp / 45).toFixed(2) : 0;
    },
  };
}
