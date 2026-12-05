// End-to-end test of /auto-compact (context_ui.js): typed in one Code session it sets that session's automatic
// compaction, which /context and the context meter then show as its own; another session keeps the app's setting,
// and `/auto-compact default` goes back to it. No model runs. Every session made is deleted afterwards.
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { attach, PRELUDE, sleep } from './cdp.mjs';

const { cdp, skip } = await attach();
const ev = cdp ? cdp.ev : null;
const made = [];
const folders = [];
const S = JSON.stringify;

async function waitFor(what, expr, ms = 20000) {
  const t0 = Date.now();
  let last;
  while (Date.now() - t0 < ms) {
    last = await ev(expr);
    if (last) return last;
    await sleep(100);
  }
  const page = await ev(`(location.href + ' ' + (document.querySelector('#view')?.innerText || '')).slice(0, 600)`).catch((e) => e.message);
  throw new Error(`timed out waiting for ${what}; last: ${S(last)}; the page: ${page}`);
}

/** A new Code session on the API engine in a folder of its own (outside any repository). */
async function newSession() {
  const cwd = fs.mkdtempSync(path.join(os.tmpdir(), 'clauderust-e2e-ac-'));
  folders.push(cwd);
  const conv = await ev(`__e2e.invoke('create_conversation', { req: { kind: 'code', cwd: ${S(cwd)}, options: { engine: 'builtin', worktree: false } } })`);
  made.push({ id: conv.id, cwd });
  return conv.id;
}

async function open(id) {
  const { cwd } = made.find((m) => m.id === id);
  await ev(`__e2e.emit('navigate', { name: 'chat', params: { id: ${S(id)} } })`);
  await waitFor('the session', `__e2e.store.route.params.id === ${S(id)} && document.querySelector('#view .topbar .code-topinfo')?.textContent === ${S(path.basename(cwd))} && !!document.querySelector('#view .composer textarea')`);
}

/** Type a command in the open session's box and send it. */
async function command(text) {
  assert.ok(await ev(`__e2e.type(${S(text)})`), `${text}: the send button is enabled`);
  await waitFor(`${text} to be taken`, `document.querySelector('#view .composer textarea').value === ''`);
}

/** What /context says about automatic compaction in the open session (its view is closed again). */
async function contextNote() {
  await command('/context');
  const note = await waitFor('the context view', `document.querySelector('.ctx-view .ctx-autocompact')?.textContent`);
  await ev(`__e2e.key('Escape')`);
  await waitFor('the context view to close', `!document.querySelector('.ctx-view')`);
  return note;
}

const own = (id) => ev(`__e2e.invoke('context_breakdown', { conversationId: ${S(id)} }).then((d) => d.auto_compact_own)`);

before(async () => {
  if (skip) return;
  await ev(PRELUDE);
});

after(async () => {
  if (skip) return;
  try {
    await ev(PRELUDE);
    for (const { id } of made) await ev(`__e2e.invoke('delete_conversation', { id: ${S(id)} })`).catch(() => {});
    await ev(`__e2e.emit('navigate', { name: 'new' })`);
  } finally {
    cdp.close();
    for (const d of folders) fs.rmSync(d, { recursive: true, force: true });
  }
});

test('/auto-compact 70 is this session\'s own; another session keeps the default; default brings it back', { skip, timeout: 90000 }, async () => {
  const app = (await ev(`__e2e.invoke('get_settings')`)).auto_compact_pct;
  const byDefault = await ev(app ? `__e2e.t('ctx_autocompact', { n: ${app} })` : `__e2e.t('ctx_no_autocompact')`);
  assert.match(byDefault, /\/auto-compact/, 'the sentence on the setting points to the command');
  const a = await newSession();
  const b = await newSession();

  await open(a);
  await command('/auto-compact 70');
  await waitFor('the session\'s own value', `__e2e.invoke('context_breakdown', { conversationId: ${S(a)} }).then((d) => d.auto_compact_own === 70)`);
  assert.equal(await contextNote(), await ev(`__e2e.t('ctx_autocompact_own', { n: 70 })`));
  // the context meter says it too
  const mine = await ev(`__e2e.t('ac_own_at', { n: 70 })`);
  await waitFor('the meter', `document.querySelector('#view .ctx-meter[data-conv=${S(a)}]')?.title.includes(${S(mine)})`);

  // the other session: the app's setting
  await open(b);
  assert.equal(await own(b), null);
  assert.equal(await contextNote(), byDefault);
  assert.ok(!(await ev(`document.querySelector('#view .ctx-meter')?.title || ''`)).includes(mine));

  // kept with the session (the page loaded again reads it back), and default brings the app's setting back
  await cdp.send('Page.reload', { ignoreCache: true });
  await sleep(500);
  await waitFor('the app to start', `document.readyState === 'complete' && !!document.querySelector('#sidebar .nav')`, 30000);
  await ev(PRELUDE);
  await open(a);
  assert.equal(await contextNote(), await ev(`__e2e.t('ctx_autocompact_own', { n: 70 })`));
  await command('/auto-compact default');
  await waitFor('the app\'s setting again', `__e2e.invoke('context_breakdown', { conversationId: ${S(a)} }).then((d) => d.auto_compact_own === null)`);
  assert.equal(await contextNote(), byDefault);
  const settings = await ev(`__e2e.invoke('get_settings')`);
  assert.equal(settings.auto_compact_pct, app, 'the global setting is unchanged');
});
