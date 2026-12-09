<!-- Thanks for contributing to ClaudeRust. One topic per pull request; CONTRIBUTING.md has the details. -->

## What and why
<!-- What changes for the person using the app, and why. Link the issue it closes: Closes #123 -->

## Type
- [ ] Bug fix
- [ ] New feature
- [ ] Documentation
- [ ] Refactor / chore

## How it was tested
<!-- The tests you added, and what you tried by hand (system, engine). -->

## Checklist
- [ ] `cargo test --no-default-features` and `cargo clippy --no-default-features --all-targets -- -D warnings` pass (in `src-tauri`)
- [ ] `npm run lint` and `npm run test:ui` pass
- [ ] `npm run e2e` passes (Windows; otherwise CI runs it)
- [ ] New interface text has English and Turkish versions in `ui/js/i18n.js`
- [ ] README or `dev/README.md` updated if behaviour or setup changed
- [ ] No keys, tokens, personal paths or real chat transcripts committed
