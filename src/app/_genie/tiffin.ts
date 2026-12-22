import {
  BackSide, BoxGeometry, CanvasTexture, CatmullRomCurve3, CircleGeometry, CylinderGeometry, Group, HemisphereLight, LatheGeometry,
  Mesh, MeshBasicMaterial, MeshPhysicalMaterial, MeshStandardMaterial, NeutralToneMapping, PerspectiveCamera, PMREMGenerator,
  RepeatWrapping, Scene, SphereGeometry, SRGBColorSpace, TubeGeometry, Vector2, Vector3, WebGLRenderer, type BufferGeometry,
} from "three";

// The steel tiffin, drawn behind the page's own dish names and buttons. The page
// decides the layout: one tier is modelled for each `.tier` element, at its exact
// position and height. One unit here is one CSS pixel at the front of the steel,
// and y = 0 is the top of the stack.

export type TiffinState = { code: string; count: string; sealed: boolean; moving: boolean };

const TILT = 0.24; // how far we look down on it, in radians
const LID = 27;
const LIFT = 20;
const DROP = 44; // more than this and the lid would leave the canvas
const FOOT = 9;
const SLOPE = Math.cos(TILT);

type Spring = { at: number; speed: number };
const spring = (at: number): Spring => ({ at, speed: 0 });
/** Moves one step towards the target. Returns whether it is still moving. */
function pull(s: Spring, target: number, dt: number, stiffness = 170, damping = 19, rest = 0.05) {
  s.speed += ((target - s.at) * stiffness - s.speed * damping) * dt;
  s.at += s.speed * dt;
  if (Math.abs(target - s.at) > rest || Math.abs(s.speed) > rest) return true;
  s.at = target;
  s.speed = 0;
  return false;
}

/**
 * The room the steel reflects. It is light all around the front, so ink on the steel
 * stays readable, and has narrow dark and bright bands at the sides that show the curve.
 */
function studio(renderer: WebGLRenderer) {
  const c = document.createElement("canvas");
  c.width = 1024;
  c.height = 256;
  const g = c.getContext("2d")!;
  // Across: 0 and 1 are the front, 0.5 is behind the tiffin.
  const around = g.createLinearGradient(0, 0, 1024, 0);
  const bands: [number, string][] = [
    [0, "#dfe6e3"], [0.06, "#c9d3cf"], [0.17, "#e6ebe9"], [0.27, "#ccd6d2"], [0.315, "#4a5e57"], [0.345, "#1d302a"], [0.365, "#ffffff"], [0.41, "#ffffff"],
    [0.44, "#4d625a"], [0.5, "#80948c"], [0.56, "#4d625a"], [0.6, "#f5a81f"], [0.625, "#fff3d6"], [0.65, "#1d302a"], [0.685, "#4a5e57"], [0.73, "#ccd6d2"],
    [0.82, "#f4f7f6"], [0.9, "#ffffff"], [0.96, "#eef2f0"], [1, "#dfe6e3"],
  ];
  for (const [at, color] of bands) around.addColorStop(at, color);
  g.fillStyle = around;
  g.fillRect(0, 0, 1024, 256);
  const floor = g.createLinearGradient(0, 150, 0, 256);
  floor.addColorStop(0, "rgba(20,45,38,0)");
  floor.addColorStop(1, "rgba(20,45,38,0.85)");
  g.fillStyle = floor;
  g.fillRect(0, 150, 1024, 106);

  const room = new Scene(), walls = new CanvasTexture(c);
  walls.colorSpace = SRGBColorSpace;
  const wall = new Mesh(new CylinderGeometry(10, 10, 22, 64, 1, true), new MeshBasicMaterial({ map: walls, side: BackSide }));
  wall.material.color.setScalar(1.02);
  const ceiling = new Mesh(new CircleGeometry(10, 48), new MeshBasicMaterial({ color: "#93a69e" }));
  ceiling.position.y = 11;
  ceiling.rotation.x = Math.PI / 2;
  const ground = new Mesh(new CircleGeometry(10, 48), new MeshBasicMaterial({ color: "#2c463e" }));
  ground.position.y = -11;
  ground.rotation.x = -Math.PI / 2;
  room.add(wall, ceiling, ground);
  const maker = new PMREMGenerator(renderer);
  const map = maker.fromScene(room, 0.015).texture;
  maker.dispose();
  walls.dispose();
  for (const m of [wall, ceiling, ground]) { m.geometry.dispose(); m.material.dispose(); }
  return map;
}

