// npm run test:ui — each kind of failure a reply can end in has its own card (parts.js errorCard and errorMessage):
// a plain sentence in English and Turkish, never "network error" unless the connection failed or timed out; a tone
// that fits (a refusal or a limit is a notice, red stays for real failures); and only the actions that make sense
// for it. The failures are as claudecode.rs turn_error and anthropic.rs api_error store them.
import './stub_globals.mjs';
import test from 'node:test';
import assert from 'node:assert/strict';
import { setLanguage, t } from '../js/i18n.js';
import { errorMessage, errorCard, linkHelp } from '../js/parts.js';
import { errorText } from '../js/neterr.js';

// the owner's screenshot: what Claude Code 2.1.326 said when Sonnet 5.5's safeguards flagged a session
const FLAGGED = "API Error: Sonnet 5.5's safeguards flagged this session (https://www.anthropic.com/legal/aup). You may be seeing this for the first time on a Sonnet model: Sonnet 5.5 is more capable and has stronger safeguards as a result, which can sometimes flag non-cybersecurity work. We're improving these safeguards to reduce the amount of incorrectly flagged messages. Claude Code can't respond to your last message with Sonnet 5.5.\n\nTry rephrasing the request in a new session or change your model.\n\nLearn more: https://support.claude.com/en/articles/8106465\n\nDetails: `[cyber]`\n\nRequest ID: req_011ChRnZXLRbaq2517KFWm8B\n\nMessage ID: msg_011ChRnZXWLb9u8RcP4dKv3d";

// name -> [stored failure, tone, actions]
const KINDS = {
  safeguards: [{ kind: 'safeguards', status: 0, params: { model: 'Sonnet 5.5', category: 'cyber' }, message: FLAGGED }, 'warn', ['new', 'model']],
  flagged_api: [{ kind: 'safeguards', status: 400, message: 'Output blocked by content filtering policy' }, 'warn', ['new', 'model']],
  expired: [{ kind: 'cli_sign_in_expired', status: 0, message: 'Failed to authenticate: OAuth session expired and could not be refreshed' }, 'error', ['sign_in', 'retry']],
  signed_out: [{ kind: 'cli_not_signed_in', status: 0, message: 'You’re not signed in to Claude. Open Settings → Account and sign in.' }, 'error', ['sign_in', 'retry']],
  bad_key: [{ kind: 'authentication_error', status: 401, message: 'Invalid API key · Please run /login' }, 'error', ['settings', 'retry']],
  no_key: [{ kind: 'no_api_key', status: 0, message: 'No API key' }, 'error', ['settings', 'retry']],
  usage: [{ kind: 'cli_usage_limit', status: 0, params: { resets: '5pm (Europe/Istanbul)' }, message: 'You’ve hit your limit · resets 5pm (Europe/Istanbul)' }, 'warn', ['retry']],
  rate: [{ kind: 'rate_limit_error', status: 429, message: 'API Error: 429 Rate limited.' }, 'warn', ['retry']],
  overloaded: [{ kind: 'overloaded_error', status: 529, message: 'API Error: 529 Overloaded.' }, 'error', ['retry']],
  too_long: [{ kind: 'prompt_too_long', status: 0, message: 'Prompt is too long · the request is ~250000 tokens (limit 200000)' }, 'warn', ['compact', 'new']],
  credit: [{ kind: 'credit_low', status: 0, message: 'Credit balance is too low' }, 'warn', ['retry']],
  billing: [{ kind: 'billing_error', status: 402, message: 'Billing issue' }, 'warn', ['retry']],
  model: [{ kind: 'model_unavailable', status: 0, message: 'There’s an issue with the selected model (claude-nope). It may not exist or you may not have access to it.' }, 'warn', ['model', 'retry']],
  model_api: [{ kind: 'model_unavailable', status: 404, message: 'model: claude-nope' }, 'warn', ['model', 'retry']],
  timeout: [{ kind: 'network', status: 0, message: 'API Error: Request timed out. Check your internet connection and proxy settings' }, 'error', ['retry']],
  connection: [{ kind: 'network', status: 0, message: 'API Error: Connection dropped (ECONNRESET).' }, 'error', ['retry']],
  cli_timeout: [{ kind: 'cli_timeout', status: 0, params: { s: 600 }, message: 'Claude took too long to answer.' }, 'error', ['retry']],
  missing: [{ kind: 'cli_not_installed', status: 0, message: 'Claude Code isn’t installed.' }, 'error', ['retry']],
  crashed: [{ kind: 'cli_exited', status: 0, message: 'Claude Code exited unexpectedly:\nSegmentation fault' }, 'error', ['retry']],
  server: [{ kind: 'api_error', status: 500, message: 'API Error: 500 Internal server error.' }, 'error', ['retry']],
  unknown: [{ kind: 'claude_code', status: 0, message: 'API Error: Something odd happened. It had more to say.' }, 'error', ['retry']],
};
const NETWORK = new Set(['timeout', 'connection']);

