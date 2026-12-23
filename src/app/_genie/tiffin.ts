import {
  BackSide, BoxGeometry, CanvasTexture, CatmullRomCurve3, CircleGeometry, CylinderGeometry, DoubleSide, Group, HemisphereLight, LatheGeometry,
  Mesh, MeshBasicMaterial, MeshPhysicalMaterial, MeshStandardMaterial, NeutralToneMapping, PerspectiveCamera, PMREMGenerator, RepeatWrapping,
  Scene, SphereGeometry, Sprite, SpriteMaterial, SRGBColorSpace, TorusGeometry, TubeGeometry, Vector2, Vector3, WebGLRenderer, type BufferGeometry,
} from "three";
import type { OrderOutput } from "@/core/schemas";

// The steel tiffin. The page decides the layout: one tier is modelled for each
// `.tier` element, at its exact position and height. The words in that element are
// engraved on the steel and its buttons become studs. The real elements stay on
// top, invisible, so clicks, the keyboard and screen readers work as usual.
//
// One unit here is one CSS pixel at the front of the steel, and y = 0 is the top
// of the stack.

/** `open` while choosing dishes, `closed` for show, or how far an order has got. */
export type Stage = "open" | "closed" | OrderOutput["status"];
/**
 * A new `id` is a different tiffin, so the old one leaves and this one arrives.
 * `peek` is for phones, where only the lid shows until it is tapped: the lid is
 * shut, the handle is folded away, and we look at it straight on.
 */
export type TiffinState = { id: string; code: string; count: string; stage: Stage; peek: boolean };

const TILT = 0.24, PEEK_TILT = 0.06; // how far we look down on it, in radians
const LID = 27; // taller when words are engraved on it
const LIFT = 20;
const DROP = 44;
const FOOT = 9;
const GRIP = 64;
const SLOPE = Math.cos(TILT);
const INK = "rgba(14,38,32,0.94)", GLINT = "rgba(255,255,255,0.8)";
/** The knob on the lid is also a status light. */
const LIGHT: Record<Stage, string> = {
  open: "#f5a81f", closed: "#f5a81f", PLACED: "#f5a81f", ACCEPTED: "#2f9e4f", PREPARING: "#f0592a", OUT_FOR_DELIVERY: "#f5a81f", DELIVERED: "#2f9e4f", CANCELLED: "#7b8782",
};
const isOpen = (s: Stage) => s === "open" || s === "DELIVERED";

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
const lidShape = (r: number, LID: number) => lathe([
  [r + 4, 0], [r + 6, 1.5], [r + 6, LID - 7], [r + 5, LID - 3.5], [r + 1, LID - 0.8], [r - 6, LID], [r - 14, LID - 1.5], [r - 20, LID],
  [r * 0.6, LID + 6], [r * 0.3, LID + 9], [0, LID + 10],
]);
const footShape = (r: number) => lathe([[r - 8, 0], [r + 3, 0], [r + 7, -2], [r + 8, -5], [r + 6, -FOOT], [r - 6, -FOOT - 1], [0, -FOOT - 1]]);

/** A soft round puff. */
function puff() {
  const c = document.createElement("canvas");
  c.width = c.height = 64;
  const g = c.getContext("2d")!, fade = g.createRadialGradient(32, 32, 0, 32, 32, 32);
  fade.addColorStop(0, "rgba(255,255,255,0.9)");
  fade.addColorStop(0.5, "rgba(255,255,255,0.35)");
  fade.addColorStop(1, "rgba(255,255,255,0)");
  g.fillStyle = fade;
  g.fillRect(0, 0, 64, 64);
  return new CanvasTexture(c);
}

