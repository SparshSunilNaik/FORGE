const $ = (id) => document.getElementById(id);
const [transcript, input, send, modelSelect, notice, announcer] = ['transcript', 'input', 'send', 'model', 'notice', 'announcer'].map($);

// The link from the terminal ends here with a key. It stays in this tab, and unlike a cookie it is not
// sent to other servers on this computer.
const KEY = 'access-key';
let before; // A link with a wrong key must not sign this tab out.
function takeKey() {
  const given = /^#key=([\w-]+)$/.exec(location.hash)?.[1];
  if (!given) return false;
  before = sessionStorage.getItem(KEY);
  sessionStorage.setItem(KEY, given);
  history.replaceState(null, '', '/');
  return true;
}
takeKey();
addEventListener('hashchange', () => {
  if (!takeKey()) return;
  if (before) sessionStorage.setItem(`${KEY}-before`, before);
  location.reload();
});
before ??= sessionStorage.getItem(`${KEY}-before`);
sessionStorage.removeItem(`${KEY}-before`);

let session;
let conversationId;
let running;

function say(text) {
  notice.textContent = text;
  notice.hidden = !text;
}

async function api(path, { method = 'GET', body, signal } = {}) {
  let response;
  try {
    response = await fetch(path, {
      method, signal,
      headers: { ...(sessionStorage.getItem(KEY) ? { authorization: `Bearer ${sessionStorage.getItem(KEY)}` } : {}), ...(body ? { 'content-type': 'application/json' } : {}) },
      ...(body ? { body: JSON.stringify(body) } : {}),
    });
  } catch (error) {
    if (error.name === 'AbortError') throw error;
    throw new Error('The application is not answering. Check that it is still running in the terminal.');
  }
  if (!response.ok) {
    const { error } = await response.json().catch(() => ({}));
    throw Object.assign(new Error([error?.message ?? `The request failed (${response.status}).`, error?.hint].filter(Boolean).join(' ')), { status: response.status });
  }
  return response;
}
const json = async (path, options) => (await api(path, options)).json();

function element(tag, props = {}, ...children) {
  const node = Object.assign(document.createElement(tag), props);
  node.append(...children);
  return node;
}

/** Text is only ever inserted as text. Fenced code gets its own box, and nothing else is interpreted. */
function renderText(target, text) {
  target.replaceChildren(
    ...text.split(/(```[^\n]*\n[\s\S]*?(?:```|$))/).filter(Boolean).map((part) => {
      const code = /^```[^\n]*\n([\s\S]*?)(?:```)?$/.exec(part);
      return code ? element('pre', { tabIndex: 0 }, code[1].replace(/\n$/, '')) : document.createTextNode(part);
    }),
  );
}

function facts(message) {
  const problem = { failed: message.error, stopped: 'You stopped this answer.', interrupted: 'The application ended before this answer was finished.' }[message.status];
  const parts = [];
  if (problem) parts.push(problem);
  else if (message.error) parts.push(message.error);
  if (message.outputTokens) parts.push(`${message.outputTokens} tokens in ${(message.durationMs / 1000).toFixed(1)} s`);
  return { text: parts.join(' '), problem: message.status === 'failed' || message.status === 'interrupted' };
}

function turn(message) {
  const text = element('div', { className: 'text' });
  const thinking = element('p');
  const details = element('details', { hidden: !message.reasoning }, element('summary', {}, 'Thinking'), thinking);
  const foot = element('p', { className: 'facts' });
  const node = element('article', { className: `turn ${message.role}` },
    element('h2', {}, message.role === 'user' ? 'You' : message.model), element('div', { className: 'body' }, details, text, foot));
  const view = {
    node, content: message.content, reasoning: message.reasoning,
    update() {
      renderText(text, view.content);
      thinking.textContent = view.reasoning;
      details.hidden = !view.reasoning;
    },
    end(final) {
      Object.assign(view, { content: final.content, reasoning: final.reasoning });
      view.update();
      const { text: summary, problem } = facts(final);
      foot.textContent = summary;
      foot.classList.toggle('problem', problem);
    },
  };
  if (message.status === 'streaming') foot.textContent = 'Waiting for the model';
  else view.end(message);
  view.foot = foot;
  return view;
}

function welcome() {
  transcript.replaceChildren(
    element('div', { className: 'welcome' },
      element('h2', {}, 'Ask something'),
      element('p', {}, session.provider.locality === 'local' ? 'Conversations are saved on this computer, and the model runs here too.' : 'Conversations are saved on this computer. Messages are sent to a model on another computer.')),
  );
}

async function refreshHistory() {
  const { conversations } = await json('/api/conversations');
  $('history-empty').hidden = conversations.length > 0;
  $('history-list').replaceChildren(
    ...conversations.map(({ id, title }) => {
      const open = element('button', { type: 'button', className: 'open', onclick: () => ($('history').hidePopover(), attempt(() => openConversation(id))) }, title);
      if (id === conversationId) open.setAttribute('aria-current', 'true');
      const remove = element('button', { type: 'button', className: 'delete', onclick: () => attempt(() => deleteConversation(id, title)) }, 'Delete');
      remove.setAttribute('aria-label', `Delete ${title}`);
      return element('li', {}, open, remove);
    }),
  );
}

