const $ = (id) => document.getElementById(id);
const main = $('main');
// Kept in this tab. Unlike a cookie, it is not sent to other servers on this computer.
const TOKEN = 'session-token';
let session;
let timer;

function say(text) {
  $('notice').textContent = text;
  $('notice').hidden = !text;
}

async function api(path, { method = 'GET', body } = {}) {
  let response;
  try {
    response = await fetch(path, {
      method,
      headers: { ...(sessionStorage.getItem(TOKEN) ? { authorization: `Bearer ${sessionStorage.getItem(TOKEN)}` } : {}), ...(body ? { 'content-type': 'application/json' } : {}) },
      ...(body ? { body: JSON.stringify(body) } : {}),
    });
  } catch {
    throw new Error('The application is not answering. Check that it is still running.');
  }
  const data = response.status === 204 ? undefined : await response.json().catch(() => ({}));
  if (!response.ok) throw Object.assign(new Error([data?.error?.message ?? `The request failed (${response.status}).`, data?.error?.hint].filter(Boolean).join(' ')), { status: response.status });
  return data;
}

function el(tag, props = {}, ...children) {
  const { dataset, ...rest } = props;
  const node = Object.assign(document.createElement(tag), rest);
  Object.assign(node.dataset, dataset ?? {});
  node.append(...children.flat().filter((child) => child !== null && child !== undefined && child !== false));
  return node;
}
const field = (label, input) => el('div', {}, el('label', { htmlFor: input.id }, label), input);
const words = { queued: 'Queued', running: 'Running', waiting: 'Waiting for approval', succeeded: 'Finished', failed: 'Failed', cancelled: 'Cancelled', pending: 'Waiting for a decision', approved: 'Approved', denied: 'Refused', expired: 'Ran out of time', executing: 'Running now', executed: 'Approved and done', interrupted: 'Interrupted, check the effect', success: 'Success', failure: 'Failure' };
const status = (value) => el('span', { className: `status ${value}` }, words[value] ?? value);
const when = (iso) => el('time', { dateTime: iso, title: iso }, new Date(iso).toLocaleString([], { dateStyle: 'medium', timeStyle: 'short' }));
/** Exact JSON, in which characters that a page would not show, or that reorder text, are spelled out. */
const exact = (value) => JSON.stringify(value, null, 2).replace(/[\u007f-\u00a0\u00ad\u034f\u061c\u115f\u1160\u17b4\u17b5\u180e\u2000-\u200f\u2028-\u202f\u205f-\u206f\u3000\u3164\ufe00-\ufe0f\ufeff\uffa0\ufff0-\ufffb]|\udb40[\udc00-\uddef]/g, (text) => [...Array(text.length).keys()].map((i) => `\\u${text.charCodeAt(i).toString(16).padStart(4, '0')}`).join(''));
const pretty = (value) => (typeof value === 'string' ? value : JSON.stringify(value, null, 2));

async function attempt(action) {
  say('');
  try {
    await action();
  } catch (error) {
    if (error.status === 401 && session) {
      session = undefined;
      showLogin();
      say('Your session has ended. Sign in again.');
    } else say(error.message);
  }
}

function showLogin() {
  clearTimeout(timer);
  sessionStorage.removeItem(TOKEN);
  $('nav').hidden = $('logout').hidden = true;
  const username = el('input', { id: 'username', autocomplete: 'username', required: true });
  const password = el('input', { id: 'password', type: 'password', autocomplete: 'current-password', required: true });
  const form = el('form', { className: 'login' }, el('h2', {}, 'Sign in'), field('Username', username), field('Password', password), el('button', { className: 'primary' }, 'Sign in'),
    el('p', { className: 'quiet' }, 'Accounts are created on the server with “npm run admin”.'));
  form.onsubmit = (event) => {
    event.preventDefault();
    attempt(async () => {
      const { token } = await api('/api/login', { method: 'POST', body: { username: username.value, password: password.value } });
      sessionStorage.setItem(TOKEN, token);
      await begin();
    });
  };
  main.replaceChildren(form);
  username.focus();
}