/** Cuts the words of a tier into a transparent band that wraps around the steel. */
function engrave(row: HTMLElement) {
  const c = document.createElement("canvas"), k = Math.min(window.devicePixelRatio, 2) * 1.5;
  c.width = Math.round(row.offsetWidth * k);
  c.height = Math.round(row.offsetHeight * k);
  const g = c.getContext("2d")!, box = row.getBoundingClientRect();
  g.scale(k, k);

  // A shallow tray that the two studs and the number sit in.
  const tray = row.querySelector<HTMLElement>(".quantity"), ends = tray && [...tray.querySelectorAll("button")].map((b) => ({ x: b.offsetLeft, y: b.offsetTop, w: b.offsetWidth }));
  if (ends?.length === 2) {
    const [a, b] = ends as [typeof ends[0], typeof ends[0]], y = a.y - 4, h = a.w + 8;
    const cut = () => { g.beginPath(); g.roundRect(a.x - 4, y, b.x + b.w - a.x + 8, h, h / 2); };
    const depth = g.createLinearGradient(0, y, 0, y + h);
    depth.addColorStop(0, "rgba(14,38,32,0.42)");
    depth.addColorStop(0.45, "rgba(14,38,32,0.16)");
    depth.addColorStop(1, "rgba(14,38,32,0.05)");
    g.strokeStyle = GLINT;
    g.lineWidth = 1.5;
    g.translate(0, 1.2);
    cut();
    g.stroke();
    g.translate(0, -1.2);
    cut();
    g.fillStyle = depth;
    g.fill();
  }

  // How far an order has got, as strips of enamel.
  for (const strip of row.querySelectorAll("u")) {
    const at = strip.getBoundingClientRect();
    g.fillStyle = getComputedStyle(strip).backgroundColor;
    g.beginPath();
    g.roundRect(at.left - box.left, at.top - box.top, at.width, at.height, at.height / 2);
    g.fill();
  }

  // Every word goes where the browser put it, so the lines break the same way.
  const texts = document.createTreeWalker(row, NodeFilter.SHOW_TEXT), range = document.createRange();
  for (let node = texts.nextNode(); node; node = texts.nextNode()) {
    const parent = node.parentElement!;
    if (parent.closest("button")) continue;
    const style = getComputedStyle(parent);
    g.font = `${style.fontWeight} ${style.fontSize} ${style.fontFamily}`;
    for (const word of node.nodeValue!.matchAll(/\S+/g)) {
      range.setStart(node, word.index);
      range.setEnd(node, word.index + word[0].length);
      const at = range.getBoundingClientRect(), m = g.measureText(word[0]);
      const x = at.left - box.left, y = at.top - box.top + (at.height + m.fontBoundingBoxAscent - m.fontBoundingBoxDescent) / 2;
      // Light catches the lower edge of a cut, and that is what makes it look cut.
      g.fillStyle = GLINT;
      g.fillText(word[0], x + 0.4, y + 1.3);
      g.fillStyle = INK;
      g.fillText(word[0], x, y);
    }
  }
  const map = new CanvasTexture(c);
  map.colorSpace = SRGBColorSpace;
  map.anisotropy = 8;
  return map;
}

type Stud = { button: HTMLButtonElement; group: Group; cap: Group; dome: Mesh; angle: number; x: number; dip: Spring };
type TierModel = { group: Group; steel: Mesh; label: Mesh<BufferGeometry, MeshStandardMaterial>; food: Group; studs: Stud[]; words: string; y: Spring; r: number; h: number };

