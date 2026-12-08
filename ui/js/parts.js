// Rendering of assistant message parts (text, thinking, tools, notices).
import { icon, ARTIFACT_ICON } from './icons.js';
import { t, currentLanguage } from './i18n.js';
import { esc, h, morph, toast, errorToast, fmtUsd, snapshot, sameSnapshot, relPath, humanSize } from './util.js';
import { friendlyError } from './neterr.js';
import { lineDiff } from './diffstat.js';
import { call } from './api.js';
import { store, modelInfo, emit } from './store.js';
import { watchMermaid } from './mermaid_block.js';
import { mountApp } from './mcp_apps.js';
import { findTool } from './mcp_tool_info.js';
import { reveal, revealAll } from './stream_reveal.js';
import { citeClick } from './cite_card.js';
import { isSessionTool, renderSessionCard, sentTo, startResult } from './session_card.js';
import { isPastTool, pastSummary, pastBody, bindHits } from './session_search.js';
import { isSkillTool, renderSkillTake, takeResult } from './skill_library.js';

// ------------------------------------------------------------- decorating

let katexReady = null;
function loadKatex() {
  if (window.katex) return Promise.resolve();
  if (!katexReady) {
    katexReady = new Promise((res) => {
      const s = document.createElement('script');
      s.src = 'vendor/katex/katex.min.js';
      s.onload = () => res();
      s.onerror = () => res();
      document.head.appendChild(s);
    });
  }
  return katexReady;
}

function renderMath(root) {
  const nodes = [...(root.matches('.math[data-tex]:not([data-done])') ? [root] : []), ...root.querySelectorAll('.math[data-tex]:not([data-done])')];
  if (!nodes.length) return;
  loadKatex().then(() => {
    if (!window.katex) return;
    nodes.forEach((n) => {
      try {
        window.katex.render(n.getAttribute('data-tex'), n, { displayMode: n.classList.contains('math-display'), throwOnError: false, output: 'html' });
        n.setAttribute('data-done', '1');
      } catch { /* leave source */ }
    });
  });
}

/** Post-process rendered markdown: math, copy buttons, artifact cards. */
export function decorate(root) {
  if (!root || root.nodeType !== 1) return;
  if (store.settings.latex_enabled !== false) renderMath(root);
  const all = (sel) => [...(root.matches(sel) ? [root] : []), ...root.querySelectorAll(sel)];
  all('.code-copy').forEach((b) => {
    if (b.dataset.ready) return;
    b.dataset.ready = '1';
    b.innerHTML = `${icon('copy', 14)}<span>${t('copy_code')}</span>`;
    const block = b.closest('.code-block');
    // any code block can be saved as a file
    if (block && !block.querySelector('.code-save')) {
      const save = h(`<button class="code-run code-save" type="button" title="${t('code_save_tip')}">${icon('download', 14)}</button>`);
      b.before(save);
    }
    // shell snippets in a code session can go straight to the terminal
    if (store.codeRoot && block && SHELL_LANGS.has((block.dataset.lang || '').toLowerCase()) && block.closest('.turn.assistant')) {
      const run = h(`<button class="code-run" type="button" title="${t('code_run_tip')}">${icon('terminal', 14)}<span>${t('code_run')}</span></button>`);
      b.before(run);
    }
  });
  all('.code-block[data-lang="mermaid"]').forEach(watchMermaid);
  all('.artifact-card').forEach((c) => {
    const kind = c.dataset.kind;
    const ic = c.querySelector('.artifact-card-icon');
    if (ic && !ic.innerHTML) ic.innerHTML = icon(ARTIFACT_ICON[kind] || 'file', 20);
    const sub = c.querySelector('.artifact-card-sub');
    if (sub && !sub.dataset.ready) {
      sub.dataset.ready = '1';
      sub.textContent = artifactCardSub(sub.textContent, c.dataset.complete);
    }
  });
  // a task list's box (`- [x] done`) comes with no name: its item's text is it
  all('li > input[type=checkbox], li > p:first-child > input[type=checkbox]').forEach((c) => {
    const label = taskLabel(c.parentElement);
    if (label) c.setAttribute('aria-label', label);
  });
}

/** The name of a task list item's checkbox, in `box` (its `li`, or the item's first `p`): the
 *  item's own text, not its nested lists', on one line and cut short. */
export function taskLabel(box) {
  const own = [...box.childNodes].filter((n) => n.nodeName !== 'UL' && n.nodeName !== 'OL').map((n) => n.textContent).join('');
  return own.replace(/\s+/g, ' ').trim().slice(0, 120);
}

/** An artifact card's second line: its kind (artifacts.rs kind_label), then whether it is being written
 *  ("false", render.rs), was cut off ("partial": a Stop, an error, the app closed), or opens. */
export function artifactCardSub(label, complete) {
  return `${artifactKindText(label)} · ${t({ false: 'generating', partial: 'art_interrupted' }[complete] || 'click_to_open')}`;
}

// the kinds artifacts.rs kind_label names in English (the rest are names: HTML, SVG, React, Python…)
const KIND_KEYS = { Diagram: 'ak_diagram', Document: 'ak_document', Code: 'ak_code', Artifact: 'ak_artifact', Slides: 'ak_slides', Doc: 'ak_doc', Sheet: 'ak_sheet', Dashboard: 'ak_dashboard' };

/** An artifact's kind (artifacts.rs kind_label) in the app's language. */
export function artifactKindText(label) {
  return KIND_KEYS[label] ? t(KIND_KEYS[label]) : label;
}

const SHELL_LANGS = new Set(['bash', 'sh', 'shell', 'zsh', 'fish', 'console', 'shellsession', 'terminal', 'powershell', 'ps1', 'pwsh', 'cmd', 'bat']);

/** The commands in a shell snippet: for console transcripts (`$ cmd` lines
 *  followed by output) only the commands. */
export function shellCommands(code) {
  const lines = String(code).replace(/\n+$/, '').split('\n');
  const prompted = lines.filter((l) => /^\s*[$%] /.test(l));
  if (prompted.length && prompted.length < lines.length) return prompted.map((l) => l.replace(/^\s*[$%] /, '')).join('\n');
  return lines.map((l) => l.replace(/^\s*[$%] /, '')).join('\n');
}