/** Fine rings left by the spinning lathe. */
function brushed() {
  const c = document.createElement("canvas");
  c.width = 4;
  c.height = 256;
  const g = c.getContext("2d")!;
  for (let y = 0; y < 256; y++) {
    const v = 185 + Math.random() * 60;
    g.fillStyle = `rgb(${v},${v},${v})`;
    g.fillRect(0, y, 4, 1);
  }
  const t = new CanvasTexture(c);
  t.wrapS = t.wrapT = RepeatWrapping;
  return t;
}

const lathe = (points: [number, number][]) => new LatheGeometry(points.map(([x, y]) => new Vector2(x, y)), 128);

/** An open bowl with a rounded base and a rolled rim. */
const bowl = (r: number, h: number) => lathe([
  [0, 1], [r - 12, 1], [r - 6, 2], [r - 2.5, 4.5], [r - 0.6, 8.5], [r, 14], [r, h - 11], [r + 0.5, h - 9], [r + 3, h - 7.5], [r + 4, h - 5],
  [r + 3.5, h - 2.5], [r + 1, h - 1], [r - 2, h - 1.5], [r - 4, h - 4], [r - 5, h - 9], [r - 5, 14], [r - 14, 6], [0, 6],
]);
const lidShape = (r: number) => lathe([
  [r + 4, 0], [r + 6, 1.5], [r + 6, LID - 7], [r + 5, LID - 3.5], [r + 1, LID - 0.8], [r - 6, LID], [r - 14, LID - 1.5], [r - 20, LID],
  [r * 0.6, LID + 6], [r * 0.3, LID + 9], [0, LID + 10],
]);
const footShape = (r: number) => lathe([[r - 8, 0], [r + 3, 0], [r + 7, -2], [r + 8, -5], [r + 6, -FOOT], [r - 6, -FOOT - 1], [0, -FOOT - 1]]);

type TierModel = { group: Group; steel: Mesh; food: Group; y: Spring; r: number; h: number };

