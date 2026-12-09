# OpenGecko

[![CI](https://github.com/dwightmulcahy/OpenGecko/actions/workflows/ci.yml/badge.svg)](https://github.com/dwightmulcahy/OpenGecko/actions/workflows/ci.yml)
[![Release](https://github.com/dwightmulcahy/OpenGecko/actions/workflows/release.yml/badge.svg)](https://github.com/dwightmulcahy/OpenGecko/actions/workflows/release.yml)
[![GitHub release](https://img.shields.io/github/v/release/dwightmulcahy/OpenGecko?sort=semver)](https://github.com/dwightmulcahy/OpenGecko/releases/latest)
[![Dependabot](https://img.shields.io/badge/dependabot-enabled-025e8c?logo=dependabot)](.github/dependabot.yml)
[![License: MIT](https://img.shields.io/badge/License-MIT-yellow.svg)](LICENSE)

Open-source GTO poker solver and trainer that runs in the browser. It's inspired by apps like GTO Gecko, with no account and no paywall; all computation happens client-side.

| Module | What it does |
|---|---|
| **Ranges** | 13×13 preflop charts for 6-max 100bb (RFI and facing-open spots). Paint to edit, import/export as JSON, saved in your browser. |
| **Solver** | Heads-up postflop solver (flop, turn or river) using Discounted CFR with full card removal. Browse the strategy tree with per-hand frequencies and EV; deal turns and rivers. |
| **Equity** | Range-vs-range equity: exact enumeration for 2 players on a flop or later, Monte Carlo for preflop and up to 6 players. |
| **Trainer** | Preflop and postflop drills on a 6-max table, graded by GTO frequency and EV loss with plain-English explanations; full hands; push/fold tournament drills under ICM; review queue for misses, rating, stats, leak finder and hand-history replay. |

> The starter preflop charts are hand-made approximations, not solver output. Not affiliated with GTO Gecko or GTO Solutions AS.

## Quick start

```bash
cp .env.example .env
docker compose up -d --build
curl http://localhost:8080/health
```

QNAP: `docker compose -f compose.qnap.yaml pull && docker compose -f compose.qnap.yaml up -d`

Both Compose files run with a read-only root filesystem, dropped capabilities,
`no-new-privileges`, bounded memory/PIDs/shared memory, an init process, a
graceful shutdown window, and rotated JSON logs. Ensure `QNAP_DATA_DIR` is
writable by the container user before deployment.

Offline edition (one `index.html` that runs from disk): download `*-offline.zip` from [Releases](https://github.com/dwightmulcahy/OpenGecko/releases) and verify with `sha256sum -c *.sha256`.

## How the solver works

- **Algorithm:** vector-form Discounted CFR (α=1.5, β=0.5, γ=2) with alternating updates; regrets and strategy sums per hand at every decision node.
- **Showdowns** use an O(n log n) sweep over hands sorted by strength; per-card reach sums handle card removal (also used for fold payoffs).
- **Chance nodes** enumerate every turn/river card, weighted 1/(remaining deck − 4), exact with card removal.
- **Exploitability** comes from a best-response pass per player, reported as % of the starting pot. Subtrees the opponent never reaches are pruned.
- **Tests:** a nut-vs-air river toy game reproduces theory (bluffs = ⅓ of a pot-sized betting range, bluff-catchers call 50%); real river and turn spots converge below 0.5% of pot.

| Spot (single thread) | Typical time to ~0.5% of pot |
|---|---|
| River, full ranges, 3 sizes | < 1 s |
| Turn, full ranges, 2 sizes | ~30–60 s |
| Flop, narrow ranges, 1 size per street | ~5 min |

Large flop trees are refused by the memory guard.

## Roadmap

- [ ] Rust → WASM engine backend (e.g. wrapping [`b-inary/postflop-solver`](https://github.com/b-inary/postflop-solver), AGPL) plus multithreading
- [ ] Suit isomorphism and 16-bit compressed storage for flop trees
- [ ] Node locking, saving/loading solves, hand-history import
- [ ] Solver-generated preflop charts
- [x] ICM push/fold (3-handed) with chip-EV comparison, [validated against published results](docs/icm-validation.md)
- [ ] ICM postflop, bubble with more players, MTT and Spin trees (#5)

## Player accounts

Optional guest or registered play, like Qwixx AI. Set SMTP in `.env` and players can register with a six-digit email code; their progress is saved on the server (SQLite in the `/data` volume) and follows them across devices. Without SMTP, progress simply stays in each browser. Setup and details: [docs/PLAYER_ACCOUNTS.md](docs/PLAYER_ACCOUNTS.md).

## Version label, Build information and What's new

The build version sits next to the OpenGecko title (`v1.4.2` for releases, `dev <commit>` for local builds). Clicking it opens the **Build information** dialog, the same one the other apps use: version, commit, edition, build time, server start time, links to the release notes and issue tracker, and **Copy details** for bug reports.

The **What's new** link in the header (shown once there are notes) opens the release notes dialog (`src/public/whats-new.js`): release notes from `changelog.json`, which the release workflow builds from Conventional Commit subjects between tags (`scripts/build_changelog.py` → `src/changelog.json`; other builds get an empty placeholder). After an upgrade it also opens once by itself when there are user-facing changes.

`scripts/build.mjs` writes this to `build.json` and embeds it in `index.html` (so it also works without a server):

| Field | Release build | Local `docker compose up --build` | `npm run build:*` |
|---|---|---|---|
| version | tag without `v` (`APP_VERSION`) | `dev` | `APP_VERSION` or `dev` |
| commit | `GIT_SHA` | read from `.git` (compose passes it as the `git` build context) | `GIT_SHA`, or `GIT_DIR=.git` |
| repository | `REPOSITORY` (`owner/repo`) | `.git` remote `origin` (GitHub only) | `GITHUB_REPOSITORY`, or `GIT_DIR=.git` |

The server adds its start time at `GET /api/about`. Nothing in either reveals dependency versions.

## Development

```bash
npm ci
npm run dev              # Vite dev server
npm run typecheck && npm test   # tsc + engine unit tests (vitest)
npm run build:web        # -> dist/web
npm run build:offline    # -> dist/offline (single self-contained index.html)
npm run bench            # solver timings
pip install -r requirements-dev.txt && pytest
npx playwright install chromium && BASE_URL=http://localhost:8080 npm run test:smoke
```

CI pins every external GitHub Action to an immutable commit SHA, pins the
Docker base image by version and multi-architecture digest, and rejects fixable
high or critical image vulnerabilities with Trivy. Dependabot keeps those pins
reviewable and current.

## Releasing

1. Merge to `main`.
2. `git tag v1.2.3 && git push origin v1.2.3`
3. The Release workflow verifies the tag is on `main`, reruns CI, and publishes
   the multi-architecture image, offline ZIP, SHA-256 checksum, and grouped
   Conventional Commit release notes.

For the newest stable `v1.2.3` release, Docker receives `1.2.3`, `1.2`, `1`,
and `latest`. Older releases publish only their exact version, so rerunning or
backfilling an old tag cannot move a rolling tag backward. Tags containing `-`
(for example `v1.3.0-rc.1`) are prereleases and publish only the exact tag.

Registry: Docker Hub when the `DOCKERHUB_USERNAME` variable and `DOCKERHUB_TOKEN` secret are both set (optional `DOCKERHUB_REPO`, e.g. `user/app`); otherwise `ghcr.io/<owner>/<repo>`, with no setup. The release run shows a notice when it falls back to GHCR.

## License

[MIT](LICENSE)