const EXT = {
  javascript: 'js', js: 'js', jsx: 'jsx', typescript: 'ts', ts: 'ts', tsx: 'tsx', python: 'py', py: 'py', rust: 'rs', rs: 'rs', go: 'go',
  java: 'java', kotlin: 'kt', swift: 'swift', c: 'c', cpp: 'cpp', 'c++': 'cpp', csharp: 'cs', cs: 'cs', ruby: 'rb', rb: 'rb', php: 'php',
  html: 'html', css: 'css', scss: 'scss', json: 'json', yaml: 'yaml', yml: 'yml', toml: 'toml', xml: 'xml', sql: 'sql', markdown: 'md', md: 'md',
  bash: 'sh', sh: 'sh', shell: 'sh', zsh: 'sh', powershell: 'ps1', ps1: 'ps1', dockerfile: 'Dockerfile', makefile: 'Makefile', lua: 'lua', r: 'r',
  dart: 'dart', scala: 'scala', elixir: 'ex', haskell: 'hs', vue: 'vue', svelte: 'svelte', graphql: 'graphql', ini: 'ini', csv: 'csv', txt: 'txt',
};

/** A file name for a code block of language `lang`. */
export function codeFileName(lang) {
  const l = String(lang || '').toLowerCase();
  const ext = EXT[l] || 'txt';
  return ext === 'Dockerfile' || ext === 'Makefile' ? ext : `snippet.${ext}`;
}

// Global delegated click handling for rendered content.
document.addEventListener('click', async (e) => {
  const saveBtn = e.target.closest('.code-save');
  if (saveBtn) {
    const block = saveBtn.closest('.code-block');
    const code = block?.querySelector('code')?.innerText || '';
    try { await call('save_text_file', { name: codeFileName(block?.dataset.lang), content: code }); } catch (err) { errorToast(err); }
    return;
  }
  const runBtn = e.target.closest('.code-run');
  if (runBtn) {
    const code = runBtn.closest('.code-block')?.querySelector('code')?.innerText || '';
    const term = await import('./panes/terminal.js');
    if (!(await term.pasteToTerminal(shellCommands(code)))) toast(t('code_run_failed'), 'error');
    return;
  }
  const copyBtn = e.target.closest('.code-copy');
  if (copyBtn) {
    const code = copyBtn.closest('.code-block')?.querySelector('code')?.innerText || '';
    await copyText(code);
    const span = copyBtn.querySelector('span');
    if (span) { span.textContent = t('copied'); setTimeout(() => (span.textContent = t('copy_code')), 1500); }
    return;
  }
  // a tap (or a click before its card is up) shows a citation's card; the next opens the page
  const cite = e.target.closest('a.cite');
  if (cite && citeClick(cite)) { e.preventDefault(); return; }
  const a = e.target.closest('a[href]');
  if (a && !a.closest('[data-internal]')) {
    // Never navigate the app window itself; web links open in the browser.
    e.preventDefault();
    const href = a.getAttribute('href') || '';
    if (/^(https?:|mailto:)/i.test(href)) call('open_external', { url: href }).catch(() => {});
    // (only an app notice's own link: a link in an answer never opens Settings)
    else if (href.startsWith('#settings/') && a.closest('.notice')) emit('open-settings', href.slice('#settings/'.length));
  }
});

export async function copyText(text) {
  try {
    await call('copy_text', { text });
  } catch {
    try { await navigator.clipboard.writeText(text); } catch { toast(t('copy_failed'), 'error'); }
  }
}

// ------------------------------------------------------------- tool labels

function shortPath(p) {
  return p ? relPath(p, store.codeRoot) : '';
}

export function diffHtml(rows) {
  return `<div class="diff">${rows.map(([k, l]) => `<div class="ln ${k === 'ctx' ? '' : k}">${k === 'add' ? '+' : k === 'del' ? '-' : ' '} ${esc(l)}</div>`).join('')}</div>`;
}

export function unifiedDiffHtml(text) {
  const rows = String(text || '').split('\n').map((l) => {
    if (l.startsWith('+++') || l.startsWith('---')) return '';
    if (l.startsWith('@@')) return `<div class="ln hunk">${esc(l)}</div>`;
    if (l.startsWith('+')) return `<div class="ln add">${esc(l)}</div>`;
    if (l.startsWith('-')) return `<div class="ln del">${esc(l)}</div>`;
    return `<div class="ln">${esc(l)}</div>`;
  });
  return `<div class="diff">${rows.join('')}</div>`;
}

function diffStat(rows) {
  const a = rows.filter((r) => r[0] === 'add').length;
  const d = rows.filter((r) => r[0] === 'del').length;
  return `<span class="diff-stat"><span class="a">+${a}</span> <span class="d">-${d}</span></span>`;
}

const TOOL_ICONS = { MultiEdit: 'edit', NotebookEdit: 'edit', LS: 'folder', WebFetch: 'globe', WebSearch: 'globe', Task: 'sparkle', Agent: 'sparkle', conversation_search: 'history', recent_chats: 'history', load_tools: 'plug', search_skills: 'search', take_skill: 'book', Bash: 'terminal', Read: 'fileText', Write: 'file', Edit: 'edit', Glob: 'search', Grep: 'search', TodoWrite: 'list', TaskCreate: 'list', TaskUpdate: 'list', TaskList: 'list', TaskGet: 'list', ExitPlanMode: 'compass', web_search: 'globe', web_fetch: 'globe', code_execution: 'terminal' };

// the agent's own task list: TodoWrite (the API engine's, and Claude Code's with its tasks off) and Claude Code's task tools
const TASK_TOOLS = new Set(['TodoWrite', 'TaskCreate', 'TaskUpdate', 'TaskList', 'TaskGet']);
/** A call that adds no row of its own: a task tool's (task_list.js shows the list) or the session naming itself (its
 *  title shows it), any but a failed one or one that asks. */
const quietTaskTool = (p) => p.kind === 'tool' && ((!p.server && TASK_TOOLS.has(p.tool)) || isSessionTool(p, 'set_session_title')) && p.status !== 'error' && p.status !== 'awaiting_permission';

