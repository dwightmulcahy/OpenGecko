# OpenGecko

[![CI](https://github.com/dwightmulcahy/OpenGecko/actions/workflows/ci.yml/badge.svg)](https://github.com/dwightmulcahy/OpenGecko/actions/workflows/ci.yml)
[![Release](https://github.com/dwightmulcahy/OpenGecko/actions/workflows/release.yml/badge.svg)](https://github.com/dwightmulcahy/OpenGecko/actions/workflows/release.yml)
[![GitHub release](https://img.shields.io/github/v/release/dwightmulcahy/OpenGecko?sort=semver)](https://github.com/dwightmulcahy/OpenGecko/releases/latest)
[![Dependabot](https://img.shields.io/badge/dependabot-enabled-025e8c?logo=dependabot)](.github/dependabot.yml)
[![License: MIT](https://img.shields.io/badge/License-MIT-yellow.svg)](LICENSE)

Open-source GTO poker solver and trainer that runs in the browser.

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

Offline edition: download `*-offline.zip` from [Releases](https://github.com/dwightmulcahy/OpenGecko/releases) and verify with `sha256sum -c *.sha256`.

## Version label, What's new and About dialog

The page header shows the build version (`v1.4.2` for releases, `dev <commit>` for local builds). Clicking it opens the **What's new** dialog (`src/whats-new.js`): release notes from `changelog.json`, which the release workflow builds from Conventional Commit subjects between tags (`scripts/build_changelog.py` → `src/changelog.json`; other builds get an empty placeholder). After an upgrade it also opens once by itself when there are user-facing changes.

The **About** link next to it opens a dialog with version, commit, edition, build time, server start time, links to the release notes and issue tracker, and **Copy details** for bug reports.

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
npm run build:web        # -> dist/web
npm run build:offline    # -> dist/offline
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
