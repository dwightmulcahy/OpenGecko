# CLAUDE.md

OpenGecko — Open-source GTO poker solver and trainer that runs in the browser (TypeScript + Vite, no framework). Static files are served by `server.mjs` in a hardened container.

## Commands

```bash
npm ci
npm run dev              # Vite dev server
npm run typecheck        # tsc
npm test                 # vitest engine tests (tests/unit)
npm run test:server      # node:test API tests for player accounts (tests/server)
npm run build:web        # -> dist/web (multi-file)
npm run build:offline    # -> dist/offline (single index.html, works from file://)
pip install -r requirements-dev.txt && pytest   # build/release/policy tests
BASE_URL=http://localhost:8080 npm run test:smoke   # Playwright against a running server
npm run bench            # solver timing for river/turn/flop spots
```

## Layout

- `src/engine/` — cards, hand evaluator, range parser, equity, `solver.ts` (vector-form Discounted CFR, card removal), `icm.ts` (Malmuth–Harville), `pushfold.ts` (3-handed push/fold equilibrium by fictitious play), `worker.ts` (Web Worker API).
- `src/data/preflopEquity.ts` — generated 169×169 all-in equity table; regenerate with `npx tsx scripts/gen-preflop-equity.ts`.
- `src/ui/` — vanilla-TS views (preflop charts, solver, equity, trainer), `client.ts` talks to the worker.
- `src/data/charts.ts` — starter preflop charts (hand-authored approximations, not solver output).
- `src/index.html`, `src/about.mjs`, `src/app.css`, `src/public/whats-new.js` — template shell: version label, About and What's new.
- `server.mjs` + `server/accounts.mjs` (SQLite accounts, email codes, saved stats) + `server/mailer.mjs` (dependency-free SMTP). `src/ui/account.ts` is the guest/sign-in UI; `src/ui/store.ts` switches where progress lives (local / guest session / player account). See `docs/PLAYER_ACCOUNTS.md`.
- `scripts/build.mjs` — runs Vite (`vite.config.mjs`, mode = edition) and writes/embeds build info.

## Gotchas

- The server sends `Content-Security-Policy: default-src 'self'`: no inline scripts/styles, no `blob:` workers in the web edition. Set styles via CSSOM (`el.style.cssText`), never `setAttribute('style')`. `client.ts` picks an inline (blob) worker only for the offline edition.
- Workers build as `iife` (classic); module workers from blob/file URLs fail in some contexts.
- Solver memory grows with boards × tree nodes × hands; the UI refuses trees over the memory limit. Flop trees must stay small.
- Accounts need Node's built-in `node:sqlite` (Node ≥ 22.13; CI and the image use 24+/26). `MAIL_TRANSPORT=log` prints codes for local testing; never use it in production.
- Engine changes need a passing `npm test`; the river toy-game test checks solver correctness against theory.

## Git workflow (applies to every change)

1. **One PR per change.** Every change goes through its own pull request and is merged only after CI passes. If CI fails, keep fixing it on the same branch until it is green.
2. **Merge order.** When several PRs are open, merge them in a deliberate order (dependencies first), rebasing each onto the updated default branch before merging.
3. **Conventional Commits.** Commit messages and PR titles use `feat:`, `fix:`, `docs:`, `test:`, `ci:`, `build:`, `refactor:`, `chore:` … (release notes and version bumps are built from them).
4. **No direct commits to the default branch.** It only changes by merging or rebasing PRs.
5. **Claude merges, rebases and fixes its own PRs.** No need to ask. After pushing, open the PR via REST (`gh api repos/dwightmulcahy/OpenGecko/pulls -f title=… -f head=… -f base=main -f body=…`; GraphQL/`gh pr create` is blocked in Claude sessions). If CI fails, fix it on the same branch; if the PR falls behind or conflicts with `main`, rebase it and force-push the branch (`--force-with-lease`). Once every check run passes (`gh api repos/dwightmulcahy/OpenGecko/commits/<sha>/check-runs`), merge it as a **squash** whose commit message is a Conventional Commit (normally the PR title plus its number, e.g. `feat: add X (#12)`): `gh api -X PUT repos/dwightmulcahy/OpenGecko/pulls/<n>/merge -f merge_method=squash -f commit_title="feat: add X (#12)"`. Never a merge commit or a plain rebase-merge. A check stuck as in progress after its workflow run finished can be cleared by re-running that run. Never merge with failing or pending checks.