function toolSummary(p) {
  const i = p.input || {};
  // the session tools (sessions.rs), not another server's tools of the same name
  if (isSessionTool(p)) return { name: t('sess_label'), arg: i.title || '' };
  if (isSessionTool(p, 'send_message')) return { name: t('sess_sent'), arg: sentTo(p) };
  if (isSessionTool(p, 'list_sessions')) return { name: t('sess_listed'), arg: '' };
  if (isSessionTool(p, 'set_session_title')) return { name: t('sess_titled'), arg: i.title || '' };
  if (isPastTool(p)) return pastSummary(p);
  if (isSkillTool(p, 'search_skills')) return { name: t('sl_searched'), arg: i.query || '' };
  if (isSkillTool(p)) return { name: t('sl_took'), arg: [i.name, i.file].filter(Boolean).join(' · ') };
  switch (p.tool) {
    case 'Bash': return { name: 'Bash', arg: (i.description ? i.description + ' · ' : '') + String(i.command || '').split('\n')[0] };
    case 'Read': return { name: 'Read', arg: shortPath(i.file_path) + (i.offset ? `:${i.offset}` : '') };
    case 'Write': return { name: 'Write', arg: shortPath(i.file_path) };
    case 'Edit': return { name: 'Edit', arg: shortPath(i.file_path) };
    case 'Glob': return { name: 'Glob', arg: i.pattern || '' };
    case 'Grep': return { name: 'Grep', arg: `"${i.pattern || ''}"` + (i.path ? ` in ${shortPath(i.path)}` : '') };
    case 'TodoWrite': case 'TaskCreate': case 'TaskUpdate': case 'TaskList': case 'TaskGet': return { name: t('todos'), arg: i.subject || '' };
    case 'ExitPlanMode': return { name: t('plan_ready'), arg: '' };
    case 'load_tools': return { name: t('loaded_tools'), arg: (i.names || []).join(', ') };
    case 'MultiEdit': return { name: 'Edit', arg: shortPath(i.file_path) + (i.edits ? ` (${i.edits.length})` : '') };
    case 'NotebookEdit': return { name: 'Notebook', arg: shortPath(i.notebook_path) };
    case 'LS': return { name: 'List', arg: shortPath(i.path) };
    case 'WebFetch': return { name: 'Fetch', arg: i.url || '' };
    case 'WebSearch': return { name: t('searched_web'), arg: i.query || '' };
    case 'Task': case 'Agent': return { name: i.subagent_type || 'Agent', arg: i.description || '' };
    default:
      // an MCP tool by the title its server gives it
      if (p.server && p.server !== 'anthropic') return { name: findTool(p.server, p.tool)?.title || p.tool, arg: p.server };
      return { name: p.tool || p.name, arg: '' };
  }
}

function statusHtml(p) {
  switch (p.status) {
    case 'running': return `<span class="status"><span class="spinner"></span>${t('running')}</span>`;
    case 'streaming': case 'pending': return `<span class="status"><span class="spinner"></span></span>`;
    case 'awaiting_permission': return `<span class="status">${icon('shield', 13)} ${t('awaiting')}</span>`;
    case 'error': return `<span class="status err">${icon('alert', 13)} ${t('failed')}</span>`;
    case 'cancelled': return `<span class="status">${t('cancelled')}</span>`;
    default: return `<span class="status ok">${icon('check', 13)}</span>`;
  }
}

function resultSection(p) {
  const r = p.result;
  if (!r) return '';
  let s = '';
  if (r.text) s += `<pre>${esc(r.text)}</pre>`;
  if (r.images) s += r.images.map((src) => `<img src="${esc(src)}" alt="">`).join('');
  if (!s) return '';
  return `<div class="tool-section"><div class="lbl">${t('output')}</div>${s}</div>`;
}

// Live output of running commands, by tool_use_id (kept across re-renders).
const liveOutput = new Map();

function liveSection(p) {
  if (p.status !== 'running' && p.status !== 'awaiting_permission') return '';
  const text = liveOutput.get(p.id);
  return `<div class="tool-section live-out${text ? '' : ' hidden'}"><div class="lbl">${t('output')}</div><pre>${esc(text || '')}</pre></div>`;
}

/** Show the latest output of a running command in its tool card. */
export function setToolProgress(id, text) {
  if (liveOutput.size > 50) liveOutput.delete(liveOutput.keys().next().value);
  liveOutput.set(id, text);
  // tool cards are only in the conversation view: no need to search the whole document
  const root = document.getElementById('view') || document;
  for (const el of root.querySelectorAll(`.tool[data-tool-id="${CSS.escape(id)}"]`)) {
    const sec = el.querySelector('.live-out');
    if (!sec) continue;
    sec.classList.remove('hidden');
    const pre = sec.querySelector('pre');
    const atEnd = pre.scrollTop + pre.clientHeight >= pre.scrollHeight - 8;
    pre.textContent = text;
    if (atEnd) pre.scrollTop = pre.scrollHeight;
    if (!el.dataset.userClosed) { el.classList.add('open'); expanded(el); }
  }
}

function toolBody(p) {
  const i = p.input || {};
  if (isPastTool(p)) return pastBody(p);
  switch (p.tool) {
    case 'Bash':
      return `<div class="tool-section"><pre>$ ${esc(i.command || '')}</pre></div>${liveSection(p)}${resultSection(p)}`;
    case 'MultiEdit':
      return (i.edits || []).map((ed) => diffHtml(lineDiff(ed.old_string, ed.new_string))).join('') + (p.status === 'error' ? resultSection(p) : '');
    case 'Edit': {
      const rows = lineDiff(i.old_string, i.new_string);
      return diffHtml(rows) + (p.status === 'error' ? resultSection(p) : '');
    }
    case 'Write':
      return `<div class="tool-section"><pre>${esc(String(i.content || '').slice(0, 20000))}</pre></div>` + (p.status === 'error' ? resultSection(p) : '');
    case 'ExitPlanMode':
      return `<div class="tool-section"><pre style="white-space:pre-wrap;font-family:var(--font-ui);font-size:13px">${esc(i.plan || '')}</pre></div>${resultSection(p)}`;
    case 'Task':
    case 'Agent':
      return `<div class="tool-section"><div class="lbl">${t('subagent_task')}</div><pre style="white-space:pre-wrap;font-family:var(--font-ui);font-size:13px">${esc(i.prompt || '')}</pre></div>${liveSection(p)}${resultSection(p)}`;
    default: {
      const inputJson = JSON.stringify(i, null, 2);
      const showInput = inputJson && inputJson !== '{}';
      return `${showInput ? `<div class="tool-section"><div class="lbl">${t('input')}</div><pre>${esc(inputJson)}</pre></div>` : ''}${resultSection(p)}`;
    }
  }
}

