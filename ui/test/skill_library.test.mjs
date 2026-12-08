// npm run test:ui — the skill library (ui/js/skill_library.js): its search and categories on the Plugins page, what each
// entry's card says in English and Turkish, the trust prompt and permission card for a downloaded skill, and the row a
// skill Claude added leaves in the transcript.
import './stub_globals.mjs';
import test from 'node:test';
import assert from 'node:assert/strict';
import { source } from './source.mjs';
import { setLanguage, t } from '../js/i18n.js';
import { localizeSkill, entryStatus, takeResult, isSkillTool, skillPermission, trustHtml, entryFacts } from '../js/skill_library.js';
import { scriptFiles } from '../js/skills_page.js';
import { buildCatalog, searchPlugins } from '../js/plugins_model.js';

// the Plugins page's search over the skill library, in a category when one is picked
const filterLibrary = (list, q, category = '') => searchPlugins(buildCatalog({ library: list }), q).filter((c) => !category || c.category === category).map((c) => c.entry);

const raw = [
  { id: 'pdf', name: 'pdf', category: 'documents', author: 'Anthropic', license: 'Apache-2.0', revision: 'c82f95bc9d46', description: { en: 'Anything with PDF files: merge, split, fill forms.', tr: 'PDF dosyalarıyla her iş: birleştirme, bölme, form doldurma.' }, about: 'Use this skill whenever the user wants to do anything with PDF files.', state: 'add', files: 12, size: 68603 },
  { id: 'xlsx', name: 'xlsx', category: 'documents', description: { en: 'Spreadsheets in and out.', tr: 'Elektronik tablolar.' }, about: 'Use when a spreadsheet file is the input or output.', state: 'added', enabled: true },
  { id: 'canvas-design', name: 'canvas-design', category: 'design', description: { en: 'Posters and art as PNG or PDF.', tr: 'PNG ya da PDF olarak afiş ve sanat.' }, about: 'Create beautiful visual art.', state: 'update', enabled: true },
  { id: 'mcp-builder', name: 'mcp-builder', category: 'development', description: { en: 'Build MCP servers.', tr: 'MCP sunucuları kurar.' }, about: 'Guide for creating MCP servers.', state: 'taken', enabled: true },
  { id: 'internal-comms', name: 'internal-comms', category: 'communication', description: { en: 'Status reports and newsletters.' }, about: 'Internal communications.', state: 'added', enabled: false },
];

test('the Library searches every word in the name, the description in either language or the skill’s own, and the category', () => {
  for (const lang of ['en', 'tr']) {
    setLanguage(lang);
    const list = raw.map((e) => localizeSkill(e, lang));
    assert.deepEqual(filterLibrary(list, 'pdf').map((e) => e.id), ['pdf', 'canvas-design'], `${lang}: the name, then a description`);
    assert.deepEqual(filterLibrary(list, 'SPREADSHEET').map((e) => e.id), ['xlsx'], `${lang}: the skill’s own description counts, in any case`);
    assert.deepEqual(filterLibrary(list, '', 'documents').map((e) => e.id), ['pdf', 'xlsx'], `${lang}: a category`);
    assert.deepEqual(filterLibrary(list, 'pdf', 'design').map((e) => e.id), ['canvas-design'], `${lang}: words and a category`);
    assert.equal(filterLibrary(list, 'nothing like it').length, 0);
    assert.equal(filterLibrary(list, '').length, raw.length, 'no words: all of them');
  }
  setLanguage('tr');
  const tr = raw.map((e) => localizeSkill(e, 'tr'));
  assert.equal(tr[0].description, raw[0].description.tr);
  assert.equal(tr[4].description, raw[4].description.en, 'no Turkish text: the English');
  assert.deepEqual(filterLibrary(tr, 'BİRLEŞTİRME').map((e) => e.id), ['pdf'], 'Turkish İ reads as i');
  assert.deepEqual(filterLibrary(tr, 'tasarım').map((e) => e.id), ['canvas-design'], 'the category’s Turkish label');
  setLanguage('en');
});