async function deleteConversation(id, title) {
  if (!confirm(`Delete “${title}”? This cannot be undone.`)) return;
  await api(`/api/conversations/${id}`, { method: 'DELETE' });
  if (id === conversationId) startNew();
  await refreshHistory();
}

async function openConversation(id) {
  running?.abort();
  const { messages } = await json(`/api/conversations/${id}`);
  conversationId = id;
  if (messages.length) transcript.replaceChildren(...messages.map((message) => turn(message).node));
  else welcome();
  transcript.scrollTop = transcript.scrollHeight;
  input.focus();
}

function startNew() {
  running?.abort();
  conversationId = undefined;
  welcome();
  input.focus();
}

async function* readEvents(response) {
  const reader = response.body.pipeThrough(new TextDecoderStream()).getReader();
  let buffer = '';
  while (true) {
    const { value, done } = await reader.read();
    if (done) return;
    buffer += value;
    const blocks = buffer.split('\n\n');
    buffer = blocks.pop();
    for (const block of blocks) yield JSON.parse(block.slice(block.indexOf('data: ') + 6));
  }
}

async function ask(content) {
  const controller = new AbortController();
  running = controller;
  send.textContent = 'Stop';
  let answer;
  try {
    conversationId ??= (await json('/api/conversations', { method: 'POST' })).id;
    const id = conversationId;
    const response = await api(`/api/conversations/${id}/messages`, { method: 'POST', body: { content, model: modelSelect.value }, signal: controller.signal });
    input.value = '';
    for await (const update of readEvents(response)) {
      if (update.type === 'start') {
        transcript.querySelector('.welcome')?.remove();
        answer = turn(update.answer);
        transcript.append(turn(update.user).node, answer.node);
        transcript.scrollTop = transcript.scrollHeight;
        if (update.dropped) say('This conversation is longer than the model can read, so it no longer sees the oldest messages.');
        continue;
      }
      // Follow the text only while the reader is already at the end.
      const following = transcript.scrollHeight - transcript.scrollTop - transcript.clientHeight < 60;
      if (update.type === 'end') {
        answer.end(update.answer);
        announcer.textContent = update.answer.status === 'complete' ? 'Answer finished.' : facts(update.answer).text;
      } else {
        answer.foot.textContent = '';
        answer[update.type === 'text' ? 'content' : 'reasoning'] += update.text;
        answer.update();
      }
      if (following) transcript.scrollTop = transcript.scrollHeight;
    }
  } catch (error) {
    if (error.name !== 'AbortError') throw error;
    answer?.end({ content: answer.content, reasoning: answer.reasoning, status: 'stopped' });
  } finally {
    if (running === controller) running = undefined;
    send.textContent = 'Send';
    await refreshHistory().catch(() => {});
  }
}

async function attempt(action) {
  say('');
  try {
    await action();
  } catch (error) {
    say(error.message);
  }
}

async function loadModels() {
  const { models, preferred } = await json('/api/models');
  modelSelect.replaceChildren(...models.map(({ id }) => element('option', { value: id }, id)));
  // The one chosen here before, then the one in the settings, then the first.
  const choice = [localStorage.getItem('model'), preferred].find((name) => models.some(({ id }) => id === name));
  if (choice) modelSelect.value = choice;
  if (models.length === 0) say('No models are installed. With Ollama, run “ollama pull” and the name of a model, then reload this page.');
}

$('composer').addEventListener('submit', (event) => {
  event.preventDefault();
  if (running) return running.abort();
  const content = input.value.trim();
  if (content) attempt(() => ask(content));
});
input.addEventListener('keydown', (event) => {
  if (event.key === 'Enter' && !event.shiftKey && !event.isComposing) {
    event.preventDefault();
    if (!running) $('composer').requestSubmit();
  }
});
modelSelect.addEventListener('change', () => localStorage.setItem('model', modelSelect.value));
$('new').addEventListener('click', () => attempt(startNew));
$('history').addEventListener('beforetoggle', (event) => event.newState === 'open' && attempt(refreshHistory));

try {
  session = await json('/api/session').catch((error) => {
    if (!before || before === sessionStorage.getItem(KEY)) throw error;
    sessionStorage.setItem(KEY, before);
    return json('/api/session');
  });
  welcome();
  input.focus();
  await attempt(loadModels);
} catch (error) {
  $('composer').hidden = true;
  transcript.replaceChildren(
    element('div', { className: 'welcome' },
      element('h2', {}, error.status === 401 ? 'Open the link from the terminal' : 'Something went wrong'),
      element('p', {}, error.status === 401 ? 'This application is private to the person who started it. The terminal shows a link that opens it, in the tab where you follow it.' : error.message)),
  );
}
