import { useEffect, useId, useLayoutEffect, useMemo, useRef, useState } from 'react';
import type { Capability } from './api.ts';
import { Face } from './glyphs.tsx';
import { EDGE, PLAN, faceMatrix, levelOf, needsOf, overlap, project, solid, usersOf, type Point, type Solid } from './plan.ts';

export type Relation = 'chosen' | 'needed' | 'user' | 'apart' | '';
/** What a capability is to the chosen one. */
export function relations(catalog: readonly Capability[], selected: string | undefined): (id: string) => Relation {
  if (!selected) return () => '';
  const [needs, users] = [needsOf(catalog, selected), usersOf(catalog, selected)];
  return (id) => (id === selected ? 'chosen' : needs.has(id) ? 'needed' : users.has(id) ? 'user' : 'apart');
}
export const RELATION_WORDS: Record<Relation, string> = { chosen: '', needed: 'needed', user: 'uses it', apart: '', '': '' };

const calm = () => matchMedia('(prefers-reduced-motion: reduce)').matches;
const HEIGHT = 0.42;
const BASE = 0.6;
const LIFT = 1.5;

/** Moves towards a target in about half a second, or at once for people who prefer less motion. */
function useGlide(target: number, from = target): number {
  const [value, setValue] = useState(calm() ? target : from);
  const now = useRef(value);
  useEffect(() => {
    if (calm() || now.current === target) return setValue((now.current = target));
    const [start, begin] = [now.current, performance.now()];
    let frame = requestAnimationFrame(function step(time) {
      const part = Math.min(1, Math.max(0, time - begin) / 520);
      now.current = start + (target - start) * (1 - (1 - part) ** 4);
      setValue(now.current);
      if (part < 1) frame = requestAnimationFrame(step);
    });
    return () => cancelAnimationFrame(frame);
  }, [target]);
  return value;
}

export interface AssemblyProps {
  catalog: readonly Capability[];
  /** The capabilities that are part of it. The others appear as empty places, or not at all. */
  ids: readonly string[];
  places?: boolean;
  selected?: string | undefined;
  onSelect?: (id: string) => void;
  /** The part under the pointer or the keyboard. */
  onPoint?: (id: string | undefined) => void;
  /** Apart, so that every part can be seen, or put together. */
  open?: boolean;
  /** Without names, as a picture beside a text that has them. */
  small?: boolean;
  /** Comes apart once when it first appears. */
  entrance?: boolean;
}