// ------------------------------------------------------------- part render

/** A card's head says whether its body is shown (for screen readers). */
function expanded(el) {
  const head = el.querySelector('.thinking-head, .tool-head');
  if (head && head.tagName === 'BUTTON') head.setAttribute('aria-expanded', String(el.classList.contains('open')));
}

/** "Thought for 12s", "Thought for 1m 5s" from a block's `thinking_ms`; '' when it wasn't timed. */
export function thoughtFor(ms) {
  const n = Number(ms);
  if (ms === null || ms === undefined || ms === '' || !Number.isFinite(n) || n < 0) return '';
  const sec = Math.max(1, Math.round(n / 1000));
  if (sec < 60) return t('thought_for_s', { s: sec });
  const m = Math.floor(sec / 60);
  return sec % 60 ? t('thought_for_m_s', { m, s: sec % 60 }) : t('thought_for_m', { m });
}

function renderThinking(el, p, ctx) {
  if (!el.classList.contains('thinking')) {
    el.className = 'thinking';
    el.innerHTML = `<button class="thinking-head" aria-expanded="false"><span class="ic"></span><span class="lab"></span>${icon('chevRight', 14, 'class="chev"')}</button><div class="thinking-body md"></div>`;
    el.querySelector('.thinking-head').addEventListener('click', () => { el.classList.toggle('open'); el.dataset.userToggled = '1'; expanded(el); });
  }
  const lab = el.querySelector('.lab');
  const ic = el.querySelector('.ic');
  if (p.streaming) {
    lab.textContent = t('thinking') + '…';
    lab.classList.add('shimmer');
    ic.innerHTML = icon('bulb', 15);
    if (!el.dataset.userToggled) el.classList.add('open');
  } else {
    lab.textContent = thoughtFor(p.thinking_ms) || t('thought_process');
    lab.classList.remove('shimmer');
    ic.innerHTML = icon('clock', 15);
    if (!el.dataset.userToggled) el.classList.remove('open');
  }
  // thinking that came without its text (omitted by the API) has nothing to open
  const empty = !p.raw && !p.streaming && !p.redacted;
  el.classList.toggle('empty', empty);
  el.querySelector('.thinking-head').disabled = empty;
  expanded(el);
  const body = el.querySelector('.thinking-body');
  if (p.redacted && !p.raw) {
    body.textContent = t('redacted_thinking');
  } else if (!p.raw && !p.streaming) {
    body.innerHTML = `<p class="muted">${esc(t('thought_process'))}</p>`;
  } else {
    morph(body, p.html || '').forEach(decorate);
    if (p.streaming) reveal(body, !!(ctx && ctx.live));
  }
  // done thinking: it folds, and what it said shows whole
  if (!p.streaming) revealAll(el);
  if (p.streaming) body.scrollTop = body.scrollHeight;
}

function renderTool(el, p) {
  // a past-sessions step opens to its hits
  const open = el.classList.contains('open') || (isPastTool(p) && !!p.result && !el.dataset.userClosed);
  const sum = toolSummary(p);
  let stat = '';
  if (p.tool === 'Edit' && p.input) stat = diffStat(lineDiff(p.input.old_string, p.input.new_string));
  const ic = isPastTool(p) ? 'history' : TOOL_ICONS[p.tool] || (p.server && p.server !== 'anthropic' ? 'plug' : 'wrench');
  el.className = 'tool' + (open ? ' open' : '');
  // the task list shows above the box (task_list.js): its tools say so in their step line, with no row, unless one failed
  el.hidden = quietTaskTool(p);
  if (p.id) el.dataset.toolId = p.id;
  if (p.status !== 'running') liveOutput.delete(p.id);
  // a closed card's body (inputs, diffs, output: long, and most cards stay closed) is drawn when it's opened;
  // a running one's at once, for its live output
  const drawn = open || p.status === 'running' || p.status === 'awaiting_permission';
  el.innerHTML = `<button class="tool-head">${icon(ic, 15)}<span class="tname">${esc(sum.name)}</span><span class="targ">${esc(sum.arg)}</span>${stat}${statusHtml(p)}${icon('chevRight', 14, 'class="chev"')}</button>
    <div class="tool-body">${drawn ? toolBody(p) : ''}</div>`;
  expanded(el);
  el.querySelector('.tool-head').addEventListener('click', () => {
    el.classList.toggle('open');
    expanded(el);
    const body = el.querySelector('.tool-body');
    if (!el.classList.contains('open')) el.dataset.userClosed = '1';
    else if (!body.firstChild) body.innerHTML = toolBody(p);
  });
  // file tools: the path opens the file in the editor
  const fp = p.input && (p.input.file_path || p.input.notebook_path);
  if (fp && ['Read', 'Write', 'Edit', 'MultiEdit', 'NotebookEdit'].includes(p.tool)) {
    const targ = el.querySelector('.targ');
    targ.classList.add('file-link');
    targ.title = t('open_in_editor');
    targ.addEventListener('click', (e) => {
      e.stopPropagation();
      const abs = /^([a-zA-Z]:)?[\\/]/.test(fp) || !store.codeRoot ? fp : `${store.codeRoot}/${fp}`;
      call('open_in_editor', { path: abs, line: p.input.offset ? Number(p.input.offset) : null }).catch(() => {});
    });
  }
  if (isPastTool(p)) bindHits(el);
  const pre = el.querySelector('.live-out pre');
  if (pre) pre.scrollTop = pre.scrollHeight;
}

function favicon(domain) {
  return `<span class="fav">${esc((domain || '?')[0].toUpperCase())}</span>`;
}

