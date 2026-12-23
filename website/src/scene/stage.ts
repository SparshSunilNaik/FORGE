// A picture of an assembly that can be turned, taken apart and asked. It owns the motion; the renderer only draws.
import { EDGE, PLAN, needsOf, levelOf, overlap, usersOf } from '../../../apps/workbench/web/plan.ts';
import type { Capability as RegistryCapability } from '../../../apps/workbench/web/api.ts';
import type { Capability } from '../data.ts';
import { cross, frustum, lookAt, multiply, sub, transform, unit, type Vec3 } from './math.ts';
import { Renderer, type DrawnPart, type DrawnRod, type Shape } from './renderer.ts';

const GAP = 0.06;
const BASE = 0.62;
const THICK = 0.44;
const LIFT = 1.42;
const DISTANCE = 32;
export const calm = () => matchMedia('(prefers-reduced-motion: reduce)').matches;

/** Moves a value towards its goal like something with weight. */
class Spring {
  speed = 0;
  value: number;
  goal: number;
  readonly #stiff: number;
  readonly #damp: number;
  constructor(value: number, stiff = 90, damp = 17) {
    this.value = this.goal = value;
    this.#stiff = stiff;
    this.#damp = damp;
  }
  step(seconds: number): boolean {
    this.speed += ((this.goal - this.value) * this.#stiff - this.speed * this.#damp) * seconds;
    this.value += this.speed * seconds;
    if (Math.abs(this.goal - this.value) < 0.0008 && Math.abs(this.speed) < 0.004) return this.jump(), false;
    return true;
  }
  jump(): void {
    this.value = this.goal;
    this.speed = 0;
  }
}

interface Part {
  item: Capability; level: number;
  /** Middle of the footprint, with the middle of the assembly at 0. */
  x: number; z: number; w: number; d: number; height: number;
  there: Spring; drop: Spring; ghost: Spring; chosen: Spring; needed: Spring; user: Spring; pointed: Spring; dim: Spring;
  label?: HTMLElement; labelY?: number; line?: SVGPathElement; dot?: SVGCircleElement; side?: 'left' | 'right';
}
interface Rod { from: Part; to: Part; x: number; z: number; lit: Spring }

export interface StageOptions {
  capabilities: Capability[];
  ids: readonly string[];
  /** Show dashed places for what is not included. */
  ghosts?: boolean;
  labels?: boolean;
  /** Room in pixels that the picture leaves free: top, right, bottom, left. */
  room?: () => [number, number, number, number];
  /** Where the columns of names have to end, from the top: left and right. */
  ends?: () => [number, number];
  open?: number;
  yaw?: number; pitch?: number;
  turn?: boolean;
  lines?: number;
  heat?: number;
  onSelect?: (id: string) => void;
  onPoint?: (id: string | undefined) => void;
}

const registry = (list: Capability[]) => list as unknown as RegistryCapability[];

export class Stage {
  static #shared: Promise<Renderer | undefined> | undefined;
  readonly #box: HTMLElement;
  readonly #o: StageOptions;
  readonly #canvas = document.createElement('canvas');
  readonly #context = this.#canvas.getContext('2d')!;
  readonly #parts: Part[];
  readonly #rods: Rod[] = [];
  #renderer?: Renderer | undefined;
  #seen = false;
  #frame = 0;
  #last = 0;
  #quality = 1;
  #slow = 0;
  #size: [number, number] = [0, 0];
  #ids: Set<string>;
  #selected?: string | undefined;
  #pointed?: string | undefined;
  readonly #open: Spring;
  readonly #yaw: Spring;
  readonly #pitch: Spring;
  readonly #top: Spring;
  readonly #heat: Spring;
  #homeYaw: number;
  #homePitch: number;
  #pulse = 0;
  #pulseLeft = 0;
  #overlay?: SVGSVGElement;
  #entering = false;
  #timers: number[] = [];