export function Assembly({ catalog, ids, places = false, selected, onSelect, onPoint, open = true, small = false, entrance = false }: AssemblyProps) {
  const box = useRef<HTMLDivElement>(null);
  const [[width, height], setSize] = useState<Point>([0, 0]);
  const [pointed, setPoint] = useState<string>();
  const setPointed = (id: string | undefined) => (setPoint(id), onPoint?.(id));
  const glide = useGlide(open ? 1 : 0, entrance ? 0 : undefined);
  const key = useId();
  useLayoutEffect(() => {
    const measure = () => setSize([box.current!.clientWidth, box.current!.clientHeight]);
    measure();
    const observer = new ResizeObserver(measure);
    observer.observe(box.current!);
    return () => observer.disconnect();
  }, []);

  const parts = useMemo(() => {
    const inside = new Set(['foundation', ...ids]);
    return catalog
      .filter((item) => PLAN[item.id] && (places || inside.has(item.id)))
      .map((item) => ({ item, foot: PLAN[item.id]!, level: levelOf(catalog, item.id), present: inside.has(item.id) }))
      // From the bottom up, and from the back to the front: later ones cover earlier ones.
      .sort((a, b) => a.level - b.level || a.foot.x + a.foot.w + a.foot.y + a.foot.d - (b.foot.x + b.foot.w + b.foot.y + b.foot.d));
  }, [catalog, ids, places]);
  const top = Math.max(...parts.map((part) => part.level));
  const named = !small && width >= 640;
  const margin = named ? Math.min(200, Math.max(144, width * 0.18)) : 6;
  const unit = Math.max(8, Math.min((width - 2 * margin) / (2 * EDGE * 0.866), (height - 24) / (2 * EDGE * 0.4 + BASE + top * (HEIGHT + LIFT))));
  const rise = (level: number) => (level === 0 ? 0 : BASE + (level - 1) * HEIGHT + level * LIFT * glide - LIFT * 0.35 * glide);
  const drawn = new Map(parts.map((part) => [part.item.id, solid(unit, part.foot, rise(part.level), part.level === 0 ? BASE : HEIGHT)]));
  const spread = (2 * EDGE * 0.4 + rise(top) + (top ? HEIGHT : BASE)) * unit;
  const originY = (height - spread) / 2 + (rise(top) + (top ? HEIGHT : BASE)) * unit;
  // Pointing shows the relations lightly, before anything is selected.
  const shown = selected ?? (parts.some((part) => part.item.id === pointed && part.present) ? pointed : undefined);
  const relation = relations(catalog, shown);
  const choose = (id: string) => (onSelect ? { onClick: () => onSelect(id), onPointerEnter: () => setPointed(id), onPointerLeave: () => setPointed(undefined) } : {});

  const rods = parts.flatMap(({ item, foot, level, present }) =>
    !present ? [] : (item.requires.length ? item.requires : item.id === 'foundation' ? [] : ['foundation']).flatMap((name) => {
      const under = PLAN[name];
      const at = under && overlap(foot, under);
      if (!at || !drawn.has(name)) return [];
      const below = levelOf(catalog, name);
      return [{ from: item.id, to: name, below, top: project(unit, at.x, at.y, rise(level)), bottom: project(unit, at.x, at.y, rise(below) + (below ? HEIGHT : BASE)) }];
    }));
  const lit = (from: string, to: string) => shown !== undefined && ['chosen', 'needed'].includes(relation(from)) && ['chosen', 'needed'].includes(relation(to));

  const names = named ? place(parts.filter((part) => part.present).map(({ item, foot }) => ({ id: item.id, title: item.title, side: foot.side, at: drawn.get(item.id)![foot.side] })), originY, height) : [];
  return (
    <div className={`assembly${small ? ' small' : ''}${onSelect ? ' live' : ''}${shown && !selected ? ' peek' : ''}`} ref={box}>
      {width > 0 && (
        <svg width={width} height={height} aria-hidden="true">
          <defs>
            <linearGradient id={`${key}lid`} x1="0.2" y1="0" x2="0.75" y2="1"><stop offset="0" className="lid-a" /><stop offset="1" className="lid-b" /></linearGradient>
            <radialGradient id={`${key}glow`}><stop offset="0" className="glow-a" /><stop offset="1" className="glow-b" /></radialGradient>
            {parts.map(({ item }) => {
              const { corner } = drawn.get(item.id)!;
              return (
                <linearGradient key={item.id} id={`${key}${item.id}`}>
                  <stop offset="0" className="side-a" /><stop offset={corner - 0.05} className="side-b" /><stop offset={corner} className="side-edge" /><stop offset={corner + 0.05} className="side-c" /><stop offset="1" className="side-d" />
                </linearGradient>
              );
            })}
          </defs>
          <g transform={`translate(${width / 2} ${originY})`}>
            {!small && <Bench unit={unit} />}
            {Array.from({ length: top + 1 }, (_, level) => (
              <g key={level}>
                {parts.filter((part) => part.level === level).map(({ item, foot, present }) => {
                  const shape = drawn.get(item.id)!;
                  if (!present) return level === 1 || glide > 0 ? <path key={item.id} className="place" d={shape.top} {...choose(item.id)} /> : null;
                  return <Block key={item.id} id={item.id} shape={shape} fill={`url(#${key}${item.id})`} lid={`url(#${key}lid)`} look={`${relation(item.id)}${pointed === item.id ? ' pointed' : ''}`} face={faceMatrix(unit, foot.x + foot.w / 2, foot.y + foot.d / 2, rise(level) + (level ? HEIGHT : BASE), (Math.min(foot.w, foot.d) * (level ? 0.56 : 0.3)) / 100)} {...choose(item.id)} />;
                })}
                {level === 0 && <ellipse className="glow" fill={`url(#${key}glow)`} cx={0} cy={project(unit, EDGE / 2, EDGE / 2, BASE)[1]} rx={unit * 2.6} ry={unit * 1.2} />}
                {glide > 0.05 && rods.filter((rod) => rod.below === level).map((rod) => <path key={rod.from + rod.to} className={`rod${lit(rod.from, rod.to) ? ' lit' : shown ? ' apart' : ''}`} d={`M${rod.bottom}L${rod.top}`} />)}
              </g>
            ))}
            {names.map((name) => {
              const inner = (name.side === 'left' ? -1 : 1) * (width / 2 - margin);
              return <g key={name.id} className={`leader ${relation(name.id)}${pointed === name.id ? ' pointed' : ''}`}><path d={`M${name.at}L${inner + (name.side === 'left' ? 18 : -18)} ${name.y - originY}H${inner}`} /><circle cx={name.at[0]} cy={name.at[1]} r="2.5" /></g>;
            })}
          </g>
        </svg>
      )}
      {names.map(({ id, title, side, y }) => {
        const word = RELATION_WORDS[relation(id)];
        const inner = <><span>{title}</span>{word && <small>{word}</small>}</>;
        const position = { top: y, width: margin - 8, [side]: 0 };
        const look = `name ${side} ${relation(id)}${pointed === id ? ' pointed' : ''}`;
        return onSelect
          ? <button key={id} className={look} style={position} aria-pressed={selected === id} {...choose(id)} onFocus={() => setPointed(id)} onBlur={() => setPointed(undefined)}>{inner}</button>
          : <span key={id} className={look} style={position}>{inner}</span>;
      })}
    </div>
  );
}