function renderSearch(el, p) {
  const open = el.classList.contains('open');
  const n = Array.isArray(p.results) ? p.results.length : 0;
  const running = p.status === 'running';
  el.className = 'tool' + (open ? ' open' : '');
  el.innerHTML = `<button class="tool-head">${icon('globe', 15)}<span class="tname">${running ? `<span class="shimmer">${t('searching_web')}</span>` : t('searched_web')}</span><span class="targ">${esc(p.query || '')}</span>
    ${p.status === 'error' ? `<span class="status err">${esc(p.error || t('failed'))}</span>` : running ? '<span class="status"><span class="spinner"></span></span>' : `<span class="status">${n} ${t('results')}</span>`}
    ${icon('chevRight', 14, 'class="chev"')}</button>
    <div class="tool-body"><div class="tool-section search-results">${(p.results || []).filter((r) => /^https?:/i.test(r.url || '')).map((r) => `<a class="search-result" href="${esc(r.url)}" title="${esc(r.url)}">${favicon(r.domain)}<span class="t">${esc(r.title || r.url)}</span><span class="d">${esc(r.domain || '')}</span></a>`).join('')}</div></div>`;
  expanded(el);
  el.querySelector('.tool-head').addEventListener('click', () => { el.classList.toggle('open'); expanded(el); });
}

function renderFetch(el, p) {
  const running = p.status === 'running';
  el.className = 'tool';
  let domain = '';
  try { domain = new URL(p.url).hostname.replace(/^www\./, ''); } catch { domain = p.url || ''; }
  el.innerHTML = `<div class="tool-head">${icon('globe', 15)}<span class="tname">${running ? `<span class="shimmer">${t('fetching')}</span>` : t('fetched')}</span><span class="targ">${esc(p.title || p.url || '')}</span>${p.status === 'error' ? `<span class="status err">${esc(p.error || t('failed'))}</span>` : running ? '<span class="status"><span class="spinner"></span></span>' : `<span class="status">${esc(domain)}</span>`}</div>`;
}

export function errorMessage(err) {
  if (!err) return '';
  const k = err.kind;
  if (k === 'no_api_key') return t('err_no_api_key');
  if (err.status === 401 || k === 'authentication_error') return t('err_auth');
  if (err.status === 429 || k === 'rate_limit_error') return t('err_rate_limit');
  if (err.status === 529 || k === 'overloaded_error') return t('err_overloaded');
  const plain = friendlyError(err) || (k === 'network' ? t('err_network') : null);
  if (plain) return plain;
  // the API's own words are English: said here in the app's language, they stay under "Details"
  if (err.status >= 500 || k === 'api_error') return t('neterr_server', { code: err.status || 500 });
  if (err.status >= 400) return t('neterr_http', { code: err.status });
  return err.message || t('error_title');
}

const reEsc = (s) => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
// the two pages a safeguards flag names (claudecode.rs turn_error): its "Learn more", and the usage policy
const SAFEGUARDS_HELP = 'support.claude.com/en/articles/8106465';
const USAGE_POLICY = 'www.anthropic.com/legal/aup';
// the help sites the app's own error sentences name: a link's address comes from this list, never from the message
const HELP_SITES = ['claude.com/claude-code', 'nodejs.org', 'www.python.org/downloads/', 'docs.astral.sh/uv/', SAFEGUARDS_HELP, USAGE_POLICY];
const HELP_LINK = new RegExp(`\\b(?:https://)?(${HELP_SITES.map(reEsc).join('|')})`, 'g');
// the Settings pages they send you to ("Settings → Code"), as said in the UI's language
const SETTINGS_PAGES = [['code', 's_code'], ['developer', 's_developer'], ['account', 's_account']];

// failures that are a notice, not a red card: the model refused, or a limit was reached
const NOTICE_KINDS = new Set(['safeguards', 'cli_usage_limit', 'rate_limit_error', 'credit_low', 'billing_error', 'prompt_too_long', 'model_unavailable']);
/** A failure's own first sentence, without the CLI's "API Error: " in front. */
const firstSentence = (s) => String(s || '').replace(/^(?:API Error|Error):\s*/i, '').trim().split(/(?<=[.!?])\s+|\n/)[0].slice(0, 240);

/** How a reply's failure is shown: its tone, icon and actions (only those that make sense for it), the label it
 *  names (a safeguards flag's category), the help page it links (from HELP_SITES), and, for one the app has no
 *  sentence of its own for, the failure's own first sentence. A safeguards flag offers what the service's message
 *  does, a new session or another model, and nothing the app would retry by itself. */
export function errorCard(err) {
  const e = err || {};
  const k = e.kind || '';
  const notice = NOTICE_KINDS.has(k) || e.status === 429;
  let actions = ['retry'];
  if (k === 'safeguards') actions = ['new', 'model'];
  else if (k === 'model_unavailable') actions = ['model', 'retry'];
  else if (k === 'prompt_too_long') actions = ['compact', 'new'];
  else if (k === 'cli_not_signed_in' || k === 'cli_sign_in_expired') actions = ['sign_in', 'retry'];
  else if (k === 'no_api_key' || e.status === 401) actions = ['settings', 'retry'];
  const category = e.params && typeof e.params.category === 'string' ? e.params.category : '';
  return {
    tone: notice ? 'warn' : 'error',
    icon: k === 'safeguards' ? 'shield' : notice ? 'info' : 'alert',
    actions,
    resume: k !== 'safeguards',
    tag: k === 'safeguards' ? category : '',
    help: k === 'safeguards' ? SAFEGUARDS_HELP : '',
    said: k === 'claude_code' ? firstSentence(e.message) : '',
  };
}
/** Escaped text with the help sites it names made links (opened in the browser by the click handler
 *  above), and the Settings pages it names links that open them. */
export const linkHelp = (escaped) => {
  const pages = new Map(SETTINGS_PAGES.map(([id, k]) => [esc(`${t('settings')} → ${t(k)}`), id]));
  const named = new RegExp([...pages.keys()].map(reEsc).join('|'), 'g');
  return escaped.replace(HELP_LINK, (m, site) => `<a href="https://${site}">${m}</a>`).replace(named, (m) => `<a href="#settings/${pages.get(m)}">${m}</a>`);
};