for (const lang of ['en', 'tr']) {
  test(`every kind of failure has its own sentence, tone and actions (${lang})`, () => {
    setLanguage(lang);
    for (const [name, [err, tone, actions]] of Object.entries(KINDS)) {
      const msg = errorMessage(err);
      assert.ok(msg && msg !== err.message, `${name}: the service's words are the detail, not the sentence (${msg})`);
      const network = msg === t('err_network') || msg === t('neterr_timeout') || msg === t('neterr_connect');
      assert.equal(network, NETWORK.has(name), `${name}: "${msg}"`);
      const card = errorCard(err);
      assert.deepEqual([card.tone, card.actions], [tone, actions], name);
      // (a toast says a coded failure as the card does; the API's statuses and the network keep their own text there)
      assert.ok(errorText(err) === msg || err.status > 0 || err.kind === 'network', `${name}: the toast says "${errorText(err)}"`);
    }
    assert.equal(errorMessage(KINDS.timeout[0]), t('neterr_timeout'));
    assert.equal(errorMessage(KINDS.connection[0]), t('err_network'));
    for (const key of ['err_sign_in', 'err_change_model', 'err_compact', 'err_learn_more', 'err_category', 'new_session', 'new_chat']) assert.notEqual(t(key), key, key);
    setLanguage('en');
  });
}

test('a safeguards flag says what happened and offers what the service does, with nothing retried', () => {
  const [flag] = KINDS.safeguards;
  setLanguage('en');
  const en = errorMessage(flag);
  assert.match(en, /^Sonnet 5\.5’s safeguards flagged this request\. This isn’t a connection problem: you can rephrase the request in a new session, or choose another model\.$/);
  setLanguage('tr');
  assert.match(errorMessage(flag), /^Sonnet 5\.5 modelinin güvenlik önlemleri bu isteği işaretledi\. Bu bir bağlantı sorunu değil/);
  assert.match(errorMessage({ ...flag, params: undefined }), /^Modelin güvenlik önlemleri/);
  setLanguage('en');
  assert.match(errorMessage({ ...flag, params: { category: 'cyber' } }), /^The model’s safeguards flagged/);
  const card = errorCard(flag);
  assert.deepEqual([card.icon, card.tag, card.help, card.resume], ['shield', 'cyber', 'support.claude.com/en/articles/8106465', false]);
  assert.ok(!card.actions.includes('retry'), 'no Retry on the card');
  assert.equal(errorCard({ ...flag, params: { category: 7 } }).tag, '');
  // the two addresses the message names are on the app's fixed list; a look-alike stays text
  assert.equal(linkHelp('see https://www.anthropic.com/legal/aup'), 'see <a href="https://www.anthropic.com/legal/aup">https://www.anthropic.com/legal/aup</a>');
  assert.equal(linkHelp('see support.claude.com/en/articles/8106465'), 'see <a href="https://support.claude.com/en/articles/8106465">support.claude.com/en/articles/8106465</a>');
  assert.equal(linkHelp('see https://evil.example/legal/aup'), 'see https://evil.example/legal/aup');
});

test('a sign-in, a usage limit and an unknown failure say what they can', () => {
  setLanguage('en');
  assert.match(errorMessage(KINDS.expired[0]), /^Your sign-in to Claude has expired\. Sign in again in Settings → Account, then retry\.$/);
  assert.equal(errorMessage(KINDS.usage[0]), 'You’ve reached your Claude plan’s usage limit. It resets 5pm (Europe/Istanbul).');
  assert.match(errorMessage({ kind: 'cli_usage_limit', params: { resets_at: 4102444800000 } }), /It resets \w{3}/);
  assert.equal(errorMessage({ kind: 'cli_usage_limit' }), 'You’ve reached your Claude plan’s usage limit. Try again once it resets.');
  // an unknown failure: a neutral title, and the failure's own first sentence under it
  const unknown = errorCard(KINDS.unknown[0]);
  assert.equal(errorMessage(KINDS.unknown[0]), 'Claude Code stopped with an error.');
  assert.equal(unknown.said, 'Something odd happened.');
  assert.equal(errorCard({ kind: 'claude_code', message: 'One line\nanother' }).said, 'One line');
  assert.equal(errorCard(KINDS.expired[0]).said, '', 'only the unknown one');
  setLanguage('tr');
  assert.match(errorMessage(KINDS.expired[0]), /^Claude oturumunuzun süresi doldu\./);
  assert.equal(errorMessage(KINDS.usage[0]), 'Claude planınızın kullanım sınırına ulaştınız. Sınır 5pm (Europe/Istanbul) itibarıyla sıfırlanır.');
  assert.equal(errorMessage(KINDS.model[0]), 'Bu model hesabınızda kullanılamıyor. Başka bir model seçin.');
  assert.equal(errorMessage(KINDS.unknown[0]), 'Claude Code bir hatayla durdu.');
  setLanguage('en');
});
