import { useEffect, useRef, useState } from 'react';

const STEPS: Array<[title: string, text: string]> = [
  ['Choose a blueprint', 'A blueprint is a complete application to start from, such as an AI agent.'],
  ['Add capabilities', 'These are tested parts that many applications need, such as storage, sign-in or background jobs.'],
  ['Create it', 'FORGE writes the files into a new folder. The application runs without FORGE, and the code is yours.'],
  ['Look after it here', 'The workbench shows the projects that you create or add. It never searches your disk.'],
];
const Steps = () => <ol className="how">{STEPS.map(([title, text]) => <li key={title}><strong>{title}</strong><p>{text}</p></li>)}</ol>;
const More = () => <p className="quiet">The <code>forge</code> command does all of this in a terminal too, and more. “forge --help” lists it.</p>;

const SEEN = 'forge-intro-seen';
/** Greets a person once. Afterwards the same text is behind "How FORGE works". */
export function Welcome() {
  const [open, setOpen] = useState(() => localStorage.getItem(SEEN) === null);
  if (!open) return null;
  return (
    <section className="welcome" aria-label="How FORGE works">
      <h2>New here? This is how FORGE works</h2>
      <Steps />
      <button onClick={() => (localStorage.setItem(SEEN, '1'), setOpen(false))}>Got it</button>
    </section>
  );
}

export function HowItWorks({ close }: { close: () => void }) {
  const dialog = useRef<HTMLDialogElement>(null);
  useEffect(() => {
    dialog.current?.showModal();
  }, []);
  return (
    <dialog ref={dialog} className="ask wide" aria-label="How FORGE works" onClose={close}>
      <h2>How FORGE works</h2>
      <p>FORGE is a reusable base for building applications, above all ones that use AI.</p>
      <Steps />
      <More />
      <div className="actions"><a className="button primary" href="#/create" onClick={() => dialog.current?.close()}>Create an application</a><button onClick={() => dialog.current?.close()}>Close</button></div>
    </dialog>
  );
}