function renderNotice(el, p, ctx) {
  el.className = 'notice';
  let html = '';
  const card = p.code === 'error' ? errorCard(p.error) : null;
  switch (p.code) {
    case 'error': {
      el.classList.add(card.tone);
      el.dataset.kind = (p.error && p.error.kind) || '';
      const msg = errorMessage(p.error);
      const raw = (p.error && p.error.message) || '';
      const said = card.said ? `<div class="small err-said">${esc(card.said)}</div>` : '';
      const tag = card.tag ? `<div class="err-tags"><span class="err-tag" title="${esc(t('err_category'))}">${esc(card.tag)}</span></div>` : '';
      const details = raw && raw !== msg ? `<details class="err-raw"><summary>${esc(t('err_details'))}</summary><div class="mono">${esc(raw)}</div></details>` : '';
      html = `${icon(card.icon, 16)}<div class="grow"><div>${linkHelp(esc(msg))}</div>${said}${tag}${details}<div class="actions"></div></div>`;
      break;
    }
    case 'refusal':
      el.classList.add('warn');
      html = `${icon('shield', 16)}<div class="grow">${esc(t('refusal'))}${p.details && p.details.explanation ? `<div class="small">${esc(p.details.explanation)}</div>` : ''}</div>`;
      break;
    case 'max_tokens':
      html = `${icon('info', 16)}<div class="grow"><div>${esc(t('max_tokens'))}</div><div class="actions"></div></div>`;
      break;
    case 'stopped':
      html = `${icon('stop', 14)}<div class="grow muted">${esc(t('stopped'))}</div><div class="actions"></div>`;
      el.style.background = 'transparent';
      el.style.padding = '2px 0';
      break;
    case 'overloaded_fallback':
      html = `${icon('info', 16)}<div class="grow small">${esc(t('overload_notice', { from: modelInfo(p.from || '').name || p.from, to: modelInfo(p.to || '').name || p.to }))}</div>`;
      break;
    case 'fallback':
      html = `${icon('info', 16)}<div class="grow small">${esc(t('fallback_notice', { from: modelInfo(p.from || '').name || p.from, to: modelInfo(p.to || '').name || p.to }))}</div>`;
      break;
    case 'budget':
      el.classList.add('warn');
      html = `${icon('zap', 16)}<div class="grow"><div>${esc(t('budget_stop', { spent: fmtUsd(p.spent), budget: fmtUsd(p.budget) }))}</div><div class="actions"></div></div>`;
      break;
    case 'compaction':
      html = `${icon('history', 16)}<div class="grow small">${esc(t('compaction'))}</div>`;
      break;
    default:
      html = `<div class="grow">${esc(p.code)}</div>`;
  }
  el.innerHTML = html;
  const actions = el.querySelector('.actions');
  if (actions && ctx) {
    if (card) {
      // each the app's own: Settings → Account's sign-in, the composer's model menu, /compact, a new chat or session
      const does = {
        settings: [t('open_settings'), () => ctx.openSettings('account')],
        sign_in: [t('err_sign_in'), () => ctx.openSettings('account')],
        model: [t('err_change_model'), ctx.onModel],
        compact: [t('err_compact'), ctx.onCompact],
        new: [t(ctx.kind === 'code' ? 'new_session' : 'new_chat'), ctx.onNewSession],
        retry: [`${icon('retry', 14)} ${esc(t('retry'))}`, ctx.onRetry],
      };
      for (const a of card.actions) {
        const [label, run] = does[a];
        if (!run) continue;
        const b = h(`<button class="btn sm" data-act="${a}">${a === 'retry' ? label : esc(label)}</button>`);
        b.onclick = () => run();
        actions.appendChild(b);
      }
      if (card.help) actions.appendChild(h(`<a class="err-help small" href="https://${card.help}">${esc(t('err_learn_more'))}</a>`));
    }
    // an answer cut short goes on from where it stopped (Retry starts it over); never after a safeguards flag
    if (((card && card.resume) || p.code === 'stopped') && ctx.onResume) {
      const b = h(`<button class="btn sm resume" title="${esc(t('resume_reply_t'))}">${icon('play', 14)} ${esc(t('continue'))}</button>`);
      b.onclick = async () => { b.disabled = true; await ctx.onResume(); b.disabled = false; };
      actions.appendChild(b);
    }
    if ((p.code === 'max_tokens' || p.code === 'budget') && ctx.onContinue) {
      const b = h(`<button class="btn sm">${t('continue')}</button>`);
      b.onclick = () => ctx.onContinue();
      actions.appendChild(b);
    }
  }
}

/** Whether an answer was cut short (stopped, or an error) in its text: not in
 *  a tool call, whose result would be missing (the backend refuses those). */
export function resumable(parts) {
  const body = parts.filter((p) => p.kind !== 'notice');
  return body.length > 0 && body[body.length - 1].kind === 'text' && parts.some((p) => p.kind === 'notice' && (p.code === 'error' || p.code === 'stopped'));
}

const OUT_ERRORS = new Set(['bad_id', 'bad_name', 'too_large', 'too_many', 'not_downloadable', 'failed']);

/** How a file the chat's code made is shown: its name, and its size or why it couldn't be kept. */
export function outputFile(f) {
  const e = f && f.error;
  return {
    ok: !e,
    name: (f && typeof f.name === 'string' && f.name) || t('cx_unnamed'),
    sub: e ? t(`cx_err_${OUT_ERRORS.has(e) ? e : 'failed'}`) : humanSize(Number(f.size) || 0),
  };
}

/** Files the code made (code_exec.rs): Save a copy, or show the folder. Never
 *  opened from here: a file Claude's code wrote is not run with a click. */
function renderFiles(el, p, ctx) {
  el.className = 'out-files';
  const files = Array.isArray(p.files) ? p.files : [];
  el.innerHTML = `<div class="lbl">${esc(t('cx_files'))}</div>${files.map((f, i) => {
    const o = outputFile(f);
    const ext = (o.name.split('.').pop() || '').slice(0, 4).toUpperCase();
    return `<div class="att out-file ${o.ok ? '' : 'err'}"><div class="ficon">${esc(ext)}</div><div class="info"><div class="n" title="${esc(o.name)}">${esc(o.name)}</div><div class="s">${esc(o.sub)}</div></div>${o.ok
      ? `<button class="icon-btn sm" data-a="save" data-i="${i}" title="${esc(t('cx_save'))}" aria-label="${esc(t('cx_save_x', { x: o.name }))}">${icon('download', 15)}</button><button class="icon-btn sm" data-a="reveal" data-i="${i}" title="${esc(t('reveal'))}" aria-label="${esc(t('cx_reveal_x', { x: o.name }))}">${icon('folder', 15)}</button>` : ''}</div>`;
  }).join('')}`;
  el.querySelectorAll('button[data-a]').forEach((b) => {
    const f = files[Number(b.dataset.i)];
    b.onclick = () => {
      if (b.dataset.a === 'reveal') { call('reveal_path', { path: f.path }).catch(errorToast); return; }
      call('save_output_file', { conversationId: ctx && ctx.conversationId, name: f.name }).then((ok) => { if (ok) toast(t('cx_saved')); }, errorToast);
    };
  });
}