export function mountTiffin(root: HTMLElement, stack: HTMLElement, plate: HTMLElement, first: TiffinState) {
  const renderer = new WebGLRenderer({ antialias: true, alpha: true, powerPreference: "low-power" });
  renderer.toneMapping = NeutralToneMapping;
  renderer.setPixelRatio(Math.min(window.devicePixelRatio, 2));
  const canvas = renderer.domElement;
  canvas.setAttribute("aria-hidden", "true");
  root.prepend(canvas);

  const scene = new Scene();
  scene.environment = studio(renderer);
  const camera = new PerspectiveCamera(30, 1, 100, 4000);
  const body = new Group(), air = new Group();
  scene.add(body, air, new HemisphereLight("#ffffff", "#9db5aa", 0.95)); // for the paint and food; steel only reflects

  const rings = brushed(), soft = puff();
  const enamel = (color: string) => new MeshPhysicalMaterial({ color, roughness: 0.35, clearcoat: 1, clearcoatRoughness: 0.12 });
  const steel = new MeshPhysicalMaterial({ color: "#e6eaea", metalness: 1, roughness: 0.24, roughnessMap: rings, bumpMap: rings, bumpScale: 0.06 });
  const bright = new MeshStandardMaterial({ color: "#eef0f0", metalness: 1, roughness: 0.16 });
  const pink = enamel("#c4155c"), light = enamel(LIGHT.open);
  const stud = enamel("#12443a"), studLit = enamel("#23806b"), studOff = enamel("#71877e");
  const curry = new MeshPhysicalMaterial({ color: "#e8801a", roughness: 0.45, clearcoat: 0.6, clearcoatRoughness: 0.3 });
  const leaf = new MeshStandardMaterial({ color: "#3f7d2c", roughness: 0.7 });
  const flat = (color: string) => new MeshBasicMaterial({ color, side: DoubleSide, toneMapped: false });
  const flame = flat("#f7a823"), core = flat("#fff0b8"), road = flat("#6f9583"), petals = [flat("#f5a81f"), flat("#e0246f"), flat("#fafcf4")];

  const paintCanvas = document.createElement("canvas");
  paintCanvas.width = 2048;
  paintCanvas.height = 64;
  const paintMap = new CanvasTexture(paintCanvas);
  paintMap.colorSpace = SRGBColorSpace;
  paintMap.anisotropy = 8;
  const paint = new MeshPhysicalMaterial({ map: paintMap, transparent: true, roughness: 0.4 });

  const part = (material: Mesh["material"], parent = body, geometry?: BufferGeometry) => {
    const m = new Mesh<BufferGeometry>(geometry, material);
    parent.add(m);
    return m;
  };
  const lid = new Group(), handle = new Group();
  body.add(lid, handle);
  const lidMesh = part(steel, lid), lettering = part(paint, lid), knob = part(light, lid);
  const engraved = new Mesh<BufferGeometry, MeshStandardMaterial>(undefined, new MeshStandardMaterial({ transparent: true, roughness: 0.6, depthWrite: false }));
  lid.add(engraved);
  const foot = part(steel), arch = part(bright, handle), grip = part(pink, handle);
  const straps = [part(bright), part(bright)], bolts = [part(bright), part(bright)];

  // Shared by every stud: a domed cap in a steel ring, with a raised minus or plus.
  const capShape = lathe([[14.6, -4], [14.6, 0], [14, 1.8], [11, 4.4], [6, 6], [0, 6.5]]), ringShape = new TorusGeometry(15.4, 1.5, 12, 40), barShape = new BoxGeometry(11, 2.6, 2);
  const flameShape = lathe([[0, 0], [3.6, 2], [5, 6], [4, 11], [1.8, 17], [0, 22]]), dashShape = new BoxGeometry(30, 2.5, 5), petalShape = new CircleGeometry(3.6, 7);

  const flames = Array.from({ length: 11 }, (_, i) => {
    const m = part(flame, air, flameShape), inner = new Mesh(flameShape, core);
    inner.scale.setScalar(0.5);
    inner.position.z = 4;
    m.add(inner);
    return { m, angle: (i / 10 - 0.5) * 2.5, seed: i * 1.7 };
  });
  const dashes = Array.from({ length: 6 }, () => part(road, air, dashShape));
  const steam = Array.from({ length: 16 }, () => {
    const s = new Sprite(new SpriteMaterial({ map: soft, transparent: true, depthWrite: false, opacity: 0 }));
    s.visible = false;
    air.add(s);
    return { s, age: 9, life: 1, drift: 0, x: 0, y: 0 };
  });
  const confetti = Array.from({ length: 34 }, (_, i) => {
    const m = part(petals[i % 3]!, air, petalShape);
    m.visible = false;
    return { m, age: 9, v: new Vector3(), spin: 0 };
  });

  const tiers = new Map<HTMLElement, TierModel>(), goals = new Map<HTMLElement, number>();
  const calm = window.matchMedia("(prefers-reduced-motion: reduce)");
  let state = first, r = 0, tall = LID, painted = "", carved = "", total = 0, layout = "";
  let view = { width: 1, height: 1, top: 0 }, pop = 0, sinceReveal = 99;
  let started = false, swapped = false, visible = true, fonts = false;
  let frame = 0, last = 0, clock = 0, sinceStage = 99, nextPuff = 0, clunk = false;
  let drag: { id: number; x: number; from: number } | null = null, look = 0;
  let hovered: Element | null = null, pressed: Element | null = null;
  const pile = spring(0), lift = spring(0), lidTilt = spring(0), base = spring(0), turn = spring(0), lean = spring(0);
  const bow = spring(0), hop = spring(0), slide = spring(0), cook = spring(0), ride = spring(0);

  const swap = (m: Mesh, g: BufferGeometry) => { m.geometry.dispose(); m.geometry = g; };

  /** Rebuilds the parts whose size depends on the panel's width. */
  function shape(radius: number) {
    r = radius;
    swap(lidMesh, lidShape(r, tall));
    swap(lettering, new CylinderGeometry(r + 6.4, r + 6.4, 22, 128, 1, true, Math.PI));
    lettering.position.y = LID / 2 - 2;
    swap(knob, new SphereGeometry(9, 32, 16));
    knob.position.y = tall + 14;
    swap(foot, footShape(r));
    const x = r + 11;
    const path = [[-x, 0], [-x, 26], [-x + 6, 46], [-x + 26, 60], [-46, GRIP], [46, GRIP], [x - 26, 60], [x - 6, 46], [x, 26], [x, 0]];
    swap(arch, new TubeGeometry(new CatmullRomCurve3(path.map(([a, b]) => new Vector3(a, b, 0)), false, "catmullrom", 0.3), 90, 4.2, 14));
    swap(grip, new CylinderGeometry(8.5, 8.5, 84, 32));
    grip.rotation.z = Math.PI / 2;
    grip.position.y = GRIP;
    straps.forEach((s, i) => { swap(s, new BoxGeometry(5, 1, 20)); s.position.x = i ? x : -x; });
    bolts.forEach((b, i) => { swap(b, new CylinderGeometry(8, 8, 9, 24)); b.rotation.z = Math.PI / 2; b.position.x = i ? x + 1 : -x - 1; });
    painted = carved = "";
  }

  /** Engraves the lid, when the page has put words on it. */
  function carve() {
    lettering.visible = !plate.offsetHeight;
    engraved.visible = !lettering.visible;
    const words = `${plate.innerHTML}|${plate.offsetWidth}|${plate.offsetHeight}|${r}|${fonts}`;
    if (lettering.visible || words === carved) return;
    carved = words;
    const w = plate.offsetWidth, h = plate.offsetHeight / SLOPE, round = r + 6.6;
    engraved.material.map?.dispose();
    engraved.material.map = engrave(plate);
    engraved.material.needsUpdate = true;
    swap(engraved, new CylinderGeometry(round, round, h, 48, 1, true, -w / round / 2, w / round));
    engraved.position.y = h / 2;
  }

  /** Paints the city code and count on the lid, the way dabbawalas mark theirs. */
  function letter() {
    const words = `${state.code}|${state.count}|${r}|${fonts}`;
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
    const label = new Mesh<BufferGeometry, MeshStandardMaterial>(undefined, new MeshStandardMaterial({ transparent: true, roughness: 0.6, depthWrite: false }));
    part(curry, food);
    for (let i = 0; i < 9; i++) part(leaf, food);
    group.add(food, label);
    body.add(group);
    return { group, steel: mesh, label, food, studs: [], words: "", y: spring(0), r: 0, h: 0 };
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
  /** Engraves the words of a tier, and sets a stud into the steel for each button. */
  function dress(t: TierModel, row: HTMLElement) {
    const buttons = [...row.querySelectorAll("button")], w = row.offsetWidth, h = row.offsetHeight / SLOPE;
    const words = [row.textContent, w, h, r, fonts].join("|");
    if (words !== t.words) {
      t.words = words;
      t.label.material.map?.dispose();
      t.label.material.map = engrave(row);
      t.label.material.needsUpdate = true;
      swap(t.label, new CylinderGeometry(r + 0.6, r + 0.6, h, 48, 1, true, -w / r / 2, w / r));
      t.label.position.y = h / 2;
      t.studs.forEach((s) => s.group.removeFromParent());
      t.studs = buttons.map((button, i) => {
        const group = new Group(), cap = new Group();
        const dome = part(stud, cap, capShape);
        dome.rotation.x = Math.PI / 2;
        part(bright, group, ringShape);
        for (let n = 0; n <= i; n++) {
          const bar = part(petals[2]!, cap, barShape);
          bar.position.z = 6.6;
          bar.rotation.z = n * Math.PI / 2;
        }
        group.add(cap);
        const at = button.getBoundingClientRect(), box = row.getBoundingClientRect();
        const x = at.left + at.width / 2 - box.left - w / 2 - offset(button)[0], y = box.bottom - at.top - at.height / 2 + offset(button)[1], angle = x / r;
        group.position.set(Math.sin(angle) * r, y / SLOPE, Math.cos(angle) * r);
        group.rotation.y = angle;
        t.group.add(group);
        return { button, group, cap, dome, angle, x, dip: t.studs[i]?.dip ?? spring(0) };
      });
    }
  }
  /** How far draw() has moved a button from where the page put it. */
  const offset = (b: HTMLElement) => (b.style.translate || "0px 0px").split(" ").map(parseFloat).concat(0) as [number, number];

  function drop(t: TierModel) {
    for (const m of [t.steel, t.label, ...(t.food.children as Mesh[])]) m.geometry.dispose();
    t.label.material.map?.dispose();
    t.label.material.dispose();
    t.studs.forEach((s) => { s.button.style.translate = ""; });
    t.group.removeFromParent();
  }

  /** Reads the page's layout and moves the model to match it. */
  function sync() {
    const width = canvas.clientWidth, height = canvas.clientHeight, top = stack.offsetTop - canvas.offsetTop;
    if (!width || !visible) return;
    const size = renderer.getSize(new Vector2());
    if (size.x !== width || size.y !== height) renderer.setSize(width, height, false);
    const radius = Math.round(stack.offsetWidth / 2), lidHeight = Math.max(LID, plate.offsetHeight / SLOPE);
    if (radius !== r || lidHeight !== tall) {
      tall = lidHeight;
      shape(radius);
    }
    view = { width, height, top };

    const rows = [...stack.children] as HTMLElement[];
    total = stack.offsetHeight / SLOPE;
    for (const [row, t] of tiers) if (!rows.includes(row)) { drop(t); tiers.delete(row); goals.delete(row); }
    for (const row of rows) {
      const h = row.offsetHeight / SLOPE + 3, goal = -(row.offsetTop + row.offsetHeight) / SLOPE;
      let t = tiers.get(row);
      if (!t) {
        tiers.set(row, (t = tierModel()));
        // A new dish drops in. Once ordered, the same dishes stay put while the lid closes.
        t.y.at = started && !swapped && state.stage === "open" && !calm.matches ? goal + DROP : goal;
      }
      if (t.r !== r || t.h !== h) resizeTier(t, h);
      dress(t, row);
      // Only the top tier is open. New dishes go on top, so that is the last one.
      t.food.visible = row === rows.at(-1) && !row.classList.contains("hollow");
      goals.set(row, goal);
    }
    letter();
    carve();
    light.color.set(LIGHT[state.stage]);
    steel.color.set(state.stage === "CANCELLED" ? "#98a5a1" : "#e6eaea");
    // The chat re-renders this for every word it streams. Draw only if something changed.
    const now = [width, height, top, carved, JSON.stringify(state), ...[...tiers.values()].map((t) => t.words + t.studs.map((s) => s.button.disabled)), ...goals.values()].join();
    if (now === layout) return;
    layout = now;
    if (!started || swapped) {
      settle();
      if (started && !calm.matches) slide.at = width;
      started = true;
      swapped = false;
    }
    wake();
  }

  /** Jumps to the final pose, with no movement. */
  function settle() {
    for (let i = 0; i < 600 && step(1 / 60); i++);
  }

  /** The moment an order changes status. Each one has its own move. */
  function enter(stage: Stage) {
    sinceStage = 0;
    if (calm.matches) return;
    if (stage === "PLACED") clunk = true;
    if (stage === "ACCEPTED") { hop.speed = 430; turn.at = -2 * Math.PI; }
    if (stage === "OUT_FOR_DELIVERY") hop.speed = 380;
    if (stage === "CANCELLED") hop.speed = -160;
    if (stage === "DELIVERED") {
      hop.speed = -300;
      lift.speed = 420;
      for (const c of confetti) {
        const angle = Math.random() * Math.PI * 2, out = 40 + Math.random() * 120;
        c.age = -Math.random() * 0.12;
        c.spin = 4 + Math.random() * 9;
        c.v.set(Math.cos(angle) * out, 190 + Math.random() * 170, Math.sin(angle) * out * 0.5 + 30);
        c.m.position.set(Math.cos(angle) * r * 0.5, pile.at + 4, Math.sin(angle) * r * 0.5);
      }
    }
  }

  /** Whether only the lid shows. Wider pages have room for the whole tiffin. */
  const peeking = () => state.peek && plate.offsetHeight > 0;

  function step(dt: number) {
    let busy = false, topOfPile = 0;
    for (const [row, t] of tiers) {
      busy = pull(t.y, goals.get(row)!, dt, 210, 20) || busy;
      topOfPile = Math.max(topOfPile, t.y.at + t.h - 3);
      for (const s of t.studs) busy = pull(s.dip, s.button === pressed && !s.button.disabled ? 1 : 0, dt, 700, 34, 0.01) || busy;
    }
    const { stage } = state, shut = peeking(), open = isOpen(stage) && !shut && pop <= 0;
    sinceReveal += dt;
    if (pop > 0) {
      busy = true;
      if ((pop -= dt) <= 0 && isOpen(stage)) lift.speed = 620; // off comes the lid
    }
    busy = pull(bow, shut ? 1 : 0, dt, 90, 15, 0.002) || busy;
    busy = pull(pile, topOfPile, dt, 260, 24) || busy;
    busy = pull(lift, open ? LIFT : 0, dt, 190, 17) || busy;
    busy = pull(lidTilt, open ? -0.15 : 0, dt, 150, 17, 0.001) || busy;
    busy = pull(base, -total, dt) || busy;
    if (!drag) busy = pull(turn, look, dt, 60, 10, 0.001) || busy;
    busy = pull(lean, stage === "CANCELLED" ? 0.07 : 0, dt, 90, 8, 0.001) || busy;
    busy = pull(slide, 0, dt, 130, 18) || busy;
    busy = pull(cook, stage === "PREPARING" ? 1 : 0, dt, 40, 11, 0.004) || busy;
    busy = pull(ride, stage === "OUT_FOR_DELIVERY" ? 1 : 0, dt, 40, 11, 0.004) || busy;
    if (clunk && lift.at < 1.5) {
      clunk = false;
      hop.speed = -230;
    }
    busy = pull(hop, 0, dt, 230, 13) || busy;

    clock += dt;
    sinceStage += dt;
    if (!calm.matches) busy = drift(dt) || busy;
    return busy;
  }

  /** Steam and petals. Returns whether any are in the air. */
  function drift(dt: number) {
    let any = false;
    const steaming = cook.at > 0.3 || (state.stage === "DELIVERED" && sinceStage < 4) || (state.stage === "open" && state.count !== "0" && pop <= 0 && sinceReveal < 1.8);
    if (steaming && started && !swapped && (nextPuff -= dt) < 0) {
      nextPuff = cook.at > 0.3 || sinceReveal < 1.8 ? 0.11 : 0.3;
      const p = steam.find((p) => p.age >= p.life);
      if (p) {
        const side = Math.random() < 0.5 ? -1 : 1, fromRim = cook.at > 0.3 && Math.random() < 0.6;
        Object.assign(p, { age: 0, life: 1.1 + Math.random() * 0.6, drift: fromRim ? side * 26 : (Math.random() - 0.5) * 22 });
        p.x = fromRim ? side * (r + 2) : (Math.random() - 0.5) * r;
        p.y = pile.at + (fromRim ? 4 : tall + lift.at);
      }
    }
    for (const p of steam) {
      const alive = (p.age += dt) < p.life, q = p.age / p.life;
      p.s.visible = alive;
      if (!alive) continue;
      any = true;
      p.s.position.set(p.x + p.drift * q, p.y + 78 * q, 10);
      p.s.scale.setScalar(22 + 44 * q);
      p.s.material.opacity = 0.8 * Math.min(1, q * 6) * (1 - q);
    }
    for (const c of confetti) {
      const alive = (c.age += dt) < 1.7;
      c.m.visible = alive && c.age > 0;
      if (!alive) continue;
      any = true;
      if (c.age < 0) continue;
      c.v.y -= 460 * dt;
      c.m.position.addScaledVector(c.v, dt);
      c.m.rotation.set(c.age * c.spin, c.age * c.spin * 0.7, c.spin);
      c.m.scale.setScalar(Math.min(1, (1.7 - c.age) * 3));
    }
    return any;
  }
  /** Waiting, cooking and riding go on for as long as the order does. */
  const restless = () => drag !== null || (!calm.matches && (state.stage === "PLACED" || cook.at > 0 || ride.at > 0));

  function draw() {
    const live = calm.matches ? 0 : 1, ground = base.at - FOOT;
    // The lid chatters in bursts, like a pot that keeps coming to the boil.
    const boil = live * cook.at * Math.max(0, Math.sin(clock * 2.4) + 0.35);
    const chatter = boil * Math.abs(Math.sin(clock * 21)) * 6;
    const swing = live * ride.at * Math.sin(clock * 2.8) * 0.055 + boil * Math.sin(clock * 33) * 0.006 + lean.at;
    const raise = Math.max(0, hop.at) + (1 - bow.at) * (cook.at * 22 + ride.at * 13) + ride.at * live * Math.sin(clock * 5.6) * 4;
    const squash = Math.min(0.12, Math.max(0, -hop.at) / 140);

    for (const t of tiers.values()) t.group.position.y = t.y.at;
    lid.position.y = pile.at + lift.at + chatter;
    lid.rotation.x = lidTilt.at;
    lid.rotation.z = boil * Math.sin(clock * 17) * 0.03;
    knob.scale.setScalar(1 + (state.stage === "PLACED" ? live * 0.22 * Math.max(0, Math.sin(clock * 4)) : 0));
    foot.position.y = base.at;
    const top = pile.at + tall - 8, length = top - base.at + FOOT;
    straps.forEach((s) => { s.scale.y = length; s.position.y = top - length / 2; });
    bolts.forEach((b) => { b.position.y = top; });
    handle.position.y = top;
    handle.rotation.x = -1.5 * bow.at; // folds back, behind the lid

    // It hangs from the handle, so it swings around the grip. A squash keeps the base where it is.
    const pivot = top + GRIP;
    body.rotation.set(0, turn.at, swing);
    body.scale.set(1 + squash * 0.4, 1 - squash, 1 + squash * 0.4);
    body.position.set(Math.sin(swing) * pivot + slide.at, pivot - Math.cos(swing) * pivot + raise + ground * squash, 0);

    for (const { m, angle, seed } of flames) {
      m.visible = cook.at > 0.02;
      const height = cook.at * (0.85 + live * 0.28 * Math.sin(clock * 13 + seed * 5) + live * 0.12 * Math.sin(clock * 29 + seed));
      m.position.set(Math.sin(angle) * r * 0.86 + slide.at, ground - 11, Math.cos(angle) * r * 0.86);
      m.scale.set(cook.at, Math.max(0.01, height), cook.at);
    }
    const reach = r + 34;
    dashes.forEach((d, i) => {
      const along = (((i / dashes.length) * 2 * reach - live * clock * 190) % (2 * reach) + 2 * reach) % (2 * reach) - reach;
      d.visible = ride.at > 0.02;
      d.position.set(along + slide.at, ground - 9, r * 0.75);
      d.scale.set(Math.max(0.01, ride.at * Math.min(1, (reach - Math.abs(along)) / 40)), ride.at, 1);
    });

    // The real buttons follow their studs, so a click always lands where it looks like it should.
    for (const t of tiers.values()) {
      for (const s of t.studs) {
        const angle = s.angle + turn.at, off = (goals.get(s.button.closest<HTMLElement>(".tier")!) ?? t.y.at) - t.y.at;
        s.cap.position.z = -s.dip.at * 4.5;
        s.dome.material = s.button.disabled ? studOff : s.button === hovered ? studLit : stud;
        const x = Math.sin(angle) * r - s.x + slide.at, y = off * SLOPE - r * (1 - Math.cos(angle)) * Math.sin(TILT);
        s.button.style.translate = `${x.toFixed(1)}px ${y.toFixed(1)}px`;
      }
    }
    aim();
    renderer.render(scene, camera);
  }

  /** Points the camera so that y = 0 at the front of the steel is always where the page has the top of the stack. */
  function aim() {
    const { width, height, top } = view, tilt = TILT + (PEEK_TILT - TILT) * bow.at;
    const middle = -(height / 2 - top) / Math.cos(tilt);
    const away = Math.max(1150, height * 4); // further back for a tall stack, so it does not taper
    camera.aspect = width / height;
    camera.fov = (2 * Math.atan(height / 2 / away) * 180) / Math.PI;
    camera.position.set(0, middle + away * Math.sin(tilt), r + away * Math.cos(tilt));
    camera.lookAt(0, middle, r);
    camera.far = away * 2;
    camera.updateProjectionMatrix();
  }

  /** Leaves a picture of the old tiffin that is carried off to the left. */
  function leave() {
    renderer.render(scene, camera);
    const { x, y } = renderer.getSize(new Vector2()), old = document.createElement("canvas");
    old.width = canvas.width;
    old.height = canvas.height;
    old.getContext("2d")!.drawImage(canvas, 0, 0);
    old.setAttribute("aria-hidden", "true");
    old.style.cssText = `width:${x}px;height:${y}px;animation:none`;
    canvas.after(old);
    old.animate([{ transform: "none" }, { transform: "translateX(-115%) rotate(-7deg)" }], { duration: 340, easing: "cubic-bezier(0.5, 0, 0.9, 0.6)", fill: "forwards" }).onfinish = () => old.remove();
  }

  function tick(now: number) {
    frame = 0;
    let left = Math.min((now - last) / 1000, 0.05), busy = false;
    last = now;
    for (; left > 0; left -= 1 / 120) busy = step(Math.min(left, 1 / 120));
    if (calm.matches) { settle(); busy = false; }
    draw();
    if ((busy || restless()) && visible) frame = requestAnimationFrame(tick);
  }
  /** Draws until everything is still, then stops, so an idle page costs nothing. */
  function wake() {
    if (frame || !visible) return;
    last = performance.now() - 16;
    frame = requestAnimationFrame(tick);
  }

  const events = new AbortController(), on = { signal: events.signal };
  root.addEventListener("pointerdown", (e) => {
    pressed = (e.target as Element).closest("button");
    if (!pressed) {
      drag = { id: e.pointerId, x: e.clientX, from: turn.at };
      root.setPointerCapture(e.pointerId);
    }
    wake();
  }, on);
  root.addEventListener("pointermove", (e) => {
    if (e.pointerType === "mouse") hovered = (e.target as Element).closest("button");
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
    pressed = null;
    if (drag) {
      drag = null;
      // Unwind to the nearest front, not all the way back.
      turn.at -= Math.round(turn.at / (2 * Math.PI)) * 2 * Math.PI;
      turn.speed = Math.max(-9, Math.min(9, turn.speed));
    }
    wake();
  };
  root.addEventListener("pointerup", release, on);
  root.addEventListener("pointercancel", release, on);
  root.addEventListener("pointerleave", () => { look = 0; hovered = null; pressed = null; wake(); }, on);
  canvas.addEventListener("webglcontextlost", () => dispose(), on);

  const sizes = new ResizeObserver(sync);
  sizes.observe(root);
  sizes.observe(stack);
  sizes.observe(plate);
  const sight = new IntersectionObserver(([entry]) => { visible = entry!.isIntersecting; layout = ""; sync(); });
  sight.observe(root);

  function dispose() {
    cancelAnimationFrame(frame);
    visible = false;
    events.abort();
    sizes.disconnect();
    sight.disconnect();
    for (const t of tiers.values()) drop(t);
    tiers.clear();
    scene.traverse((o) => { if (o instanceof Mesh) o.geometry.dispose(); });
    steam.forEach((p) => p.s.material.dispose());
    engraved.material.map?.dispose();
    engraved.material.dispose();
    const used = [steel, bright, pink, light, stud, studLit, studOff, curry, leaf, flame, core, road, ...petals, paint, paintMap, rings, soft, scene.environment!];
    for (const m of [...used, capShape, ringShape, barShape]) m.dispose();
    renderer.dispose();
    canvas.remove();
    delete root.dataset.solid;
  }

  root.dataset.solid = ""; // not a class, because React rewrites those
  sync();
  draw();
  // Everything written is drawn again once the page's fonts have arrived.
  document.fonts.ready.then(() => { fonts = true; layout = ""; sync(); });

  return {
    update(next: TiffinState) {
      const before = state, wasPeeking = peeking();
      state = next;
      // Let it rise first, then take off the lid.
      if (wasPeeking && !next.peek && !calm.matches) { pop = 0.3; sinceReveal = -0.3; }
      if (next.peek) { pop = 0; sinceReveal = 99; }
      // Placing the order closes the lid on the same tiffin. Any other new id is another tiffin.
      const same = before.id === next.id || (before.stage === "open" && next.stage === "PLACED" && before.count === next.count);
      if (!same) {
        if (visible && started && !calm.matches) leave();
        swapped = true;
        sinceStage = 99;
      } else if (before.stage !== next.stage) enter(next.stage);
      sync();
    },
    dispose,
  };
}
