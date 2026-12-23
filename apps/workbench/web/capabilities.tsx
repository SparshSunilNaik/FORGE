import { useEffect, useRef, useState } from 'react';
import { Glyph } from './glyphs.tsx';
import { CapabilityPanel, Stage } from './parts.tsx';
import type { PageProps } from './projects.tsx';
import { levelOf } from './plan.ts';

export function Capabilities({ catalog, rest }: PageProps) {
  const chosen = catalog.capabilities.find((item) => item.id === rest[0])?.id;
  const [query, setQuery] = useState('');
  const packages = useRef<HTMLElement>(null);
  const select = (id: string) => void (location.hash = `#/capabilities/${id === chosen ? '' : id}`);
  useEffect(() => {
    if (rest[0] === 'packages') packages.current?.scrollIntoView();
  }, [rest[0]]);
  const words = query.trim().toLowerCase();
  const found = [...catalog.capabilities]
    .sort((a, b) => levelOf(catalog.capabilities, b.id) - levelOf(catalog.capabilities, a.id) || a.title.localeCompare(b.title))
    .filter((item) => [item.id, item.title, item.description, ...item.brings, ...item.files.map((file) => file.path), ...item.settings.map((setting) => setting.path)].join(' ').toLowerCase().includes(words));
  return (
    <>
      <div className="split explorer">
        <section className="finder" aria-label="Find a capability">
          <h1>Capabilities</h1>
          <label className="search"><span className="hidden">Search</span><input type="search" value={query} onChange={(event) => setQuery(event.target.value)} placeholder="Name, file or setting" /></label>
          <ul aria-label="Found capabilities">
            {found.map((item) => <li key={item.id}><a href={`#/capabilities/${item.id}`} {...(item.id === chosen ? { 'aria-current': 'true' as const } : {})}><Glyph id={item.id} />{item.title}</a></li>)}
          </ul>
          {found.length === 0 && <p className="quiet" role="status">Nothing in FORGE {catalog.version} matches “{query}”.</p>}
        </section>
        <Stage catalog={catalog} ids={catalog.capabilities.map((item) => item.id)} selected={chosen} onSelect={select} entrance />
        <aside className="inspector">
          {chosen ? <CapabilityPanel catalog={catalog} id={chosen} onSelect={select} onClose={() => select(chosen)} /> : (
            <section className="panel">
              <h2>How to read it</h2>
              <p>Each part stands directly above the parts it needs. The rods between them are the dependencies in the registry.</p>
              <p>Choose a part. What it needs lights up below it, and what uses it is outlined above.</p>
            </section>
          )}
        </aside>
      </div>
      <section className="page" ref={packages}>
        <h2>SDK packages</h2>
        <p className="lead">A capability is something you add to an application. A package is a library that its code imports. One package can serve many capabilities, and some serve none directly.</p>
        <ul className="legend"><li><i className="pin direct" /> Imported by the capability</li><li><i className="pin along" /> Comes along with another package</li></ul>
        <div className="table" role="region" aria-label="Packages by capability" tabIndex={0}>
          <table className="patch">
            <thead><tr><th scope="col">Package</th>{catalog.capabilities.map((item) => <th key={item.id} scope="col" className={item.id === chosen ? 'on' : ''}><a href={`#/capabilities/${item.id}`} title={item.title}><Glyph id={item.id} /><span className="hidden">{item.title}</span></a></th>)}<th scope="col">Needs from npm</th></tr></thead>
            <tbody>
              {catalog.packages.map((item) => (
                <tr key={item.id}>
                  <th scope="row"><code>{item.id}</code></th>
                  {catalog.capabilities.map((other) => {
                    const how = other.brings.includes(item.id) ? 'direct' : other.packages.includes(item.id) ? 'along' : '';
                    return <td key={other.id} className={other.id === chosen ? 'on' : ''}>{how ? <><i className={`pin ${how}`} /><span className="hidden">{how === 'direct' ? 'Imported' : 'Along'}</span></> : <span className="hidden">No</span>}</td>;
                  })}
                  <td className="mono quiet">{item.external.join(', ') || 'nothing'}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      </section>
    </>
  );
}
