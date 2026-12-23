import type { ReactNode } from 'react';
import { Assembly } from './assembly.tsx';
import type { Blueprint, Catalog } from './api.ts';
import type { PageProps } from './projects.tsx';
import { Chips, Command, Facts, FileTree, Settings, plural, size } from './parts.tsx';
import { Glyph } from './glyphs.tsx';

/** The blueprints side by side, in words that need no knowledge of FORGE. */
export function BlueprintCards({ catalog, current, action }: { catalog: Catalog; current?: string | undefined; action: (item: Blueprint) => ReactNode }) {
  return (
    <ul className="models">
      {catalog.blueprints.map((item) => (
        <li key={item.id} className={item.id === current ? 'on' : ''}>
          <span className="model-view" aria-hidden="true"><Assembly small places catalog={catalog.capabilities} ids={item.capabilities} /></span>
          <h2>{item.title}</h2>
          <p>{item.guide.plain}</p>
          <p className="quiet">{item.guide.forWhom}</p>
          <h3>Useful for</h3>
          <ul className="points">{item.guide.usefulFor.map((text) => <li key={text}>{text}</li>)}</ul>
          <div className="actions">{action(item)}</div>
        </li>
      ))}
    </ul>
  );
}

const has = (id: string) => (item: Blueprint) => (item.capabilities.includes(id) ? <span className="has">Yes</span> : <span className="hasnt">No</span>);
const list = (items: string[]) => <ul className="points">{items.map((text) => <li key={text}>{text}</li>)}</ul>;
const COMPARE: Array<[string, (item: Blueprint) => ReactNode]> = [
  ['Uses an AI model', has('models')], ['Saves data', has('storage')],
  ['Who can open it', (item) => (item.capabilities.includes('auth') ? 'People with an account' : item.capabilities.includes('local-access') ? 'You, with a private link' : 'Anyone on this computer')],
  ['Asks before risky steps', has('approvals')], ['You need', (item) => list(item.guide.needs)], ['Not included', (item) => list(item.guide.notIncluded)],
];

export function Blueprints({ catalog, rest }: PageProps) {
  const chosen = catalog.blueprints.find((item) => item.id === rest[0]);
  const all = catalog.blueprints;
  if (chosen) return <Detail key={chosen.id} item={chosen} catalog={catalog} />;
  return (
    <div className="page">
      <h1>Blueprints</h1>
      <p className="lead">Complete applications to start from. Choose the closest to your idea, and add parts to it.</p>
      <BlueprintCards catalog={catalog} action={(item) => <><a className="button primary" href={`#/create/${item.id}`}>Create this application<span className="hidden"> {item.title}</span></a><a className="button" href={`#/blueprints/${item.id}`}>Look inside<span className="hidden"> {item.title}</span></a></>} />
      <section>
        <h2>Which one fits?</h2>
        <div className="table" role="region" aria-label="Comparison of blueprints" tabIndex={0}>
          <table className="matrix">
            <thead><tr><td />{all.map((item) => <th key={item.id} scope="col">{item.title}</th>)}</tr></thead>
            <tbody>{COMPARE.map(([title, value]) => <tr key={title}><th scope="row">{title}</th>{all.map((item) => <td key={item.id}>{value(item)}</td>)}</tr>)}</tbody>
          </table>
        </div>
      </section>
      <details className="more">
        <summary>Compare the capabilities they include</summary>
        <div className="table" role="region" aria-label="Capabilities by blueprint" tabIndex={0}>
          <table className="matrix">
            <thead><tr><th scope="col">Capability</th>{all.map((item) => <th key={item.id} scope="col">{item.title}</th>)}</tr></thead>
            <tbody>
              {catalog.capabilities.filter((item) => item.id !== 'foundation').map((item) => (
                <tr key={item.id}><th scope="row"><a href={`#/capabilities/${item.id}`}><Glyph id={item.id} />{item.title}</a></th>{all.map((other) => <td key={other.id}>{other.capabilities.includes(item.id) ? <span className="has">Included</span> : <span className="hasnt">Can be added</span>}</td>)}</tr>
              ))}
            </tbody>
          </table>
        </div>
      </details>
    </div>
  );
}

function Detail({ item, catalog }: { item: Blueprint; catalog: Catalog }) {
  const port = item.settings.find((setting) => setting.path === 'http.port')?.default;
  return (
    <div className="page">
      <p><a href="#/blueprints">All blueprints</a></p>
      <div className="page-head"><h1>{item.title}</h1><a className="button primary" href={`#/create/${item.id}`}>Create this application</a></div>
      <p className="lead">{item.guide.plain}</p>
      <section className="detail" aria-label={item.title}>
        <div>
          <h2>Is it right for you?</h2>
          <p>{item.guide.forWhom}</p>
          <h3>Useful for</h3>{list(item.guide.usefulFor)}
          <h3>You need</h3>{list(item.guide.needs)}
          <h3>Not included</h3>{list(item.guide.notIncluded)}
        </div>
        <div>
          <h2>What is inside</h2>
          <div className="model-view" aria-hidden="true"><Assembly small places catalog={catalog.capabilities} ids={item.capabilities} /></div>
          <Chips catalog={catalog} ids={['foundation', ...item.capabilities]} onSelect={(id) => (location.hash = `#/capabilities/${id}`)} />
        </div>
        <div>
          <h2>Files it creates</h2>
          <p className="quiet">{plural(item.files.length, 'file')}, {size(item.files.reduce((sum, file) => sum + file.bytes, 0))}. FORGE maintains some of them with upgrades. The ones marked “Yours” are never changed again.</p>
          <FileTree catalog={catalog} files={item.files} label={`Files of ${item.title}`} />
        </div>
      </section>
      <details className="more">
        <summary>Technical details</summary>
        <div className="detail">
          <div>
            <p>{item.description}</p>
            <Facts>{[
              ['Node.js', catalog.node], ['Address', port !== undefined && <code>{`http://127.0.0.1:${String(port)}`}</code>], item.capabilities.includes('storage') && ['Database', 'SQLite, built into Node.js'],
              ['Blueprint', <><code>{item.id}</code> {item.version}</>], ['Scripts', <span className="mono">{Object.keys(item.scripts).join(', ')}</span>],
            ]}</Facts>
            <h3>In a terminal</h3>
            <Command>{`forge create my-app --blueprint ${item.id}`}</Command>
          </div>
          <div>
            <h3>Settings</h3>
            <p className="quiet">With the values it starts with. Change them in <code>config/local.json</code>.</p>
            <div className="scroll" role="region" aria-label={`Settings of ${item.title}`} tabIndex={0}><Settings settings={item.settings} /></div>
          </div>
        </div>
      </details>
    </div>
  );
}
