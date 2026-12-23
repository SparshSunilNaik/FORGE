import { StrictMode, useEffect, useRef, useState } from 'react';
import { createRoot } from 'react-dom/client';
import { setCsrf, useApi, type Catalog, type Session } from './api.ts';
import { Blueprints, Capabilities, Doctor, OperationsPage, Overview, Projects, Releases } from './pages.tsx';
import { Await, Command, Wordmark } from './parts.tsx';

const PAGES = { overview: ['Overview', Overview], projects: ['Projects', Projects], blueprints: ['Blueprints', Blueprints], capabilities: ['Capabilities', Capabilities], operations: ['Operations', OperationsPage], doctor: ['Doctor', Doctor], releases: ['Releases', Releases] } as const;
type PageName = keyof typeof PAGES;

function useAddress(): [PageName, string[]] {
  const [hash, setHash] = useState(location.hash);
  useEffect(() => {
    const update = () => setHash(location.hash);
    addEventListener('hashchange', update);
    return () => removeEventListener('hashchange', update);
  }, []);
  const [name = '', ...rest] = hash.replace(/^#\/?/, '').split('/').filter(Boolean);
  return [Object.hasOwn(PAGES, name) ? (name as PageName) : 'overview', rest];
}

function Workbench() {
  const session = useApi<Session>('/api/session');
  const signedIn = session.data !== undefined;
  if (session.data) setCsrf(session.data.csrfToken);
  const catalog = useApi<Catalog>(signedIn ? '/api/catalog' : undefined);
  const [page, rest] = useAddress();
  const [message, setMessage] = useState('');
  const main = useRef<HTMLElement>(null);
  const first = useRef(true);
  const [title, Page] = PAGES[page];
  useEffect(() => {
    document.title = `${title} - FORGE workbench`;
    // After moving to another page, a keyboard or screen reader continues at its content.
    if (!first.current) main.current?.focus();
    first.current = false;
  }, [page]);
  useEffect(() => {
    if (!message) return;
    const timer = setTimeout(() => setMessage(''), 5000);
    return () => clearTimeout(timer);
  }, [message]);

  if (session.error?.status === 401) {
    return (
      <main className="closed">
        <Wordmark />
        <h1>Open the link from your terminal</h1>
        <p>The workbench belongs to the person who started it. Start it, and open the link it prints. The link signs this browser in.</p>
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
      </header>
      <main id="main" ref={main} tabIndex={-1}>
        <Await from={session}>{(data) => <Await from={catalog}>{(all) => <Page catalog={all} session={data} say={setMessage} rest={rest} />}</Await>}</Await>
      </main>
      <div className="toast" role="status">{message && <p>{message}</p>}</div>
    </>
  );
}

createRoot(document.getElementById('root')!).render(<StrictMode><Workbench /></StrictMode>);