function Block({ id, shape, fill, lid, look, face, ...events }: { id: string; shape: Solid; fill: string; lid: string; look: string; face: string }) {
  return (
    <g className={`part ${look}`} {...events}>
      <path className="body" d={shape.body} fill={fill} />
      <path className="lid" d={shape.top} fill={lid} />
      <g transform={`${face} translate(-50 -50)`}><Face id={id} /></g>
    </g>
  );
}

/** The bench under the assembly, so that its depth can be read. */
function Bench({ unit }: { unit: number }) {
  const lines: string[] = [];
  for (let i = -2; i <= EDGE + 2; i++) lines.push(`M${project(unit, i, -2, 0)}L${project(unit, i, EDGE + 2, 0)}`, `M${project(unit, -2, i, 0)}L${project(unit, EDGE + 2, i, 0)}`);
  return <path className="bench" d={lines.join('')} />;
}

interface Named { id: string; title: string; side: 'left' | 'right'; at: Point }
/** Each name as near to the height of its part as the others allow. */
function place(names: Named[], originY: number, height: number): Array<Named & { y: number }> {
  const room = Math.min(44, height / 8);
  return (['left', 'right'] as const).flatMap((side) => {
    const column = names.filter((name) => name.side === side).map((name) => ({ ...name, y: originY + name.at[1] })).sort((a, b) => a.y - b.y);
    // Pushed apart once downwards and once upwards. The middle of both keeps the distance and favours neither end.
    const down = column.map((name) => name.y);
    const up = [...down];
    for (let i = 1; i < column.length; i++) down[i] = Math.max(down[i]!, down[i - 1]! + room);
    for (let i = column.length - 2; i >= 0; i--) up[i] = Math.min(up[i]!, up[i + 1]! - room);
    const middle = down.map((value, i) => (value + up[i]!) / 2);
    const shift = Math.max(0, room / 2 - (middle[0] ?? room)) - Math.max(0, (middle.at(-1) ?? 0) + room / 2 - height);
    return column.map((name, i) => ({ ...name, y: middle[i]! + shift }));
  });
}