// ------------------------------------------------------------- step groups
// The steps between two texts of a reply (thinking, tool calls, web searches) fold into one line that says
// what was done ("Read 2 files, ran a command") and opens to their rows; while the reply works on them it
// says what it does now. What the person must see or act on is never folded away.

const STEP_KINDS = new Set(['thinking', 'tool', 'search', 'fetch']);
const withApp = new Set(); // tool ids whose MCP app is shown (mcp_apps.js says so just before it is)

/** Whether part `p` folds into its run of steps: not a tool that waits for permission, the card of a session
 *  it started, a skill Claude added (its row offers Remove), or one that shows its app. */
export function isStep(p) {
  if (!p || !STEP_KINDS.has(p.kind)) return false;
  if (p.kind !== 'tool') return true;
  return p.status !== 'awaiting_permission' && !(isSessionTool(p) && startResult(p)) && !(isSkillTool(p) && (takeResult(p) || {}).added) && !withApp.has(p.id);
}

/** The blocks a turn's parts are drawn as, in order: a part's index alone, or the indices of a run of steps. */
export function stepRuns(parts) {
  const out = [];
  let run = null;
  parts.forEach((p, i) => {
    if (!isStep(p)) { run = null; out.push(i); return; }
    if (!run) out.push((run = []));
    run.push(i);
  });
  return out;
}

const STEP_WORDS = {
  Bash: 'cmd', PowerShell: 'cmd', code_execution: 'cmd', bash_code_execution: 'cmd', Read: 'read', NotebookRead: 'read',
  Grep: 'code', Glob: 'code', LS: 'code', Edit: 'edit', MultiEdit: 'edit', NotebookEdit: 'edit', Write: 'write',
  WebSearch: 'web', WebFetch: 'fetch', Task: 'agent', Agent: 'agent',
  load_tools: 'loaded', TodoWrite: 'todo', TaskCreate: 'todo', TaskUpdate: 'todo', TaskList: 'todo_read', TaskGet: 'todo_read', ExitPlanMode: 'plan',
};
const FILE_WORDS = new Set(['read', 'edit', 'write']);
// said once however many times they were done ("Searched the code")
const ONCE_WORDS = new Set(['code', 'chats', 'loaded', 'todo', 'todo_read', 'plan', 'sess_list', 'sess_title', 'sl_search']);

/** A step's word for its group's line, and what tells its counted things apart (a file's path, an MCP server). */
function stepWord(p) {
  if (p.kind === 'search') return ['web', ''];
  if (p.kind === 'fetch') return ['fetch', ''];
  if (isSessionTool(p)) return ['sess_start', ''];
  if (isSessionTool(p, 'send_message')) return ['sess_msg', ''];
  if (isSessionTool(p, 'list_sessions')) return ['sess_list', ''];
  if (isSessionTool(p, 'set_session_title')) return ['sess_title', ''];
  if (isPastTool(p)) return ['chats', ''];
  if (isSkillTool(p, 'search_skills')) return ['sl_search', ''];
  if (isSkillTool(p)) return ['sl_take', ''];
  if (p.server && p.server !== 'anthropic') return ['mcp', p.server];
  const word = STEP_WORDS[p.tool] || 'tool';
  const i = p.input || {};
  return [word, FILE_WORDS.has(word) ? String(i.file_path || i.notebook_path || '') : ''];
}

/** What a run of steps did, in the app's language: "Read 2 files, ran a command"; thinking alone, how long. */
export function stepSummary(steps) {
  const acts = steps.filter((p) => p.kind !== 'thinking');
  if (!acts.length) {
    const timed = steps.filter((p) => thoughtFor(p.thinking_ms));
    return timed.length ? thoughtFor(timed.reduce((ms, p) => ms + Number(p.thinking_ms), 0)) : t('thought_process');
  }
  const seen = new Map();
  for (const p of acts) {
    const [word, what] = stepWord(p);
    const key = word === 'mcp' ? `mcp\n${what}` : word;
    let s = seen.get(key);
    if (!s) seen.set(key, (s = { word, name: word === 'mcp' ? what : '', n: 0, files: new Set() }));
    // a file read (or edited) twice is one file
    if (FILE_WORDS.has(word) && what) { if (!s.files.has(what)) { s.files.add(what); s.n++; } } else s.n++;
  }
  return [...seen.values()].map((s, k) => {
    const key = `steps_${s.word}${s.n > 1 && !ONCE_WORDS.has(s.word) ? '_n' : ''}`;
    const said = t(key, { n: s.n, name: s.name });
    // after the first, a phrase goes on in lower case (unless it starts with a name)
    return k && !t(key).startsWith('{') ? said[0].toLocaleLowerCase(currentLanguage()) + said.slice(1) : said;
  }).join(', ');
}

/** What step `p` is doing, as its row says it. */
function stepNow(p) {
  if (p.kind === 'thinking') return { text: p.streaming ? `${t('thinking')}…` : thoughtFor(p.thinking_ms) || t('thought_process'), arg: '' };
  if (p.kind === 'search') return { text: t(p.status === 'running' ? 'searching_web' : 'searched_web'), arg: p.query || '' };
  if (p.kind === 'fetch') return { text: t(p.status === 'running' ? 'fetching' : 'fetched'), arg: p.title || p.url || '' };
  const s = toolSummary(p);
  return { text: s.name, arg: s.arg };
}

/** A group's line: while the reply works on it (`live`), what it does now; then what it did. `failed` steps are
 *  said apart, never hidden behind the summary; one thinking alone (`solo`) is the line of its own text, and
 *  one without its text (omitted by the API) has nothing to open (`empty`), nor have task tools alone. */
export function stepLine(steps, live) {
  const solo = steps.length === 1 && steps[0].kind === 'thinking';
  const last = steps[steps.length - 1];
  const now = live ? stepNow(last) : { text: stepSummary(steps), arg: '' };
  return {
    ...now,
    live: !!live,
    failed: steps.filter((p) => p.status === 'error').length,
    solo,
    empty: (solo && !last.raw && !last.streaming && !last.redacted) || steps.every(quietTaskTool),
  };
}