  constructor(box: HTMLElement, options: StageOptions) {
    this.#box = box;
    this.#o = options;
    this.#ids = new Set(['foundation', ...options.ids]);
    this.#homeYaw = options.yaw ?? 45;
    this.#homePitch = options.pitch ?? 27;
    this.#open = new Spring(options.open ?? 1, 60, 14);
    this.#yaw = new Spring(this.#homeYaw, 70, 15);
    this.#pitch = new Spring(this.#homePitch, 70, 15);
    this.#heat = new Spring(options.heat ?? 1, 14, 8);
    this.#parts = options.capabilities.filter((item) => PLAN[item.id]).map((item) => {
      const foot = PLAN[item.id]!;
      const inside = this.#ids.has(item.id);
      const level = levelOf(registry(options.capabilities), item.id);
      const quick = () => new Spring(0, 180, 27);
      return {
        item, level, x: foot.x + foot.w / 2 - EDGE / 2, z: foot.y + foot.d / 2 - EDGE / 2, w: foot.w / 2 - GAP, d: foot.d / 2 - GAP, height: level ? THICK : BASE,
        there: new Spring(inside ? 1 : 0, 420, 41), drop: new Spring(0, 75, 14), ghost: new Spring(!inside && options.ghosts ? 1 : 0, 70, 17), chosen: quick(), needed: quick(), user: quick(), pointed: quick(), dim: quick(),
      };
    }).sort((a, b) => a.level - b.level || a.x + a.z - b.x - b.z);
    for (const from of this.#parts) {
      if (from.item.id === 'foundation') continue;
      for (const name of from.item.requires.length ? from.item.requires : ['foundation']) {
        const to = this.#parts.find((part) => part.item.id === name)!;
        const at = overlap(PLAN[from.item.id]!, PLAN[name]!);
        // A rod that passes a storey stands beside the shorter ones.
        const aside = from.level - to.level > 1 ? 0.34 : 0;
        if (at) this.#rods.push({ from, to, x: at.x - EDGE / 2 + aside, z: at.y - EDGE / 2 - aside, lit: new Spring(0, 160, 26) });
      }
    }
    this.#top = new Spring(this.#highest(), 60, 15);
    this.#canvas.setAttribute('aria-hidden', 'true');
    box.prepend(this.#canvas);
    if (options.labels) this.#label();
    this.#listen();
    new ResizeObserver(() => this.#measure()).observe(box);
    new IntersectionObserver(([entry]) => {
      this.#seen = entry!.isIntersecting;
      if (this.#seen) void this.#ready().then(() => this.wake());
    }, { rootMargin: '120px' }).observe(box);
  }

  #shapes(): Shape[] {
    return this.#parts.map((part) => ({ id: part.item.id, halfWidth: part.w, halfDepth: part.d, height: part.height }));
  }
  async #ready(): Promise<void> {
    if (this.#renderer) return;
    Stage.#shared ??= Renderer.create(this.#shapes(), Object.fromEntries(this.#o.capabilities.map((item) => [item.id, item.face])));
    this.#renderer = await Stage.#shared;
    this.#box.classList.add(this.#renderer ? 'drawn' : 'still');
    this.#measure();
  }

  #highest = () => Math.max(...this.#parts.filter((part) => this.#ids.has(part.item.id) || this.#o.ghosts).map((part) => part.level));
  get #shown(): string | undefined {
    const pointed = this.#pointed !== undefined && this.#ids.has(this.#pointed) ? this.#pointed : undefined;
    return this.#selected ?? pointed;
  }

  /** Which capabilities are part of the assembly. */
  set(ids: readonly string[]): void {
    const before = this.#ids;
    this.#ids = new Set(['foundation', ...ids]);
    if (this.#selected && !this.#ids.has(this.#selected)) this.#selected = undefined;
    let turn = 0;
    for (const part of this.#parts) {
      const inside = this.#ids.has(part.item.id);
      if (inside !== before.has(part.item.id)) {
        if (inside) {
          part.drop.value = 1.3;
          part.drop.goal = 1.3;
          this.#later(() => ((part.there.goal = 1), (part.drop.goal = 0)), 70 * turn++);
        } else {
          part.there.goal = 0;
          part.drop.goal = 1.8;
          this.#later(() => (part.drop.goal = 0), 420);
        }
      }
      part.ghost.goal = !inside && this.#o.ghosts ? 1 : 0;
    }
    this.#top.goal = this.#highest();
    this.#relate();
  }
  select(id: string | undefined): void {
    this.#selected = id;
    this.#relate();
  }
  open(value: number): void {
    this.#open.goal = value;
    this.wake();
  }
  get opened(): boolean {
    return this.#open.goal > 0.5;
  }
  turnTo(yaw: number, pitch = this.#homePitch): void {
    this.#yaw.goal = yaw;
    this.#pitch.goal = pitch;
    this.wake();
  }
  /** Room changed, for example because a panel appeared. */
  refresh(): void {
    this.#measure();
  }

  /** The parts arrive in the order in which an application starts them. */
  enter(): void {
    if (calm()) return;
    this.#entering = true;
    this.#heat.value = 0;
    this.#yaw.value = this.#homeYaw - 26;
    this.#open.value = 0.75;
    const inside = this.#parts.filter((part) => this.#ids.has(part.item.id));
    inside.forEach((part, i) => {
      part.there.value = part.there.goal = part.level ? 0 : 1;
      part.drop.value = part.drop.goal = part.level ? 0.7 : 0;
      if (part.level) this.#later(() => ((part.there.goal = 1), (part.drop.goal = 0)), 260 + i * 95);
    });
    this.#later(() => (this.#entering = false), 260 + inside.length * 95 + 250);
    this.wake();
  }

  #later(act: () => void, delay: number): void {
    if (calm()) return act();
    this.#timers.push(window.setTimeout(() => (act(), this.wake()), delay));
  }

