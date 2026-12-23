import type { ReactNode } from 'react';

// The control face of each capability: a drawing 100 by 100, engraved on its block and used as its sign elsewhere.
const dots = (cells: Array<[number, number, number]>) => cells.map(([x, y, r]) => <circle key={`${x} ${y}`} cx={x} cy={y} r={r} className="solid" />);

const FACES: Record<string, ReactNode> = {
  foundation: <><path d="M28 8h44l20 20v44L72 92H28L8 72V28z" /><path className="solid hearth" d="M40 28h20l12 12v20L60 72H40L28 60V40z" /></>,
  storage: <><circle cx="50" cy="50" r="42" /><circle cx="50" cy="50" r="28" /><circle cx="50" cy="50" r="14" /><circle cx="50" cy="50" r="5" className="solid" /><path d="M80 20 62 38" /></>,
  permissions: <>{[18, 50, 82].flatMap((y, row) => [18, 50, 82].map((x, column) => <rect key={`${x} ${y}`} x={x - 11} y={y - 11} width="22" height="22" rx="4" className={[1, 3, 4, 8].includes(row * 3 + column) ? 'solid' : ''} />))}</>,
  http: <><rect x="6" y="28" width="88" height="44" rx="22" /><circle cx="29" cy="50" r="10" /><circle cx="71" cy="50" r="10" /><circle cx="29" cy="50" r="3" className="solid" /><circle cx="71" cy="50" r="3" className="solid" /><path d="M43 50h14" /></>,
  models: <>{dots([14, 32, 50, 68, 86].flatMap((y) => [14, 32, 50, 68, 86].map((x): [number, number, number] => [x, y, Math.max(1.6, 8.5 - Math.hypot(x - 50, y - 50) / 7.5)])))}</>,
  'local-access': <><circle cx="50" cy="50" r="42" /><path className="solid" d="M50 26a13 13 0 0 1 6.500 24.300L61 74H39l4.500-23.700A13 13 0 0 1 50 26z" /></>,
  approvals: <><circle cx="50" cy="54" r="32" /><path d="M50 54 71 31" className="heavy" /><circle cx="50" cy="54" r="6" className="solid" /><path d="M12 24l7 6M50 8v9M88 24l-7 6" /></>,
  auth: <><rect x="8" y="20" width="84" height="60" rx="8" /><circle cx="33" cy="44" r="9" className="solid" /><path d="M20 67c2-9 24-9 26 0M58 40h22M58 53h22M58 66h12" /></>,
  audit: <><rect x="14" y="6" width="72" height="88" rx="6" /><path d="M28 24h44M28 37h30M28 50h38M28 63h22M28 76h34" /></>,
  backup: <><rect x="8" y="30" width="62" height="62" rx="7" /><path d="M30 18V15a7 7 0 0 1 7-7h48a7 7 0 0 1 7 7v48a7 7 0 0 1-7 7h-3" /><circle cx="39" cy="61" r="10" className="solid" /></>,
  jobs: <><circle cx="27" cy="50" r="20" /><circle cx="73" cy="50" r="20" /><circle cx="27" cy="50" r="6" className="solid" /><circle cx="73" cy="50" r="6" className="solid" /><path d="M27 30h46M27 70h46" /></>,
  tools: <><path d="M50 6 88 28v44L50 94 12 72V28z" /><path d="M50 28 69 39v22L50 72 31 61V39z" className="solid" /></>,
  mcp: <><rect x="6" y="22" width="88" height="56" rx="12" />{dots([22, 36, 50, 64, 78].flatMap((x): Array<[number, number, number]> => [[x, 41, 4.2], [x, 59, 4.2]]))}</>,
};

/** Engraved on a block, inside the drawing of the assembly. */
export const Face = ({ id }: { id: string }) => <g className="face">{FACES[id] ?? <rect x="20" y="20" width="60" height="60" rx="6" />}</g>;
/** The same sign, flat. It repeats a name that stands beside it. */
export const Glyph = ({ id }: { id: string }) => <svg className="glyph" viewBox="0 0 100 100" aria-hidden="true"><Face id={id} /></svg>;