function newGroup() {
  const g = document.createElement('div');
  g.className = 'steps';
  g.innerHTML = `<button class="steps-head" type="button" aria-expanded="false"><span class="steps-lab"></span><span class="steps-arg"></span><span class="steps-fail"></span>${icon('chevRight', 14, 'class="chev"')}</button><div class="steps-body"></div>`;
  const head = g.firstElementChild;
  head.addEventListener('click', () => {
    const open = g.classList.toggle('open');
    head.setAttribute('aria-expanded', String(open));
    // one thinking alone opens with its line (and stays open if more steps join it)
    const th = g.classList.contains('solo') && g.querySelector('.steps-body > .thinking');
    if (th) { th.classList.toggle('open', open); th.dataset.userToggled = '1'; expanded(th); }
  });
  return g;
}

/** Draw group `g`'s line for `steps`; whether it changed. Only its texts change: focus on it stays. */
function drawGroup(g, steps, live) {
  const l = stepLine(steps, live);
  const sig = JSON.stringify(l);
  if (g.__sig === sig) return false;
  g.__sig = sig;
  const head = g.firstElementChild;
  const lab = head.querySelector('.steps-lab');
  lab.textContent = l.text;
  lab.classList.toggle('shimmer', l.live);
  head.querySelector('.steps-arg').textContent = l.arg;
  head.querySelector('.steps-fail').innerHTML = l.failed ? `<span class="sr-only">, </span>${icon('alert', 13)}${esc(t('steps_failed', { n: l.failed }))}` : '';
  g.classList.toggle('solo', l.solo);
  g.classList.toggle('empty', l.empty);
  head.disabled = l.empty;
  return true;
}

const groupOf = (el) => (el.parentElement && el.parentElement.classList.contains('steps-body') ? el.parentElement.parentElement : null);

/** Put the part elements `container.__els` where `parts` go: runs of steps in their groups (each kept, with
 *  whether it is open, while its run goes on), the rest on their own. Elements already in place are not
 *  moved (a move would drop focus). Whether anything changed. */
function place(container, parts, ctx) {
  const els = container.__els;
  const runs = stepRuns(parts);
  const prev = new Set(container.__groups || []);
  const groups = [];
  let changed = false;
  const blocks = runs.map((r, n) => {
    if (typeof r === 'number') return els[r];
    let g = [...prev].find((x) => x.__from === r[0]);
    for (const i of r) if (!g && prev.has(groupOf(els[i]))) g = groupOf(els[i]);
    if (g) prev.delete(g); else { g = newGroup(); changed = true; }
    g.__from = r[0];
    groups.push(g);
    const body = g.lastElementChild;
    r.forEach((i, k) => { if (body.children[k] !== els[i]) { body.insertBefore(els[i], body.children[k] || null); changed = true; } });
    // the last group of a reply still under way is what it does now
    if (drawGroup(g, r.map((i) => parts[i]), !!(ctx && ctx.streaming) && n === runs.length - 1)) changed = true;
    return g;
  });
  for (const g of prev) { g.remove(); changed = true; }
  container.__groups = groups;
  blocks.forEach((b, k) => { if (container.children[k] !== b) { container.insertBefore(b, container.children[k] || null); changed = true; } });
  while (container.children.length > blocks.length) { container.lastElementChild.remove(); changed = true; }
  return changed;
}

/** Update the parts container of an assistant turn. Returns whether any
 *  part was drawn or removed (false: the DOM is as it was). */
export function renderParts(container, parts, ctx) {
  const els = container.__els || (container.__els = []);
  if (!container.__apps) {
    container.__apps = true;
    // a tool whose app is about to show leaves its group first (a frame that moves loads again)
    container.addEventListener('mcp-app', (e) => { withApp.add(e.detail); place(container, ...container.__last); });
  }
  container.__last = [parts, ctx];
  parts.forEach((p, i) => {
    if (els[i] && (els[i].dataset.kind !== p.kind || !container.contains(els[i]))) { els[i].remove(); els[i] = null; }
    if (!els[i]) { els[i] = document.createElement('div'); els[i].dataset.kind = p.kind; }
  });
  let changed = false;
  for (const el of els.splice(parts.length)) { el.remove(); changed = true; }
  // in place before they are drawn: the reveal measures them
  if (place(container, parts, ctx)) changed = true;
  parts.forEach((p, i) => {
    const el = els[i];
    // the whole turn comes again with every streamed change (~20 times a
    // second): only parts whose data changed are drawn again. A snapshot,
    // not JSON.stringify, for that: a turn's finished tool outputs can be
    // megabytes, compared on every event
    // an unchanged part of a streamed turn comes as the very same object
    // (turnstream.js reuses the previous event's): nothing to compare
    if (el.__part === p) return;
    el.__part = p;
    const sig = snapshot(p);
    const same = sameSnapshot(el.__sig, sig);
    // keep the newest copy either way, so the old strings can be freed
    el.__sig = sig;
    if (same) return;
    changed = true;
    switch (p.kind) {
      case 'text':
        if (!el.classList.contains('md')) el.className = 'md part-text';
        morph(el, p.html || '').forEach(decorate);
        if (ctx && ctx.streaming) reveal(el, ctx.live);
        break;
      case 'thinking': renderThinking(el, p, ctx); break;
      case 'tool':
        if (isSkillTool(p)) renderSkillTake(el, p, renderTool);
        else if (isSessionTool(p)) renderSessionCard(el, p, ctx, renderTool);
        else { renderTool(el, p); mountApp(el, p, ctx); }
        break;
      case 'search': renderSearch(el, p); break;
      case 'fetch': renderFetch(el, p); break;
      case 'notice': renderNotice(el, p, ctx); break;
      case 'files': renderFiles(el, p, ctx); break;
      default: el.textContent = '';
    }
  });
  return changed;
}

export function turnPlainText(turn) {
  return (turn.parts || []).filter((p) => p.kind === 'text').map((p) => p.raw || '').join('\n\n')
    .replace(/<antArtifact[^>]*>\n?/g, '').replace(/\n?<\/antArtifact>/g, '').trim();
}
