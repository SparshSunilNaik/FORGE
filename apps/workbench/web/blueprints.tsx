import { Assembly } from './assembly.tsx';
import type { Blueprint } from './api.ts';
import type { PageProps } from './projects.tsx';
import { Command, Facts, FileTree, Settings, plural, size } from './parts.tsx';
import { Glyph } from './glyphs.tsx';

export function Blueprints({ catalog, rest }: PageProps) {
  const chosen = catalog.blueprints.find((item) => item.id === rest[0]) ?? catalog.blueprints[0]!;
  // From the smallest to the largest, so that each looks like a step from the one before.
  const all = [...catalog.blueprints].sort((a, b) => a.capabilities.length - b.capabilities.length);
  return (
    <div className="page">
      <h1>Blueprints</h1>
      <p className="lead">Complete applications to start from. They run without FORGE, and their code is yours.</p>
      <ul className="models">
        {all.map((item) => (
          <li key={item.id}>
            <a href={`#/blueprints/${item.id}`} {...(item === chosen ? { 'aria-current': 'true' as const } : {})}>
              <span className="model-view" aria-hidden="true"><Assembly small places catalog={catalog.capabilities} ids={item.capabilities} /></span>
              <strong>{item.title}</strong>
              <span>{item.description}</span>
              <small>{plural(item.capabilities.length, 'capability', 'capabilities')}, {plural(item.files.length, 'file')}</small>
            </a>
          </li>
        ))}
      </ul>
      <Detail key={chosen.id} item={chosen} catalog={catalog} />
      <section>
        <h2>How they differ</h2>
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
      </section>
    </div>
  );
}

function Detail({ item, catalog }: { item: Blueprint; catalog: PageProps['catalog'] }) {
  const port = item.settings.find((setting) => setting.path === 'http.port')?.default;
  return (
    <section className="detail" aria-label={item.title}>
      <div>
        <h2>{item.title}</h2>
        <p>{item.description}</p>
        <div className="actions"><a className="button primary" href={`#/create/${item.id}`}>Create from this</a></div>
        <Command>{`forge create my-app --blueprint ${item.id}`}</Command>
        <h3>What it needs to run</h3>
        <Facts>{[
          ['Node.js', catalog.node], ['Address', port !== undefined && `http://127.0.0.1:${String(port)}`], item.capabilities.includes('models') && ['Model', 'Ollama, or an endpoint like OpenAI’s'],
          item.capabilities.includes('storage') && ['Database', 'SQLite, built into Node.js'], ['Blueprint version', item.version], ['Scripts', <span className="mono">{Object.keys(item.scripts).join(', ')}</span>],
        ]}</Facts>
      </div>
      <div>
        <h3>Files it creates</h3>
        <p className="quiet">{plural(item.files.length, 'file')}, {size(item.files.reduce((sum, file) => sum + file.bytes, 0))}. {item.ownFiles} come from the blueprint itself.</p>
        <FileTree catalog={catalog} files={item.files} label={`Files of ${item.title}`} />
      </div>
      <div>
        <h3>Settings</h3>
        <p className="quiet">With the values it starts with. Change them in <code>config/local.json</code>.</p>
        <div className="scroll" role="region" aria-label={`Settings of ${item.title}`} tabIndex={0}><Settings settings={item.settings} /></div>
      </div>
    </section>
  );
}