const views = {
  async runs() {
    const [{ runs }, { models }] = await Promise.all([api('/api/runs'), session.can.create ? api('/api/models').catch(() => ({ models: [] })) : { models: [] }]);
    const list = el('div', { className: 'table', id: 'list' });
    const fill = (items) =>
      list.replaceChildren(
        items.length
          ? el('table', {}, el('thead', {}, el('tr', {}, ['Goal', 'Status', 'Started'].map((text) => el('th', { scope: 'col' }, text)))),
              el('tbody', {}, items.map((run) => el('tr', {}, el('td', { className: 'goal' }, el('a', { href: `#runs/${run.id}` }, run.goal.slice(0, 200))), el('td', {}, status(run.status)), el('td', {}, when(run.createdAt))))))
          : el('p', { className: 'quiet' }, 'No runs yet.'),
      );
    fill(runs);
    let form;
    if (session.can.create) {
      const goal = el('textarea', { id: 'goal', rows: 1, required: true, maxLength: 20000 });
      const model = el('select', { id: 'model' }, models.length ? models.map(({ id }) => el('option', { value: id }, id)) : el('option', { value: '' }, 'The configured model'));
      form = el('form', { className: 'new' }, field('What should the agent do?', goal), field('Model', model), el('button', { className: 'primary' }, 'Start run'));
      form.onsubmit = (event) => {
        event.preventDefault();
        attempt(async () => {
          const run = await api('/api/runs', { method: 'POST', body: { goal: goal.value, ...(model.value ? { model: model.value } : {}) } });
          location.hash = `runs/${run.id}`;
        });
      };
    }
    main.replaceChildren(el('h2', {}, 'Runs'), ...(form ? [form] : []), list);
    return async () => fill((await api('/api/runs')).runs);
  },

  async run(id) {
    let last;
    const refresh = async () => {
      const run = await api(`/api/runs/${id}`);
      if (last === JSON.stringify(run)) return;
      last = JSON.stringify(run);
      const active = ['queued', 'running', 'waiting'].includes(run.status);
      const outcome = (call) => {
        if (!call.outcome) return el('p', { className: 'quiet' }, call.status === 'waiting' ? el('a', { href: '#approvals' }, 'Waiting for approval') : 'Running');
        const { outcome: result } = call;
        if (result.status === 'ok') return el('details', {}, el('summary', {}, 'Result'), el('pre', { tabIndex: 0 }, pretty(result.output)));
        return el('p', { className: 'status failed' }, result.error?.message ?? result.reason);
      };
      const calls = [...run.calls];
      const steps = run.messages.filter((message) => message.role === 'assistant').flatMap((message) => [
        ...(message.content && !(message.content === run.answer) ? [el('li', {}, el('p', { className: 'text' }, message.content))] : []),
        ...(message.toolCalls ?? []).map(() => calls.shift()).filter(Boolean).map((call) => el('li', { className: 'call' }, el('h3', {}, call.tool), el('pre', { tabIndex: 0 }, pretty(call.args)), outcome(call))),
      ]);
      const stop = el('button', { type: 'button', onclick: () => attempt(async () => (await api(`/api/runs/${id}/cancel`, { method: 'POST' }), await refresh())) }, 'Cancel run');
      main.replaceChildren(
        el('p', {}, el('a', { href: '#runs' }, 'All runs')),
        el('h2', {}, run.goal),
        el('div', { className: 'run-head' }, status(run.status), el('span', { className: 'quiet' }, `${run.model}, ${run.steps} ${run.steps === 1 ? 'step' : 'steps'}`), when(run.createdAt), active && stop),
        el('ol', { className: 'steps' }, steps, run.answer && el('li', {}, el('p', { className: 'text answer' }, run.answer)), run.error && el('li', {}, el('p', { className: 'status failed' }, run.error.message))),
      );
      $('announcer').textContent = words[run.status];
    };
    await refresh();
    return refresh;
  },

  async approvals() {
    let last;
    const refresh = async () => {
      const { approvals } = await api('/api/approvals');
      const text = JSON.stringify(approvals.map(({ id, status: state }) => [id, state]));
      if (last === text) return;
      last = text;
      const card = (approval) => {
        const note = el('input', { id: `note-${approval.id}`, maxLength: 1000 });
        const deciding = approval.status === 'pending' && session.can.decide;
        const args = el('pre', { tabIndex: 0 }, exact(approval.display));
        let seen;
        const approve = el('button', { type: 'button', className: 'primary', disabled: approval.masked, onclick: () => decide('approve') }, 'Approve');
        const show = el('button', { type: 'button', onclick: () => attempt(async () => {
          const all = await api(`/api/approvals/${approval.id}/arguments`);
          args.textContent = exact(all.args);
          seen = all.seen;
          approve.disabled = false;
          hidden.replaceChildren('These are the exact arguments, including anything secret in them.');
          args.focus();
        }) }, 'Show the exact arguments');
        const hidden = el('div', { className: 'hidden-part' }, el('p', {}, deciding ? 'Something here looks like a secret or is very long, so it was left out. Look at the exact arguments before you approve.' : 'Something here looks like a secret or is very long, so it was left out.'), deciding && show);
        const decide = (decision) => attempt(async () => {
          await api(`/api/approvals/${approval.id}/decide`, { method: 'POST', body: { decision, digest: approval.digest, ...(seen ? { seen } : {}), ...(note.value ? { note: note.value } : {}) } });
          $('announcer').textContent = decision === 'approve' ? 'Approved.' : 'Refused.';
          await refresh();
          main.focus();
        });
        return el('section', { className: 'request' }, el('h3', {}, approval.action.replace(/^tool:/, '')),
          el('dl', {}, el('dt', {}, 'Status'), el('dd', {}, status(approval.status)), el('dt', {}, 'Risk'), el('dd', {}, approval.risk), el('dt', {}, 'Asked by'), el('dd', {}, `${approval.requester.id} for ${approval.requester.onBehalfOf ?? 'itself'}`),
            approval.reason && el('dt', {}, 'Reason'), approval.reason && el('dd', {}, approval.reason),
            approval.status === 'pending' && el('dt', {}, 'Decide before'), approval.status === 'pending' && el('dd', {}, when(approval.expiresAt)),
            approval.decision && el('dt', {}, 'Decided by'), approval.decision && el('dd', {}, `${approval.decision.approver.id}${approval.decision.note ? `: ${approval.decision.note}` : ''}`)),
          approval.masked && hidden, args,
          deciding && el('div', { className: 'decide' }, field('Note for the agent (optional)', note), approve, el('button', { type: 'button', onclick: () => decide('deny') }, 'Refuse')));
      };
      const [open, closed] = [approvals.filter((item) => item.status === 'pending'), approvals.filter((item) => item.status !== 'pending')];
      main.replaceChildren(el('h2', {}, 'Approvals'), ...(open.length ? open.map(card) : [el('p', { className: 'quiet' }, 'Nothing is waiting for a decision.')]),
        ...(closed.length ? [el('details', {}, el('summary', {}, `Earlier requests (${closed.length})`), closed.map(card))] : []));
    };
    await refresh();
    return refresh;
  },

  async audit(correlationId) {
    const rows = el('tbody');
    const more = el('button', { type: 'button' }, 'Show older');
    let cursor;
    const load = async () => {
      const query = new URLSearchParams({ limit: 50, ...(cursor ? { cursor } : {}), ...(correlationId ? { correlationId } : {}) });
      const { events, next } = await api(`/api/audit?${query}`);
      cursor = next;
      more.hidden = !next;
      rows.append(...events.map((event) => el('tr', {}, el('td', {}, when(event.at)), el('td', {}, event.action), el('td', {}, status(event.outcome)), el('td', {}, event.actor.onBehalfOf ? `${event.actor.id} for ${event.actor.onBehalfOf}` : event.actor.id),
        el('td', {}, event.resource ? `${event.resource.type} ${event.resource.id}` : ''), el('td', {}, el('a', { href: `#audit/${event.correlationId}` }, 'Related')))));
    };
    more.onclick = () => attempt(load);
    await load();
    main.replaceChildren(el('h2', {}, correlationId ? 'Related events' : 'Audit log'), ...(correlationId ? [el('p', {}, el('a', { href: '#audit' }, 'All events'))] : []),
      el('div', { className: 'table' }, el('table', {}, el('thead', {}, el('tr', {}, ['Time', 'Action', 'Outcome', 'Who', 'What', 'Request'].map((text) => el('th', { scope: 'col' }, text)))), rows)), more);
  },
};