export function mountTiffin(root: HTMLElement, stack: HTMLElement, first: TiffinState) {
  const renderer = new WebGLRenderer({ antialias: true, alpha: true, powerPreference: "low-power" });
  renderer.toneMapping = NeutralToneMapping;
  renderer.setPixelRatio(Math.min(window.devicePixelRatio, 2));
  const canvas = renderer.domElement;
  canvas.setAttribute("aria-hidden", "true");
  root.prepend(canvas);

  const scene = new Scene();
  scene.environment = studio(renderer);
  const camera = new PerspectiveCamera(30, 1, 100, 4000);
  const body = new Group();
  scene.add(body, new HemisphereLight("#ffffff", "#9db5aa", 0.95)); // for the paint and food; steel only reflects

  const rings = brushed();
  const steel = new MeshPhysicalMaterial({ color: "#e6eaea", metalness: 1, roughness: 0.24, roughnessMap: rings, bumpMap: rings, bumpScale: 0.06 });
  const bright = new MeshStandardMaterial({ color: "#eef0f0", metalness: 1, roughness: 0.16 });
  const pink = new MeshPhysicalMaterial({ color: "#c4155c", roughness: 0.35, clearcoat: 1, clearcoatRoughness: 0.12 });
  const amber = new MeshPhysicalMaterial({ color: "#f5a81f", roughness: 0.35, clearcoat: 1, clearcoatRoughness: 0.12 });
  const curry = new MeshPhysicalMaterial({ color: "#e8801a", roughness: 0.45, clearcoat: 0.6, clearcoatRoughness: 0.3 });
  const leaf = new MeshStandardMaterial({ color: "#3f7d2c", roughness: 0.7 });

  const paintCanvas = document.createElement("canvas");
  paintCanvas.width = 2048;
  paintCanvas.height = 64;
  const paintMap = new CanvasTexture(paintCanvas);
  paintMap.colorSpace = SRGBColorSpace;
  paintMap.anisotropy = 8;
  const paint = new MeshPhysicalMaterial({ map: paintMap, transparent: true, roughness: 0.4 });

  const part = (material: Mesh["material"], parent = body) => {
    const m = new Mesh<BufferGeometry>(undefined, material);
    parent.add(m);
    return m;
  };
  const lid = new Group(), handle = new Group();
  body.add(lid, handle);
  const lidMesh = part(steel, lid), lettering = part(paint, lid), knob = part(amber, lid);
  const foot = part(steel), arch = part(bright, handle), grip = part(pink, handle);
  const straps = [part(bright), part(bright)], bolts = [part(bright), part(bright)];

  const tiers = new Map<HTMLElement, TierModel>();
  const calm = window.matchMedia("(prefers-reduced-motion: reduce)");
  let state = first;
  let r = 0, painted = "", total = 0, visible = true, frame = 0, last = 0, clock = 0;
  let drag: { id: number; x: number; from: number } | null = null, look = 0;
  const pile = spring(0), lift = spring(0), lidTilt = spring(0), base = spring(0), turn = spring(0), sway = spring(0);

  const swap = (m: Mesh, g: BufferGeometry) => { m.geometry.dispose(); m.geometry = g; };

  /** Rebuilds the parts whose size depends on the panel's width. */
  function shape(radius: number) {
    r = radius;
    swap(lidMesh, lidShape(r));
    swap(lettering, new CylinderGeometry(r + 6.4, r + 6.4, 22, 128, 1, true, Math.PI));
    lettering.position.y = LID / 2 - 2;
    swap(knob, new SphereGeometry(9, 32, 16));
    knob.position.y = LID + 14;
    swap(foot, footShape(r));
    const x = r + 11;
    const path = [[-x, 0], [-x, 26], [-x + 6, 46], [-x + 26, 60], [-46, 64], [46, 64], [x - 26, 60], [x - 6, 46], [x, 26], [x, 0]];
    swap(arch, new TubeGeometry(new CatmullRomCurve3(path.map(([a, b]) => new Vector3(a, b, 0)), false, "catmullrom", 0.3), 90, 4.2, 14));
    swap(grip, new CylinderGeometry(8.5, 8.5, 84, 32));
    grip.rotation.z = Math.PI / 2;
    grip.position.y = 64;
    straps.forEach((s, i) => { swap(s, new BoxGeometry(5, 1, 20)); s.position.x = i ? x : -x; });
    bolts.forEach((b, i) => { swap(b, new CylinderGeometry(8, 8, 9, 24)); b.rotation.z = Math.PI / 2; b.position.x = i ? x + 1 : -x - 1; });
    painted = "";
  }

  /** Paints the city code and count on the lid, the way dabbawalas mark theirs. */
  function letter() {
    const words = `${state.code}|${state.count}|${r}`;
    if (words === painted) return;
    painted = words;
    const g = paintCanvas.getContext("2d")!, perPixel = 2048 / (2 * Math.PI * (r + 6.4));
    const family = getComputedStyle(root).getPropertyValue("--font-display") || "serif";
    g.clearRect(0, 0, 2048, 64);
    g.font = `${17 * perPixel}px ${family}`;
    g.textBaseline = "middle";
    g.textAlign = "center";
    for (const middle of [0, 1024, 2048]) {
      g.fillStyle = "#a50f4a";
      g.fillText(state.code, middle - r * 0.62 * perPixel, 33);
      g.fillText(state.count, middle + r * 0.62 * perPixel, 33);
      g.fillStyle = "#e8930c";
      g.beginPath();
      g.arc(middle, 32, 4.5 * perPixel, 0, 7);
      g.fill();
    }
    paintMap.needsUpdate = true;
  }

  function tierModel(): TierModel {
    const group = new Group(), food = new Group();
    const mesh = part(steel, group);
    part(curry, food);
    for (let i = 0; i < 9; i++) part(leaf, food);
    group.add(food);
    body.add(group);
    return { group, steel: mesh, food, y: spring(0), r: 0, h: 0 };
  }
  function resizeTier(t: TierModel, h: number) {
    t.r = r;
    t.h = h;
    swap(t.steel, bowl(r, h));
    const [surface, ...leaves] = t.food.children as Mesh[];
    swap(surface!, new CircleGeometry(r - 5, 64));
    surface!.rotation.x = -Math.PI / 2;
    t.food.position.y = h - 13;
    leaves.forEach((l, i) => {
      swap(l, new SphereGeometry(3.4, 10, 6));
      const angle = i * 2.4, away = r * 0.82 * Math.sqrt((i + 0.6) / 9);
      l.position.set(Math.cos(angle) * away, 0.5, Math.sin(angle) * away);
      l.scale.set(1.5, 0.35, 0.8);
      l.rotation.y = angle;
    });
  }
  function drop(t: TierModel) {
    t.group.traverse((o) => { if (o instanceof Mesh) o.geometry.dispose(); });
    t.group.removeFromParent();
  }

  const goals = new Map<HTMLElement, number>();
  let started = false, layout = "";
  /** Reads the page's layout and moves the model to match it. */
  function sync() {
    const width = canvas.clientWidth, height = canvas.clientHeight, top = stack.offsetTop - canvas.offsetTop;
    if (!width || !visible) return;
    const size = renderer.getSize(new Vector2());
    if (size.x !== width || size.y !== height) renderer.setSize(width, height, false);
    const radius = Math.round(stack.offsetWidth / 2);
    if (radius !== r) shape(radius);

    const middle = -(height / 2 - top) / SLOPE;
    const away = Math.max(1150, height * 4); // further back for a tall stack, so it does not taper
    camera.aspect = width / height;
    camera.fov = (2 * Math.atan(height / 2 / away) * 180) / Math.PI;
    camera.position.set(0, middle + away * Math.sin(TILT), r + away * SLOPE);
    camera.lookAt(0, middle, r);
    camera.far = away * 2;
    camera.updateProjectionMatrix();

    const rows = [...stack.children] as HTMLElement[];
    total = stack.offsetHeight / SLOPE;
    for (const [row, t] of tiers) if (!rows.includes(row)) { drop(t); tiers.delete(row); goals.delete(row); }
    for (const row of rows) {
      const h = row.offsetHeight / SLOPE + 3, goal = -(row.offsetTop + row.offsetHeight) / SLOPE;
      let t = tiers.get(row);
      if (!t) {
        tiers.set(row, (t = tierModel()));
        // A new dish drops in. Once ordered, the same dishes stay put while the lid closes.
        t.y.at = started && !state.sealed && !calm.matches ? goal + DROP : goal;
      }
      if (t.r !== r || t.h !== h) resizeTier(t, h);
      // Only the top tier is open. New dishes go on top, so that is the last one.
      t.food.visible = row === rows.at(-1) && !row.classList.contains("hollow");
      goals.set(row, goal);
    }
    letter();
    // The chat re-renders this for every word it streams. Draw only if something changed.
    const now = [width, height, top, JSON.stringify(state), ...[...tiers.values()].map((t) => t.h), ...goals.values()].join();
    if (now === layout) return;
    layout = now;
    if (!started) {
      started = true;
      settle();
    }
    wake();
  }

  /** Jumps to the final pose, with no movement. */
  function settle() {
    for (let i = 0; i < 400 && step(1 / 60); i++);
  }

  function step(dt: number) {
    let busy = false, topOfPile = 0;
    for (const [row, t] of tiers) {
      const goal = goals.get(row)!;
      busy = pull(t.y, goal, dt, 210, 20) || busy;
      topOfPile = Math.max(topOfPile, t.y.at + t.h - 3);
    }
    const open = !state.sealed;
    busy = pull(pile, topOfPile, dt, 260, 24) || busy;
    busy = pull(lift, open ? LIFT : 0, dt, 190, 17) || busy;
    busy = pull(lidTilt, open ? -0.15 : 0, dt, 150, 17, 0.001) || busy;
    busy = pull(base, -total, dt) || busy;
    if (!drag) busy = pull(turn, look, dt, 60, 10, 0.001) || busy;
    const rolling = state.moving && !calm.matches;
    clock += dt;
    busy = pull(sway, rolling ? Math.sin(clock * 2.6) * 0.035 : 0, dt, 60, 9, 0.0005) || busy;
    return busy || rolling || drag !== null;
  }

  function draw() {
    for (const [row, t] of tiers) {
      const goal = goals.get(row)!, off = (goal - t.y.at) * SLOPE;
      t.group.position.y = t.y.at;
      row.style.transform = Math.abs(off) > 0.1 ? `translateY(${off.toFixed(1)}px)` : "";
      row.style.opacity = Math.abs(off) > 2 ? String(Math.max(0, 1 - Math.abs(off) / (DROP * SLOPE))) : "";
    }
    lid.position.y = pile.at + lift.at;
    lid.rotation.x = lidTilt.at;
    foot.position.y = base.at;
    const top = pile.at + LID - 8, length = top - base.at + FOOT;
    straps.forEach((s) => { s.scale.y = length; s.position.y = top - length / 2; });
    bolts.forEach((b) => { b.position.y = top; });
    handle.position.y = top;
    body.rotation.y = turn.at;
    // It hangs from the handle, so it swings around the grip.
    const pivot = top + 64;
    body.rotation.z = sway.at;
    body.position.set(Math.sin(sway.at) * pivot, pivot - Math.cos(sway.at) * pivot, 0);
    stack.style.transformOrigin = `50% ${-pivot * SLOPE}px`;
    stack.style.transform = sway.at ? `rotate(${(-sway.at).toFixed(4)}rad)` : "";
    renderer.render(scene, camera);
  }

  function tick(now: number) {
    frame = 0;
    let left = Math.min((now - last) / 1000, 0.05), busy = false;
    last = now;
    for (; left > 0; left -= 1 / 120) busy = step(Math.min(left, 1 / 120));
    if (calm.matches) { settle(); busy = drag !== null; }
    draw();
    if (busy && visible) frame = requestAnimationFrame(tick);
  }
  /** Draws until everything is still, then stops, so an idle page costs nothing. */
  function wake() {
    if (frame || !visible) return;
    last = performance.now() - 16;
    frame = requestAnimationFrame(tick);
  }

  const events = new AbortController(), on = { signal: events.signal };
  root.addEventListener("pointerdown", (e) => {
    if ((e.target as Element).closest("button")) return;
    drag = { id: e.pointerId, x: e.clientX, from: turn.at };
    root.setPointerCapture(e.pointerId);
    wake();
  }, on);
  root.addEventListener("pointermove", (e) => {
    if (drag?.id === e.pointerId) {
      const next = drag.from + (e.clientX - drag.x) / 110;
      turn.speed = (next - turn.at) * 30;
      turn.at = next;
    } else if (e.pointerType === "mouse" && !calm.matches) {
      const box = root.getBoundingClientRect();
      look = ((e.clientX - box.left) / box.width - 0.5) * 0.3;
    }
    wake();
  }, on);
  const release = () => {
    if (!drag) return;
    drag = null;
    // Unwind to the nearest front, not all the way back.
    turn.at -= Math.round(turn.at / Math.PI) * Math.PI;
    turn.speed = Math.max(-9, Math.min(9, turn.speed));
    wake();
  };
  root.addEventListener("pointerup", release, on);
  root.addEventListener("pointercancel", release, on);
  root.addEventListener("pointerleave", () => { look = 0; wake(); }, on);
  canvas.addEventListener("webglcontextlost", () => dispose(), on);

  const sizes = new ResizeObserver(sync);
  sizes.observe(root);
  sizes.observe(stack);
  const sight = new IntersectionObserver(([entry]) => { visible = entry!.isIntersecting; layout = ""; sync(); });
  sight.observe(root);

  function dispose() {
    cancelAnimationFrame(frame);
    visible = false;
    events.abort();
    sizes.disconnect();
    sight.disconnect();
    for (const [row, t] of tiers) { row.style.transform = row.style.opacity = ""; drop(t); }
    tiers.clear();
    stack.style.transform = "";
    body.traverse((o) => { if (o instanceof Mesh) o.geometry.dispose(); });
    for (const m of [steel, bright, pink, amber, curry, leaf, paint, paintMap, rings, scene.environment!]) m.dispose();
    renderer.dispose();
    canvas.remove();
    delete root.dataset.solid;
  }

  root.dataset.solid = ""; // not a class, because React rewrites those
  sync();
  draw();
  // The lid is painted again once the display font has arrived.
  document.fonts.ready.then(() => { painted = layout = ""; sync(); });

  return {
    update(next: TiffinState) { state = next; sync(); },
    dispose,
  };
}
