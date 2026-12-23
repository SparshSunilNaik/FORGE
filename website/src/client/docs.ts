import './common.ts';

// The filter of the reference.
const filter = document.getElementById('filter') as HTMLInputElement | null;
if (filter) {
  const entries = [...document.querySelectorAll<HTMLElement>('[data-entry]')];
  const none = document.getElementById('none')!;
  const apply = () => {
    const words = filter.value.toLowerCase().split(/\s+/).filter(Boolean);
    let found = 0;
    for (const entry of entries) {
      const fits = words.every((word) => entry.dataset['entry']!.includes(word));
      entry.hidden = !fits;
      if (fits) found++;
    }
    none.textContent = words.length ? (found ? `${found} of ${entries.length} fit` : 'Nothing fits. Try a shorter word, such as “backup” or “token”.') : `${entries.length} entries`;
  };
  filter.addEventListener('input', apply);
  apply();
  const open = () => {
    const target = location.hash && document.getElementById(location.hash.slice(1));
    if (target) target.querySelector('details')?.setAttribute('open', '');
  };
  addEventListener('hashchange', open);
  open();
}

// The search in the documentation.
const search = document.getElementById('search') as HTMLInputElement | null;
if (search) {
  interface Entry { page: string; title: string; text: string; url: string }
  const box = document.getElementById('found')!;
  let index: Promise<Entry[]> | undefined;
  const load = () => (index ??= fetch(search.dataset['index']!).then((answer) => answer.json() as Promise<Entry[]>));
  search.addEventListener('focus', () => void load());
  search.addEventListener('input', async () => {
    const asked = search.value.trim().toLowerCase();
    const words = asked.split(/\s+/).filter(Boolean);
    if (!words.length) return box.replaceChildren();
    const entries = await load();
    if (search.value.trim().toLowerCase() !== asked) return;
    const rank = ({ title, text }: Entry) => {
      const [head, body] = [title.toLowerCase(), text.toLowerCase()];
      return words.every((word) => head.includes(word) || body.includes(word)) ? words.reduce((sum, word) => sum + (head.includes(word) ? 10 : 0) + (body.includes(word) ? 1 : 0), 0) : 0;
    };
    const best = entries.map((entry) => ({ entry, rank: rank(entry) })).filter((item) => item.rank).sort((a, b) => b.rank - a.rank).slice(0, 8);
    const note = document.createElement('p');
    note.textContent = best.length ? `${best.length === 8 ? 'The best 8 places' : best.length === 1 ? '1 place' : `${best.length} places`} for “${search.value.trim()}”` : `Nothing about “${search.value.trim()}”. Try one word less.`;
    const list = document.createElement('ul');
    for (const { entry } of best) {
      const link = document.createElement('a');
      link.href = entry.url;
      const name = document.createElement('strong');
      name.textContent = entry.title;
      const where = document.createElement('span');
      const at = Math.max(0, entry.text.toLowerCase().indexOf(words[0]!) - 50);
      where.textContent = `${entry.page === entry.title ? '' : `${entry.page}: `}${at ? '… ' : ''}${entry.text.slice(at, at + 130)}`;
      link.append(name, where);
      const item = document.createElement('li');
      item.append(link);
      list.append(item);
    }
    box.replaceChildren(note, list);
  });
}