async function countPending() {
  const { approvals } = await api('/api/approvals?status=pending');
  $('pending').textContent = approvals.length ? `(${approvals.length})` : '';
}

async function route() {
  if (!session) return;
  clearTimeout(timer);
  const [name = 'runs', id] = location.hash.slice(1).split('/');
  const view = name === 'runs' && id ? 'run' : name in views ? name : 'runs';
  for (const link of $('nav').querySelectorAll('a')) {
    if (link.hash === `#${view === 'run' ? 'runs' : view}`) link.setAttribute('aria-current', 'page');
    else link.removeAttribute('aria-current');
  }
  await attempt(async () => {
    const at = location.hash;
    const refresh = await views[view](id);
    main.focus({ preventScroll: true });
    const poll = async () => {
      if (location.hash !== at || !session) return;
      if (!document.hidden) await attempt(async () => (await Promise.all([refresh?.(), countPending()]), undefined));
      if (location.hash === at && session) timer = setTimeout(poll, 2000);
    };
    await countPending();
    timer = setTimeout(poll, 2000);
  });
}

async function begin() {
  session = await api('/api/session');
  $('nav').hidden = $('logout').hidden = false;
  $('audit-link').hidden = !session.can.audit;
  await route();
}

addEventListener('hashchange', route);
$('logout').onclick = () => attempt(async () => {
  await api('/api/logout', { method: 'POST' });
  session = undefined;
  showLogin();
});
try {
  await begin();
} catch (error) {
  showLogin();
  if (error.status !== 401) say(error.message);
}