  #relate(): void {
    const id = this.#shown;
    const all = registry(this.#o.capabilities);
    const needs = id ? needsOf(all, id) : new Set<string>();
    const users = id ? usersOf(all, id) : new Set<string>();
    for (const part of this.#parts) {
      const own = part.item.id;
      const there = this.#ids.has(own);
      part.chosen.goal = id === own ? 1 : 0;
      part.needed.goal = needs.has(own) ? 1 : 0;
      part.user.goal = there && users.has(own) ? 1 : 0;
      part.pointed.goal = this.#pointed === own ? 1 : 0;
      part.dim.goal = id !== undefined && id !== own && !needs.has(own) && !users.has(own) ? 1 : 0;
      if (part.label) {
        part.label.dataset['relation'] = !id ? '' : id === own ? 'chosen' : needs.has(own) ? 'needed' : users.has(own) ? 'user' : 'apart';
        part.label.classList.toggle('pointed', this.#pointed === own);
        if (part.label instanceof HTMLButtonElement) part.label.setAttribute('aria-pressed', String(this.#selected === own));
        part.line!.dataset['relation'] = part.label.dataset['relation'];
      }
    }
    const path = (name: string) => name === id || needs.has(name);
    for (const rod of this.#rods) rod.lit.goal = id !== undefined && path(rod.from.item.id) && path(rod.to.item.id) ? 1 : 0;
    this.#pulseLeft = id ? 3.2 : 0;
    this.wake();
  }

  #point(id: string | undefined): void {
    if (id === this.#pointed) return;
    this.#pointed = id;
    this.#box.style.cursor = id && this.#o.onSelect ? 'pointer' : '';
    this.#o.onPoint?.(id);
    this.#relate();
  }

  #label(): void {
    const overlay = document.createElementNS('http://www.w3.org/2000/svg', 'svg');
    overlay.setAttribute('class', 'leaders');
    overlay.setAttribute('aria-hidden', 'true');
    this.#overlay = overlay;
    this.#box.append(overlay);
    const list = document.createElement('div');
    list.className = 'names';
    if (this.#o.onSelect) {
      list.setAttribute('role', 'group');
      list.setAttribute('aria-label', 'Parts in the drawing');
    } else list.setAttribute('aria-hidden', 'true');
    for (const part of this.#parts) {
      const label = document.createElement(this.#o.onSelect ? 'button' : 'span');
      label.className = 'name';
      label.textContent = part.item.title;
      if (this.#o.onSelect) {
        label.setAttribute('type', 'button');
        label.addEventListener('click', () => this.#o.onSelect!(part.item.id));
        label.addEventListener('focus', () => this.#point(part.item.id));
        label.addEventListener('blur', () => this.#point(undefined));
      }
      label.addEventListener('pointerenter', () => this.#point(part.item.id));
      label.addEventListener('pointerleave', () => this.#point(undefined));
      const line = document.createElementNS('http://www.w3.org/2000/svg', 'path');
      const mark = document.createElementNS('http://www.w3.org/2000/svg', 'circle');
      mark.setAttribute('r', '2.2');
      overlay.append(line, mark);
      list.append(label);
      part.label = label;
      part.line = line;
      part.dot = mark;
    }
    this.#box.append(list);
  }

  #listen(): void {
    const canvas = this.#canvas;
    let held: { x: number; y: number; yaw: number; pitch: number; moved: boolean; touch: boolean } | undefined;
    canvas.addEventListener('pointerdown', (event) => {
      held = { x: event.clientX, y: event.clientY, yaw: this.#yaw.goal, pitch: this.#pitch.goal, moved: false, touch: event.pointerType === 'touch' };
      if (event.pointerType !== 'touch') canvas.setPointerCapture(event.pointerId);
    });
    canvas.addEventListener('pointermove', (event) => {
      if (held && this.#o.turn !== false) {
        const [dx, dy] = [event.clientX - held.x, event.clientY - held.y];
        if (Math.hypot(dx, dy) > 5) held.moved = true;
        if (held.moved) {
          this.#point(undefined);
          this.turnTo(held.yaw - dx * 0.32, held.touch ? held.pitch : Math.min(62, Math.max(8, held.pitch + dy * 0.18)));
          return;
        }
      }
      if (event.pointerType === 'touch') return;
      const box = canvas.getBoundingClientRect();
      this.#point(this.#under(event.clientX - box.left, event.clientY - box.top));
    });
    canvas.addEventListener('pointerleave', () => !held && this.#point(undefined));
    const release = (event: PointerEvent) => {
      if (held && !held.moved && event.type === 'pointerup') {
        const box = canvas.getBoundingClientRect();
        const id = this.#under(event.clientX - box.left, event.clientY - box.top);
        if (id) this.#o.onSelect?.(id);
      }
      held = undefined;
    };
    canvas.addEventListener('pointerup', release);
    canvas.addEventListener('pointercancel', release);
    canvas.addEventListener('dblclick', () => this.turnTo(this.#homeYaw, this.#homePitch));
  }

  #measure(): void {
    const width = this.#box.clientWidth;
    const height = this.#box.clientHeight;
    if (!width || !height) return;
    const ratio = Math.min(2, devicePixelRatio || 1) * this.#quality;
    this.#size = [width, height];
    this.#canvas.width = Math.round(width * ratio);
    this.#canvas.height = Math.round(height * ratio);
    for (const part of this.#parts) delete part.labelY;
    this.#paint();
    this.wake();
  }

  /** Starts drawing, until everything has come to rest. */
  wake(): void {
    if (this.#frame || !this.#renderer || !this.#seen) return;
    this.#last = 0;
    this.#frame = requestAnimationFrame((time) => this.#tick(time));
  }

  #springs(): Spring[] {
    return [this.#open, this.#yaw, this.#pitch, this.#top, this.#heat, ...this.#rods.map((rod) => rod.lit), ...this.#parts.flatMap((part) => [part.there, part.drop, part.ghost, part.chosen, part.needed, part.user, part.pointed, part.dim])];
  }

  #tick(time: number): void {
    this.#frame = 0;
    const passed = this.#last ? Math.min(0.05, (time - this.#last) / 1000) : 1 / 60;
    if (this.#last) {
      // A slow computer gets fewer pixels, not fewer pictures.
      this.#slow = this.#slow * 0.9 + (time - this.#last > 26 ? 0.1 : 0);
      if (this.#slow > 0.6 && this.#quality > 0.5) {
        this.#quality *= 0.75;
        this.#slow = 0;
        this.#measure();
      }
    }
    this.#last = time;
    let moving = false;
    if (calm()) for (const spring of this.#springs()) spring.jump();
    else for (let i = 0; i < 3; i++) for (const spring of this.#springs()) moving = spring.step(passed / 3) || moving;
    if (this.#pulseLeft > 0 && !calm()) {
      this.#pulseLeft -= passed;
      this.#pulse += passed * 0.9;
      moving = true;
    }
    this.#paint();
    if (moving && this.#seen) this.#frame = requestAnimationFrame((next) => this.#tick(next));
    else this.#last = 0;
  }

  #lid(part: Part): number {
    const open = this.#open.value;
    return part.level === 0 ? BASE : BASE + part.level * THICK + part.level * LIFT * open - LIFT * 0.3 * open + 0.012 * part.level + part.drop.value;
  }

  #camera() {
    const [width, height] = this.#size;
    const [yaw, pitch] = [(this.#yaw.value * Math.PI) / 180, (this.#pitch.value * Math.PI) / 180];
    const top = BASE + this.#top.value * THICK + Math.max(0, this.#top.value - 0.3) * LIFT * this.#open.value;
    const target: Vec3 = [0, top / 2, 0];
    const eye: Vec3 = [DISTANCE * Math.cos(pitch) * Math.sin(yaw), target[1] + DISTANCE * Math.sin(pitch), DISTANCE * Math.cos(pitch) * Math.cos(yaw)];
    // What has to fit, whichever way it is turned.
    const reach = 4.12;
    const up = ((top / 2) * Math.cos(pitch) + 2.6 * Math.sin(pitch)) / DISTANCE;
    const down = ((top / 2) * Math.cos(pitch) + reach * 1.12 * Math.sin(pitch)) / (DISTANCE - reach);
    const wide = (reach * 1.03) / DISTANCE;
    const [roomTop, roomRight, roomBottom, roomLeft] = this.#o.room?.() ?? [24, 24, 24, 24];
    const per = Math.max((2 * wide) / Math.max(60, width - roomLeft - roomRight), (up + down) / Math.max(60, height - roomTop - roomBottom));
    const cx = (roomLeft + (width - roomRight)) / 2;
    const cy = (roomTop + (height - roomBottom)) / 2;
    const middle = (up - down) / 2;
    const window: [number, number, number, number] = [-cx * per, (width - cx) * per, middle - (height - cy) * per, middle + cy * per];
    return { eye, target, window };
  }

  #paint(): void {
    if (!this.#renderer || !this.#size[0]) return;
    const { eye, target, window } = this.#camera();
    const parts: DrawnPart[] = this.#parts.map((part) => ({
      id: part.item.id, at: [part.x, this.#lid(part), part.z], there: part.there.value, ghost: part.ghost.value * (1 - part.there.value),
      chosen: part.chosen.value, needed: part.needed.value, user: part.user.value, pointed: part.pointed.value, dim: part.dim.value,
    }));
    const rods = this.#rods.flatMap((rod): DrawnRod[] => {
      const there = Math.min(rod.from.there.value, rod.to.there.value);
      const [from, to] = [this.#lid(rod.to), this.#lid(rod.from) - rod.from.height];
      return there < 0.4 || to - from < 0.05 ? [] : [{ x: rod.x, z: rod.z, from, to, there, lit: rod.lit.value, dim: Math.max(rod.from.dim.value, rod.to.dim.value) }];
    });
    const [width, height] = [this.#canvas.width, this.#canvas.height];
    this.#renderer.draw({ width, height, parts, rods, eye, target, window, heat: this.#heat.value, pulse: this.#pulse, lines: this.#o.lines ?? 1 });
    this.#renderer.copy(this.#context, width, height);
    if (this.#overlay) this.#place();
  }

  #view() {
    const { eye, target, window } = this.#camera();
    const matrix = multiply(frustum(...window.map((value) => value * 8) as [number, number, number, number], 8, 90), lookAt(eye, target));
    return { eye, target, window, toPage: (point: Vec3): [number, number] => {
      const [x, y, , w] = transform(matrix, point);
      return [((x / w + 1) / 2) * this.#size[0], ((1 - y / w) / 2) * this.#size[1]];
    } };
  }

  /** The names stand in two columns, each as near to its part as the others allow. */
  #place(): void {
    const [width, height] = this.#size;
    const { toPage } = this.#view();
    const [roomTop, roomRight, roomBottom, roomLeft] = this.#o.room?.() ?? [24, 24, 24, 24];
    const wide = Math.min(roomLeft, roomRight) >= 120;
    this.#box.classList.toggle('named', wide);
    this.#overlay!.setAttribute('viewBox', `0 0 ${width} ${height}`);
    if (!wide) return;
    const columns: Record<'left' | 'right', Array<{ part: Part; at: [number, number]; y: number }>> = { left: [], right: [] };
    for (const part of this.#parts) {
      const shown = this.#ids.has(part.item.id) && part.there.value > 0.6 && !this.#entering;
      part.label!.classList.toggle('shown', shown);
      part.line!.classList.toggle('shown', shown);
      part.dot!.classList.toggle('shown', shown);
      if (!this.#ids.has(part.item.id)) continue;
      const y = this.#lid(part);
      const corners = [[-1, -1], [1, -1], [1, 1], [-1, 1]].map(([sx, sz]) => toPage([part.x + sx! * (part.w - 0.06), y - 0.05, part.z + sz! * (part.d - 0.06)]));
      const left = corners.reduce((best, corner) => (corner[0] < best[0] ? corner : best));
      const right = corners.reduce((best, corner) => (corner[0] > best[0] ? corner : best));
      const middle = (left[0] + right[0]) / 2 - (roomLeft + width - roomRight) / 2;
      // A name changes sides only when its part is clearly on the other one.
      if (!part.side) part.side = part.level === 0 ? 'left' : PLAN[part.item.id]!.side;
      if (part.level && Math.abs(middle) > 46) part.side = middle < 0 ? 'left' : 'right';
      const at = part.side === 'left' ? left : right;
      columns[part.side].push({ part, at, y: at[1] });
    }
    const [endLeft, endRight] = this.#o.ends?.() ?? [height - roomBottom - 8, height - roomBottom - 8];
    for (const side of ['left', 'right'] as const) {
      const end = side === 'left' ? endLeft : endRight;
      const column = columns[side].sort((a, b) => a.y - b.y);
      const space = Math.min(40, (end - roomTop) / Math.max(1, column.length));
      const down = column.map((entry) => entry.y);
      const up = [...down];
      for (let i = 1; i < column.length; i++) down[i] = Math.max(down[i]!, down[i - 1]! + space);
      for (let i = column.length - 2; i >= 0; i--) up[i] = Math.min(up[i]!, up[i + 1]! - space);
      const middle = down.map((value, i) => (value + up[i]!) / 2);
      const shift = Math.max(0, roomTop + 16 - (middle[0] ?? 99)) - Math.max(0, (middle.at(-1) ?? 0) - end);
      column.forEach(({ part, at }, i) => {
        const goal = middle[i]! + shift;
        part.labelY = part.labelY === undefined || calm() ? goal : part.labelY + (goal - part.labelY) * 0.35;
        const y = part.labelY;
        const x = side === 'left' ? roomLeft - 18 : width - roomRight + 18;
        part.label!.classList.toggle('left', side === 'left');
        part.label!.style.transform = side === 'left' ? `translate(${x}px, ${y}px) translate(-100%, -50%)` : `translate(${x}px, ${y}px) translate(0, -50%)`;
        const bend = side === 'left' ? x + 26 : x - 26;
        part.line!.setAttribute('d', `M${at[0].toFixed(1)} ${at[1].toFixed(1)}L${bend.toFixed(1)} ${y.toFixed(1)}H${(side === 'left' ? x + 8 : x - 8).toFixed(1)}`);
        part.dot!.setAttribute('cx', at[0].toFixed(1));
        part.dot!.setAttribute('cy', at[1].toFixed(1));
      });
    }
  }

  /** The part at a point of the picture, by following a ray into the scene. */
  #under(px: number, py: number): string | undefined {
    const [width, height] = this.#size;
    if (!width) return undefined;
    const { eye, target, window } = this.#view();
    const forward = unit(sub(target, eye));
    const right = unit(cross(forward, [0, 1, 0]));
    const above = cross(right, forward);
    const [u, v] = [window[0] + ((window[1] - window[0]) * px) / width, window[3] - ((window[3] - window[2]) * py) / height];
    const ray = unit([0, 1, 2].map((i) => forward[i]! + right[i]! * u + above[i]! * v) as Vec3);
    let best: { id: string; distance: number } | undefined;
    for (const part of this.#parts) {
      const inside = this.#ids.has(part.item.id);
      if (!inside && !this.#o.ghosts) continue;
      const lid = this.#lid(part);
      const low: Vec3 = [part.x - part.w, lid - (inside ? part.height : 0.02), part.z - part.d];
      const high: Vec3 = [part.x + part.w, lid, part.z + part.d];
      let [enter, leave] = [-Infinity, Infinity];
      for (let i = 0; i < 3; i++) {
        const [a, b] = [(low[i]! - eye[i]!) / ray[i]!, (high[i]! - eye[i]!) / ray[i]!];
        enter = Math.max(enter, Math.min(a, b));
        leave = Math.min(leave, Math.max(a, b));
      }
      // Something real in front of or behind an empty place wins.
      const distance = enter + (inside ? 0 : 100);
      if (enter <= leave && leave > 0 && (!best || distance < best.distance)) best = { id: part.item.id, distance };
    }
    return best?.id;
  }
}