test('each entry says whether it can be added, is added (and off), has an update, or its name is taken, in both languages', () => {
  for (const lang of ['en', 'tr']) {
    setLanguage(lang);
    const st = raw.map((e) => entryStatus(e));
    assert.deepEqual(st.map((s) => s.action), ['add', 'added', 'update', 'taken', 'added']);
    assert.deepEqual(st.map((s) => s.remove), [false, true, true, false, true], 'only one added from the library can be removed');
    assert.deepEqual(st.map((s) => s.label), [t('sl_add'), t('sl_added'), t('sl_update'), t('sl_taken'), `${t('sl_added')} · ${t('sl_off')}`]);
    for (const k of ['sl_add', 'sl_added', 'sl_update', 'sl_taken', 'sl_off', 'sl_cat_documents', 'sl_cat_design', 'sl_cat_development', 'sl_cat_communication', 'sl_claude_adds', 'sl_claude_adds_d', 'sk_view_library']) {
      assert.ok(t(k) && t(k) !== k, `${lang}: ${k}`);
    }
  }
  setLanguage('tr');
  assert.equal(entryStatus(raw[0]).label, 'Ekle');
  assert.equal(entryStatus(raw[4]).label, 'Eklendi · kapalı');
  assert.equal(localizeSkill(raw[3], 'tr').categoryLabel, 'Geliştirme');
  setLanguage('en');
  assert.equal(entryStatus(raw[2]).label, 'Update');
  assert.equal(entryFacts(raw[0]), 'Anthropic · Apache-2.0 · c82f95b');
});

test('the trust prompt and the permission card show exactly what was downloaded', () => {
  const p = { name: 'pdf', description: 'Work with PDFs', skill_md: '---\nname: pdf\n---\n<b>Run</b> scripts/fill.py', files: [{ path: 'SKILL.md', size: 40 }, { path: 'scripts/fill.py', size: 8 }], total_size: 48, target: 'C:\\Users\\me\\.claude\\skills\\pdf', exists: false, update: false, entry: { id: 'pdf', author: 'Anthropic', license: 'Apache-2.0', revision: 'c82f95bc9d46' } };
  const html = trustHtml(p);
  assert.ok(html.includes('&lt;b&gt;Run&lt;/b&gt;') && !html.includes('<b>Run'), 'SKILL.md as text');
  assert.ok(html.includes(t('sk_scripts', { list: 'scripts/fill.py' })), 'its scripts named');
  assert.ok(html.includes('Anthropic · Apache-2.0 · c82f95b') && html.includes('.claude\\skills\\pdf'), 'who made it and where it goes');
  assert.ok(!html.includes(t('sl_replaces')) && trustHtml({ ...p, update: true, exists: true }).includes(t('sl_replaces')), 'an update says it replaces the one added');
  assert.ok(!trustHtml({ ...p, update: true, exists: true }).includes(t('sk_exists', { name: 'pdf' })));
  const card = skillPermission({ kind: 'skill', input: { name: 'pdf' }, skill: p });
  assert.ok(card.title.includes(t('sl_take_q', { name: 'pdf' })), card.title);
  assert.ok(card.detail.includes(html));
  assert.deepEqual(card.buttons.map((b) => b[0]), ['once', 'deny']);
  assert.deepEqual(scriptFiles(p.files), ['scripts/fill.py'], 'still exported where the Skills page had it');
});

test('a take that added a skill is known from its result; others are not', () => {
  const part = (text, extra = {}) => ({ kind: 'tool', tool: 'take_skill', status: 'done', result: { text }, ...extra });
  assert.deepEqual(takeResult(part('<skill name="pdf" folder="C:\\x\\pdf" added_now="true">\n---\nname: pdf')), { name: 'pdf', added: true });
  assert.deepEqual(takeResult(part('<skill name="pdf" folder="C:\\x\\pdf">\nbody')), { name: 'pdf', added: false });
  assert.equal(takeResult(part('<skill name="pdf" added_now="true">', { status: 'error' })), null);
  assert.equal(takeResult(part('“pdf” is neither one of the person’s skills nor in the skill library')), null);
  assert.equal(takeResult({ kind: 'tool', tool: 'take_skill', status: 'running' }), null);
  // a body that mentions the attribute later doesn't count
  assert.equal(takeResult(part('<skill name="pdf" folder="x">\nadded_now="true"')).added, false);
  // the library's tool on either engine, not another server's of that name
  assert.ok(isSkillTool({ tool: 'take_skill' }) && isSkillTool({ tool: 'take_skill', server: 'skill_library' }));
  assert.ok(!isSkillTool({ tool: 'take_skill', server: 'other' }) && isSkillTool({ tool: 'search_skills' }, 'search_skills'));
});

test('the page, the transcript and the permission card are wired to the library', () => {
  const page = source('../js/plugins_page.js');
  assert.match(page, /trustDialog\(got, async \(s\) => \{/, 'Add goes through the trust prompt');
  assert.match(page, /emit\('save-settings', \{ claude_adds_skills: e\.target\.checked \}\)/);
  const parts = source('../js/parts.js');
  assert.match(parts, /if \(isSkillTool\(p\)\) renderSkillTake\(el, p, renderTool\);/);
  assert.match(parts, /!\(isSkillTool\(p\) && \(takeResult\(p\) \|\| \{\}\)\.added\)/, 'an added skill’s row never folds away');
  assert.match(source('../js/chat.js'), /p\.kind === 'skill'\) \{\n\s*\(\{ title, detail, buttons \} = skillPermission\(p\)\);/);
});
