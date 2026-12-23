import { useEffect, useRef, useState } from 'react';
import { useApi, type Catalog, type Project } from './api.ts';

interface Entry { group: string; title: string; href?: string; run?: () => void; words?: string }

/** Goes anywhere from the keyboard: pages, projects, capabilities, blueprints. */
export function Palette({ catalog, pages, help, close }: { catalog: Catalog; pages: Array<[name: string, title: string]>; help: () => void; close: () => void }) {
  const dialog = useRef<HTMLDialogElement>(null);
  const [query, setQuery] = useState('');
  const [at, setAt] = useState(0);
  const projects = useApi<{ projects: Project[] }>('/api/projects').data?.projects ?? [];
  useEffect(() => {
    dialog.current?.showModal();
  }, []);
  const entries: Entry[] = [
    { group: 'Go to', title: 'Create an application', href: '#/create', words: 'new project start' },
    { group: 'Go to', title: 'How FORGE works', run: help, words: 'help learn introduction' },
    { group: 'Go to', title: 'Add an existing project', href: '#/projects/add', words: 'open register folder' },
    ...pages.map(([name, title]) => ({ group: 'Go to', title, href: `#/${name}` })),
    ...projects.flatMap((item) => [
      { group: 'Projects', title: item.name, href: `#/projects/${item.id}`, words: item.path },
      ...(item.problem ? [] : [['View operations of', 'operations'], ['Diagnostics of', 'doctor'], ['Release readiness of', 'releases']].map(([verb, page]) => ({ group: 'Projects', title: `${verb} ${item.name}`, href: `#/${page}/${item.id}` }))),
    ]),
    ...catalog.capabilities.map((item) => ({ group: 'Capabilities', title: item.title, href: `#/capabilities/${item.id}`, words: `${item.id} ${item.description} ${item.guide.plain} ${item.guide.usefulFor.join(' ')}` })),
    ...catalog.blueprints.map((item) => ({ group: 'Blueprints', title: item.title, href: `#/blueprints/${item.id}`, words: `${item.id} ${item.description} ${item.guide.plain}` })),
  ];
  const words = query.toLowerCase().split(/\s+/).filter(Boolean);
  const found = entries.filter((item) => words.every((word) => `${item.title} ${item.group} ${item.words ?? ''}`.toLowerCase().includes(word)));
  const current = Math.min(at, found.length - 1);
  const go = (entry: Entry | undefined) => {
    if (!entry) return;
    dialog.current?.close();
    if (entry.href) location.hash = entry.href;
    entry.run?.();
  };
  useEffect(() => {
    // Newer browsers answer with a promise, which React would take for a clean-up function.
    void document.getElementById(`go-${current}`)?.scrollIntoView({ block: 'nearest' });
  }, [current]);
  return (
    <dialog ref={dialog} className="palette" aria-label="Search" onClose={close} onClick={(event) => event.target === dialog.current && dialog.current?.close()}>
      <input
        role="combobox" aria-label="Search" aria-expanded="true" aria-controls="go" aria-activedescendant={found.length ? `go-${current}` : undefined} placeholder="Search pages, projects, capabilities and blueprints" value={query} autoFocus spellCheck={false} autoComplete="off"
        onChange={(event) => (setQuery(event.target.value), setAt(0))}
        onKeyDown={(event) => {
          const move = { ArrowDown: 1, ArrowUp: -1 }[event.key];
          if (move && found.length) (event.preventDefault(), setAt((current + move + found.length) % found.length));
          if (event.key === 'Enter') (event.preventDefault(), go(found[current]));
        }}
      />
      <ul id="go" role="listbox" aria-label="Places">
        {found.map((item, i) => <li key={item.group + item.title} id={`go-${i}`} role="option" aria-selected={i === current} onPointerMove={() => setAt(i)} onClick={() => go(item)}>{item.title}<span>{item.group}</span></li>)}
      </ul>
      {found.length === 0 && <p role="status">Nothing matches “{query}”.</p>}
    </dialog>
  );
}
