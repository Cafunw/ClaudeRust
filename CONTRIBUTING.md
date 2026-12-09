# Contributing to ClaudeRust

Thanks for helping. ClaudeRust is a desktop client for Claude: all the
application logic is Rust (Tauri 2, in `src-tauri/`), and the interface is
plain HTML, CSS and JavaScript modules in `ui/`, with no framework, no bundler
and no JS build step. Contributions are accepted under the project's
[MIT license](LICENSE).

---

## What helps most

- **Bug reports** with steps to reproduce: use the
  [bug report form](https://github.com/Cafunw/ClaudeRust/issues/new?template=bug_report.yml).
- **Fixes**, especially on **macOS and Linux**: the app is developed and
  tested by hand on Windows, and the macOS and Linux installers have not been
  tried by hand yet (see the *Known limits* in [CHANGELOG.md](CHANGELOG.md)).
- **Features Claude Desktop has and ClaudeRust lacks**, or ways to do one
  better. Please open a
  [feature request](https://github.com/Cafunw/ClaudeRust/issues/new?template=feature_request.yml)
  first, so the shape can be agreed before you write the code.
- **Wording** of the interface in English or Turkish (`ui/js/i18n.js`), and
  the README and `dev/README.md`.
- **Tests** for paths that only have a stand-in today.

Not accepted: changes that call the Messages API with Claude subscription
tokens, private endpoints or copied session tokens. The README explains why:
the Claude account works only through the official Claude Code CLI.

Security problems go through GitHub's private vulnerability reporting, not
through an issue: see [SECURITY.md](SECURITY.md).

---

## Setup

You need Rust (stable, with clippy) and Node.js 18 or later for the Tauri
CLI; CI runs the UI lint and tests with Node 26. On Linux, also:

```bash
sudo apt-get install -y libwebkit2gtk-4.1-dev libayatana-appindicator3-dev librsvg2-dev libxdo-dev libssl-dev
```

Then:

```bash
git clone https://github.com/Cafunw/ClaudeRust.git
cd ClaudeRust
npm install
npx tauri dev --config dev/e2e.conf.json
```

`dev/e2e.conf.json` gives the development copy its own identifier
(`dev.clauderust.e2e`), so it keeps its own settings, chats and stored API
key apart from an installed ClaudeRust and can run next to it. A plain
`npx tauri dev` uses the installed app's identifier. A development copy
reloads its window when a file in `ui/` changes; release builds embed `ui/`
in the binary.

No API key or network is needed for development: `dev/mock_api.py` is a local
stand-in for the Claude API. [dev/README.md](dev/README.md) shows how to point
the app at it, which messages trigger which kind of reply, and the fake MCP
server.

---

## Checks

What CI runs on every push and pull request, from the repository root:

```bash
cd src-tauri
cargo test --no-default-features
cargo clippy --no-default-features --all-targets -- -D warnings
cd ..
npm run lint        # ESLint for ui/js
npm run test:ui     # unit tests of ui/js (ui/test, node --test)
npm run e2e         # end to end, Windows only
```

- `cargo test` talks to a local mock of the API. Tests that need a real
  Claude Code CLI, and benchmarks, are `#[ignore]`d.
- `npm run e2e` builds and starts a development copy of the app off-screen,
  with its own data and the test key, drives it over the WebView2 debugging
  port (9333, or the next free one), and stops it. It works only on Windows,
  the first build takes several minutes, and the logs are in `target/e2e`.
  On macOS and Linux, run the other checks; CI runs the e2e suite on Windows
  for your pull request. [dev/README.md](dev/README.md) has the details.
- After changing Rust dependencies, regenerate
  [THIRD_PARTY_LICENSES.md](THIRD_PARTY_LICENSES.md) with
  `python3 dev/third_party_licenses.py`.

Installers: `npm run build:unsigned` writes them to `target/release/bundle`.
A plain `npm run build` also makes the signed update files, so it needs the
updater signing key, which only the Release workflow has.

---

## Code style

- Rust: no clippy warnings (`-D warnings`). Unit tests sit in the module
  they test (`#[cfg(test)]`); tests across modules are in `src-tauri/tests`.
- Interface: ES modules in `ui/js`, no framework and no runtime npm
  dependencies. Third-party libraries are vendored in `ui/vendor` with their
  licenses.
- Every text the interface shows goes through `t()` in `ui/js/i18n.js`, with
  an English and a Turkish version.
- Comments explain why, not what the code already says.
- New behaviour comes with its tests in the same change: `ui/test` for the
  interface's logic, `ui/e2e` for a flow through the app.

---

## Commits and pull requests

- One topic per pull request, against `main`, with every check green.
- Commit subjects are one plain sentence about what changes for the person
  using the app, with no type prefix, for example *Delete many sessions at
  once* or *Draw a conversation's reloads in the order they were asked for*.
  The body says why, and what was tested.
- Say in the pull request what users will notice. `CHANGELOG.md` is written
  for users when a release is made, and that text helps.
- AI-assisted contributions are welcome (the project itself is built with
  Claude Code), as long as you have read, run and tested what you submit.
- Never commit keys, tokens, personal paths such as your user folder, or
  real chat transcripts. Tests use made-up values such as `sk-ant-test`.

---

## Code of conduct

Everyone taking part is expected to follow the
[code of conduct](CODE_OF_CONDUCT.md).
