// What every page has: the menu, copying and tabs.
export const say = (text: string) => {
  const box = document.getElementById('said')!;
  box.textContent = '';
  requestAnimationFrame(() => (box.textContent = text));
};

const menu = document.querySelector<HTMLButtonElement>('.menu')!;
const nav = document.getElementById('nav')!;
const toggle = (open: boolean) => {
  menu.setAttribute('aria-expanded', String(open));
  nav.classList.toggle('open', open);
};
menu.addEventListener('click', () => toggle(menu.getAttribute('aria-expanded') !== 'true'));
nav.addEventListener('click', (event) => (event.target as Element).closest('a') && toggle(false));
document.addEventListener('keydown', (event) => {
  if (event.key !== 'Escape' || menu.getAttribute('aria-expanded') !== 'true') return;
  toggle(false);
  menu.focus();
});

document.addEventListener('click', (event) => {
  const button = (event.target as Element).closest<HTMLButtonElement>('[data-copy]');
  if (!button) return;
  const text = button.closest('.code')!.querySelector('code')!.textContent!;
  const label = button.firstChild!;
  const show = (word: string) => {
    label.textContent = word;
    say(word === 'Copied' ? 'Copied' : 'Copying did not work. The text is selected.');
    setTimeout(() => (label.textContent = 'Copy'), 1800);
  };
  navigator.clipboard.writeText(text).then(() => show('Copied'), () => {
    getSelection()!.selectAllChildren(button.closest('.code')!.querySelector('code')!);
    show('Selected');
  });
});

for (const list of document.querySelectorAll('[role=tablist]')) {
  const all = [...list.querySelectorAll<HTMLButtonElement>('[role=tab]')];
  const choose = (chosen: HTMLButtonElement, focus = false) => {
    for (const tab of all) {
      const own = tab === chosen;
      tab.setAttribute('aria-selected', String(own));
      tab.tabIndex = own ? 0 : -1;
      document.getElementById(tab.getAttribute('aria-controls')!)!.hidden = !own;
    }
    if (focus) chosen.focus({ preventScroll: true });
    // Only the list moves sideways, never the page.
    list.scrollTo({ left: chosen.offsetLeft - 40, behavior: 'smooth' });
  };
  list.addEventListener('click', (event) => {
    const tab = (event.target as Element).closest<HTMLButtonElement>('[role=tab]');
    if (tab) choose(tab);
  });
  list.addEventListener('keydown', (event) => {
    const key = (event as KeyboardEvent).key;
    const at = all.indexOf(document.activeElement as HTMLButtonElement);
    const next = key === 'ArrowRight' ? at + 1 : key === 'ArrowLeft' ? at - 1 : key === 'Home' ? 0 : key === 'End' ? all.length - 1 : undefined;
    if (at < 0 || next === undefined) return;
    event.preventDefault();
    choose(all[(next + all.length) % all.length]!, true);
  });
}
