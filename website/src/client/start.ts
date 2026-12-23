import './common.ts';
import { blueprints, capabilities } from '../data.ts';
import { command } from '../pages/html.ts';
import { answer, count, extras } from '../pages/parts.ts';
import { goodName, recipe, withNeeds } from '../recipe.ts';
import { Stage } from '../scene/stage.ts';
import { say } from './common.ts';

const $ = <T extends HTMLElement>(id: string) => document.getElementById(id) as T;
const narrow = matchMedia('(max-width: 899px)');
const everything = capabilities.map((item) => item.id);

// The opening.
{
  const box = $('hero-stage');
  const ask = document.querySelector<HTMLElement>('.ask')!;
  const reply = document.querySelector<HTMLElement>('.reply')!;
  const lead = document.querySelector<HTMLElement>('.lead')!;
  const stage = new Stage(box, {
    capabilities, ids: blueprints[0]!.capabilities, labels: true, pitch: 26,
    room: () => {
      if (matchMedia('(max-width: 1099px)').matches) return [8, 4, 8, 4];
      const side = Math.max(300, box.clientWidth * 0.24);
      return [ask.offsetTop + ask.offsetHeight + 4 - box.offsetTop, side, 30, side + 24];
    },
    ends: () => [lead.offsetTop - 34, reply.offsetTop - 24],
    onSelect: (id) => explore(id, true),
  });
  stage.enter();
}

// The explorer.
const panel = $('panel');
const explorer = new Stage($('explorer-stage'), {
  capabilities, ids: everything, labels: true, ghosts: true, onSelect: (id) => explore(id),
  room: () => (narrow.matches ? [8, 4, 8, 4] : [34, 168, 30, 168]),
});
let chosen = '';
function explore(id: string, go = false): void {
  const inside = shown.includes(id) || id === 'foundation';
  if (!inside) show('all');
  chosen = id;
  explorer.select(id);
  for (const about of panel.querySelectorAll<HTMLElement>('[data-about]')) about.hidden = about.dataset['about'] !== id;
  for (const button of $('picker').querySelectorAll<HTMLElement>('[data-part]')) button.setAttribute('aria-pressed', String(button.dataset['part'] === id));
  if (go) document.querySelector('.bench')!.scrollIntoView({ behavior: matchMedia('(prefers-reduced-motion: reduce)').matches ? 'auto' : 'smooth' });
}
let shown = everything;
function show(value: string): void {
  shown = value === 'all' ? everything : blueprints.find((item) => item.id === value)!.capabilities;
  explorer.set(shown);
  document.querySelector<HTMLInputElement>(`[name=show][value="${value}"]`)!.checked = true;
  if (chosen && chosen !== 'foundation' && !shown.includes(chosen)) explore('foundation');
}
panel.classList.add('one');
explore('approvals');
document.addEventListener('click', (event) => {
  const part = (event.target as Element).closest<HTMLElement>('#architecture [data-part]')?.dataset['part'];
  if (!part) return;
  explore(part);
  // The button that was pressed is gone with its panel.
  if (panel.contains(event.target as Node)) panel.querySelector<HTMLElement>(`[data-about="${part}"] h3`)!.focus({ preventScroll: true });
});
for (const title of panel.querySelectorAll('h3')) title.tabIndex = -1;
document.querySelector('.controls')!.addEventListener('change', (event) => show((event.target as HTMLInputElement).value));
$('assemble').addEventListener('click', () => {
  const together = explorer.opened;
  explorer.open(together ? 0 : 1);
  $('assemble').setAttribute('aria-pressed', String(together));
  $('assemble').textContent = together ? 'Take apart' : 'Put together';
});

// The builder.
const names: Record<string, string> = { 'agent-harness': 'my-agent', 'local-ai-web': 'my-assistant', 'minimal-service': 'my-service' };
const forge = new Stage($('builder-stage'), { capabilities, ids: blueprints[0]!.capabilities, ghosts: true, open: 0.55, room: () => (narrow.matches ? [6, 4, 8, 4] : [16, 30, 16, 30]) });
let from = 'agent-harness';
let picked: string[] = [];
const plan = $<HTMLFormElement>('plan');
const field = $<HTMLInputElement>('project-name');
const help = $('name-help');
const usual = help.textContent!;
function update(all = true): void {
  const name = field.value.trim();
  const good = goodName(name);
  field.setAttribute('aria-invalid', String(!good));
  help.textContent = good ? usual : name === '' ? 'Give it a name, for example my-agent.' : 'Use only small letters, digits and hyphens, with a letter first and no hyphen at the end.';
  const made = recipe(from, picked, good ? name : names[from]!);
  $('command').querySelector('code')!.innerHTML = command(made.command).text;
  $('command').classList.toggle('waits', !good);
  $('command').querySelector('button')!.disabled = !good;
  if (!all) return;
  const focused = document.activeElement instanceof HTMLInputElement && document.activeElement.name === 'with' ? document.activeElement.value : undefined;
  $('extras').innerHTML = extras(from, picked).text;
  if (focused) $('extras').querySelector<HTMLInputElement>(`[value="${focused}"]`)?.focus({ preventScroll: true });
  $('answer').innerHTML = answer(made).text;
  const added = made.capabilities.length - made.blueprint.capabilities.length;
  $('summary').innerHTML = `<strong>${made.blueprint.title}</strong> with ${count(made.capabilities.length, 'capability', 'capabilities')} on the foundation${added ? `, ${added} of them added by you` : ''}`;
  forge.set(made.capabilities);
}
plan.addEventListener('submit', (event) => event.preventDefault());
plan.addEventListener('input', (event) => {
  const input = event.target as HTMLInputElement;
  if (input === field) return update(false);
  if (input.name === 'blueprint') {
    if (field.value === names[from]) field.value = names[input.value]!;
    from = input.value;
    picked = [];
  } else {
    picked = input.checked ? [...picked, input.value] : picked.filter((id) => id !== input.value);
    const brought = withNeeds([input.value]).filter((id) => id !== input.value && !recipe(from, picked.filter((other) => other !== input.value), 'x').capabilities.includes(id));
    if (input.checked && brought.length) say(`Also added: ${brought.map((id) => capabilities.find((item) => item.id === id)!.title).join(', ')}`);
  }
  update();
});
// A browser may bring back what was entered before the page was loaded again.
plan.reset();
