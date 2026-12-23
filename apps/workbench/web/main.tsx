import { Component, StrictMode, useEffect, useRef, useState, type ReactNode } from 'react';
import { createRoot } from 'react-dom/client';
import { useApi, type Catalog, type Session } from './api.ts';
import { Blueprints } from './blueprints.tsx';
import { Capabilities } from './capabilities.tsx';
import { Doctor, Releases } from './checks.tsx';
import { Create } from './create.tsx';
import { HowItWorks } from './intro.tsx';
import { OperationsPage } from './operations.tsx';
import { Overview } from './overview.tsx';
import { Palette } from './palette.tsx';
import { Await, Command, Problem, Wordmark } from './parts.tsx';
import { Projects } from './projects.tsx';

const PAGES = { overview: ['Overview', Overview], projects: ['Projects', Projects], blueprints: ['Blueprints', Blueprints], capabilities: ['Capabilities', Capabilities], operations: ['Operations', OperationsPage], doctor: ['Doctor', Doctor], releases: ['Releases', Releases] } as const;
const ALL = { ...PAGES, create: ['Create', Create] } as const;
type PageName = keyof typeof ALL;
const MAC = /mac/i.test(navigator.platform);

/** A page that breaks says so, and leaves the others usable. */
class Boundary extends Component<{ children: ReactNode }, { message?: string }> {
  override state: { message?: string } = {};
  static getDerivedStateFromError = (error: unknown) => ({ message: error instanceof Error ? error.message : String(error) });
  override render() {
    return this.state.message === undefined ? this.props.children : <div className="page"><h1>Something broke here</h1><Problem error={{ message: this.state.message, hint: 'Try again, or reload. Everything here is also available from the forge command.' }} retry={() => this.setState({ message: undefined! })} /></div>;
  }
}

function useAddress(): [PageName, string[]] {
  const [hash, setHash] = useState(location.hash);
  useEffect(() => {
    const update = () => setHash(location.hash);
    addEventListener('hashchange', update);
    return () => removeEventListener('hashchange', update);
  }, []);
  const [name = '', ...rest] = hash.replace(/^#\/?/, '').split('/').filter(Boolean);
  return [Object.hasOwn(ALL, name) ? (name as PageName) : 'overview', rest];
}

function Workbench() {
  const session = useApi<Session>('/api/session');
  const signedIn = session.data !== undefined;
  const catalog = useApi<Catalog>(signedIn ? '/api/catalog' : undefined);
  const [page, rest] = useAddress();
  const [message, setMessage] = useState('');
  const [searching, setSearching] = useState(false);
  const [helping, setHelping] = useState(false);
  const help = () => setHelping(true);
  const main = useRef<HTMLElement>(null);
  const first = useRef(true);
  const [title, Page] = ALL[page];
  // One project is a page of its own. A chosen capability or record is not.
  const place = page === 'projects' ? `projects/${rest[0] === 'add' ? '' : rest[0] ?? ''}` : page === 'blueprints' || page === 'create' ? `${page}/${rest[0] ?? ''}` : page;
  useEffect(() => {
    document.title = `${title} - FORGE workbench`;
    // After moving to another page, a keyboard or screen reader continues at its content.
    if (!first.current) (main.current?.focus({ preventScroll: true }), scrollTo(0, 0));
    first.current = false;
  }, [place]);
  useEffect(() => {
    if (!message) return;
    const timer = setTimeout(() => setMessage(''), 5000);
    return () => clearTimeout(timer);
  }, [message]);
  useEffect(() => {
    const open = (event: KeyboardEvent) => {
      if (event.key.toLowerCase() === 'k' && (MAC ? event.metaKey : event.ctrlKey) && !event.shiftKey && !event.altKey) (event.preventDefault(), setSearching(true));
    };
    addEventListener('keydown', open);
    return () => removeEventListener('keydown', open);
  }, []);

  if (session.error?.status === 401) {
    return (
      <main className="closed">
        <Wordmark />
        <h1>Open the link from your terminal</h1>
        <p>The workbench belongs to the person who started it. Start it, and open the link it prints. A link works in the tab where you open it, until the workbench stops.</p>
        <Command>forge workbench</Command>
      </main>
    );
  }
  return (
    <>
      <a className="skip" href="#main" onClick={(event) => (event.preventDefault(), main.current?.focus())}>Skip to content</a>
      <header>
        <a className="home" href="#/overview" aria-label="FORGE workbench, overview"><Wordmark /></a>
        <nav aria-label="Main">
          {Object.entries(PAGES).map(([name, [label]]) => <a key={name} href={`#/${name}`} {...(name === page ? { 'aria-current': 'page' as const } : {})}>{label}</a>)}
        </nav>
        <button className="plain" onClick={help}>How it works</button>
        <button className="goto" onClick={() => setSearching(true)} aria-keyshortcuts={MAC ? 'Meta+K' : 'Control+K'} title="Go to any page, project, capability or blueprint">Search <kbd>{MAC ? '⌘K' : 'Ctrl K'}</kbd></button>
        <a className="button primary new" href="#/create">Create an application</a>
      </header>
      <main id="main" ref={main} tabIndex={-1} key={place}>
        <Await from={session}>{(data) => <Await from={catalog}>{(all) => <Boundary><Page catalog={all} session={data} say={setMessage} rest={rest} help={help} /></Boundary>}</Await>}</Await>
      </main>
      {searching && catalog.data && <Palette catalog={catalog.data} pages={Object.entries(PAGES).map(([name, [label]]) => [name, label])} help={help} close={() => setSearching(false)} />}
      {helping && <HowItWorks close={() => setHelping(false)} />}
      <div className="toast" role="status">{message && <p>{message}</p>}</div>
    </>
  );
}

createRoot(document.getElementById('root')!).render(<StrictMode><Boundary><Workbench /></Boundary></StrictMode>);
