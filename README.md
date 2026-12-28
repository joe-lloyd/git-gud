<div align="center">
  <img src="resources/icon.svg" width="120" alt="Git Gud logo" />
  <h1>Git Gud</h1>
  <p><strong>A powerful, beautiful Git client with a lane-colored commit graph.</strong><br/>
  Built with Electron + React.</p>
</div>

![Commit graph](docs/screenshots/graph.png)

## Features

- **Commit graph** — every branch as a colored lane, with ref pills, tag
  markers, stash diamonds, and a live "uncommitted changes" node. Handles huge
  histories via virtualized rows + canvas lanes (large repos lay out in a
  worker).
- **Full staging workflow** — file, hunk, and single-line staging; word diff
  and side-by-side views; amend / skip-hooks / sign-off commit options.
- **History surgery** — interactive rebase, squash/drop a selected range,
  cherry-pick, revert, reset, all from the commit context menu.
- **Conflict tooling** — guided conflict editor with ours/theirs/both per
  hunk, plus optional `rerere` auto-resolution.
- **Recovery built in** — reflog browser with restore, bisect wizard, patch
  import/export, clean with type-to-confirm.
- **Host integrations** — sign in to GitHub / GitLab / Bitbucket for
  authenticated push/pull and in-app remote repo creation.
- **Gerrit mode** — auto-detects Gerrit remotes (incl. googlesource.com);
  push for review (`refs/for/…` with topic/WIP), open changes rendered as
  nodes in the graph with amendment history on select, and Change-Id aware
  commit details.
- **Watch your agents work** — a small log lists every commit, pick, merge and
  rebase in the repository, whoever made it. Each one plays back as a before
  and after animation, live or later.
- **Transparent** — the Git Activity log shows every git command the app runs;
  a built-in console prompt covers the rest.
- **Peer connections** — pair two Git Guds (LAN, Tailscale, or through the
  relay) and drive the other machine's repos from your GUI: the host runs every
  git command, you see its working tree live. Read-only mode and per-device
  scopes for anything you don't fully trust.

<table>
  <tr>
    <td><img src="docs/screenshots/staging.png" alt="Staging and committing" /></td>
    <td><img src="docs/screenshots/diff.png" alt="Diff viewer with hunk staging" /></td>
  </tr>
  <tr>
    <td align="center"><em>Stage files, hunks, or single lines</em></td>
    <td align="center"><em>Word diff, side-by-side, chunk staging</em></td>
  </tr>
</table>

## The Git Gud family

| App | What it is | Get it |
| --- | --- | --- |
| **Git Gud** (desktop) | The Electron GUI for macOS, Windows, Linux. | [Latest release](https://github.com/joe-lloyd/git-gud/releases/latest) · [install guide](https://joe-lloyd.github.io/git-gud/install/) |
| **gitgud-headless** | A single-file Node daemon for Linux boxes without a display (NAS, dev server, Pi). Serves its repos over the peer protocol so a desktop Git Gud — or the phone — can pair with it and control git there. systemd unit included. | `curl -fsSL https://raw.githubusercontent.com/joe-lloyd/git-gud/main/scripts/install-headless.sh \| bash` · [docs/headless.md](docs/headless.md) |
| **gitgud-relay** | Zero-dependency rendezvous service you host (`deploy/relay/azure.sh` = one command on Azure) so every paired device reaches your machines from anywhere, as long as they are on. Only forwards ciphertext — the host's pinned TLS runs end to end through it; phones route by TLS SNI. | `gitgud-relay-<version>.js` on each release · [docs/relay.md](docs/relay.md) |
| **Companion app** (Android / iOS, Expo) | Read-only phone client: machines → repos → graph → working tree → diffs, live over SSE, optional push when a repo changes. Pairs by scanning a QR; refuses every write before it hits the wire. | Scan the QR in the [release notes](https://github.com/joe-lloyd/git-gud/releases/latest) to sideload the APK · [docs/companion.md](docs/companion.md) |

All four speak one protocol (`packages/peer-protocol`): HTTPS JSON-RPC +
SSE on port 47831, self-signed certificates pinned at pairing, 6-digit pairing
codes, per-device read-only and scopes. Pairing details, Tailscale recipe,
and the security model are in the [peer connections guide](docs/user-guide.md#peer-connections).

## Documentation

**📖 [joe-lloyd.github.io/git-gud](https://joe-lloyd.github.io/git-gud/)** — the
docs site: install walkthroughs per platform, the user guide, and every spec.
Send colleagues there rather than a bare `.dmg`; the
[install guide](https://joe-lloyd.github.io/git-gud/install/) explains the
unsigned-app warnings they'll hit.

Same content, in the repo:

- **[User guide](docs/user-guide.md)** — how to use everything, with screenshots.
- **[Git feature coverage](docs/git-features.md)** — what we support, what's partial, what's planned.
- **[Headless daemon](docs/headless.md)** · **[Companion app](docs/companion.md)** · **[Relay](docs/relay.md)** — the remote pieces.
- **[Design system](docs/design/design-system.md)** — color tokens, typography, components; plus the **[icon reference](docs/design/icons.md)** every UI icon must come from.

## Provider sign-in (GitHub · GitLab · Bitbucket)

The Integrations panel connects the app to the major hosts. While connected,
push/pull/fetch against that host authenticate automatically (per-host
`http.<host>.extraheader` injection — no credential helper needed), and you can
create remote repositories from inside the app.

- **GitHub** — works out of the box: the public OAuth client ID ships with the
  app (`src/renderer/lib/github.ts`) and sign-in uses GitHub's device flow.
  Set `VITE_GITHUB_CLIENT_ID` in `.env` only to point at your own OAuth app.
- **GitLab** — sign in with a Personal Access Token (scopes `api`,
  `write_repository`); self-hosted instances supported via the Host field.
- **Bitbucket** — sign in with your username plus an app password / API token
  (Account read; Repositories read/write/admin).

Tokens are stored encrypted on-device via Electron `safeStorage`. The
`GH_TOKEN` in `.env` is unrelated: it's only for `pnpm release` (uploading
installers to GitHub Releases).

## Gerrit mode

Gerrit workflows don't use pushed branches — you push `HEAD:refs/for/<branch>`
and iterate by amending. Git Gud detects Gerrit remotes (`.gitreview`, the
commit-msg Change-Id hook, `*.googlesource.com` / `review.*` hosts, port
29418) and offers a per-repo Gerrit mode (stored in the repo's git config
under `gitgud.gerrit.*`). Nothing changes for non-Gerrit repos.

With the mode on:

- **Push for review** becomes the primary toolbar action — target branch,
  topic, WIP, and private options; plain/force push stay in the caret menu.
  Gerrit rejections (missing Change-Id, no new changes) get targeted messages.
- **Open changes appear in the graph**: each open change's current patchset is
  mirrored to a local `refs/gitgud/changes/<n>` ref and rendered as a node
  with a dashed `#<number>` pill — one node per change, pruned when it merges.
- **Selecting a change node** shows its amendment history (all patchsets with
  kind and date) in the commit detail, with a link to the change on the host.
- **Stale bases are labeled**: when a chained change still builds on an older
  patchset, that commit gets a dimmed "outdated" pill and a jump-to-current
  action instead of appearing as an anonymous orphan node.
- **Amend-friendly**: the force-push warning becomes a "creates a new
  patchset" hint, and Change-Id trailers render as pills linking to the host.

Authentication reuses what git already has: requests try stored HTTP
credentials (Settings → Gerrit), then git's `http.cookiefile` (how
googlesource authenticates), then anonymous. googlesource clone hosts are
mapped to their `…-review.googlesource.com` API host automatically.

## Development

```bash
pnpm install --ignore-scripts
pnpm dev          # start Electron dev mode
pnpm build        # build for production
pnpm check        # types, lint and tests: what a pull request must pass
pnpm typecheck    # tsrs, compared with lint/type-baseline.json
pnpm lint         # oxlint, then fallow
pnpm test         # vitest, once
pnpm mutate       # mutation testing with Stryker (heavy)
pnpm test:repos   # build throwaway test repos under ~/Projects/MyProjects/git-gui-test-repos
pnpm lab          # build conflict/auto-fix scenario repos under …/git-gui-test-repos/conflict-lab (pnpm lab -- --list)
pnpm build:icon   # rebuild app icon from resources/icon.svg
pnpm build:headless && pnpm headless --help   # single-file Linux daemon (out/headless/main.js)
pnpm build:relay && pnpm relay --port 47833   # rendezvous/relay service (out/relay/main.js)
```

The companion app lives in `apps/companion` (Expo SDK 53) and the shared wire
types in `packages/peer-protocol`; both are pnpm workspace members, so the root
`pnpm install` covers them.

```bash
cd apps/companion
pnpm exec expo prebuild --platform android --no-install   # generates android/ (gitignored)
pnpm exec expo run:android                                 # needs Android Studio / SDK + JDK 17
pnpm apk                                                   # the release APK, from the generated android/
pnpm typecheck && pnpm test
```

## Docs site

`docs-site/` is a VitePress site published to GitHub Pages by
`.github/workflows/docs.yml` on every push to `main` that touches `docs/`,
`openspec/specs/`, or the site itself.

```bash
cd docs-site
pnpm install
pnpm dev        # local preview at http://localhost:5173/git-gud/
pnpm build      # production build into .vitepress/dist
```

It has its own lockfile (and its own `pnpm-workspace.yaml`) so VitePress never
lands in the app's dependency tree. Only the install guides under
`docs-site/install/` and the landing page are written there — the guides,
design docs, specs, and screenshots are copied out of this repo at build time by
`docs-site/scripts/sync-content.mjs`, so `docs/` stays the source of truth. Edit
the originals; the generated directories are gitignored.

## Testing

```bash
pnpm test                                         # run the whole suite once
pnpm vitest                                       # watch mode
pnpm test test/backend/git-service-bulk.test.ts   # a single file
```

Two tiers:

- **Integration** (`test/backend/`): spin up throwaway git repos in a temp dir and exercise `GitService` — commits, bulk squash/drop/cherry-pick/revert, worktree add/remove, streaming commit capture, range stat. These run the real `git` binary, so they're slower; the vitest `testTimeout` is raised to 20s for them.
- **Unit** (`src/renderer/test/`, `test/frontend/`): pure helpers — ref grouping/collapse, contiguous-range selection, worktree-path derivation — plus a guard test that fails if any renderer code reintroduces native `window.confirm`/`alert` (use the in-app `ConfirmModal` instead).

Vitest runs them as two projects: `node` for everything without a page, and
`page` (jsdom) for `test/frontend/`.

## Checks

`.github/workflows/check.yml` runs `pnpm check` on every pull request, and
packages and starts the app on Linux.

The lint and type rules are stricter than the code that was here before them.
What they found then is recorded, so only new findings fail:

| Tool | Record | After you fix old findings |
| --- | --- | --- |
| tsrs | `lint/type-baseline.json` | `pnpm typecheck --prune` |
| oxlint | `oxlint-suppressions.json` | `pnpm exec oxlint --prune-suppressions` |
| fallow | `lint/fallow-baselines/` | the same fallow command with `--save-baseline` |

`pnpm prove` checks the `//@` contracts in the files that `LemmaScript-files.txt`
lists. It is for the few functions where one missed case is expensive, such as
the interactive rebase plan, which must never lose a commit. It downloads the
Dafny prover to `~/.cache/dafny` the first time, and runs on Linux x64 and macOS.
After you change such a function, run `pnpm prove regen <file>` and commit the
`.dfy` and `.dfy.gen` files next to it.

`architecture.json` lists which folder under `src/` may import which. Lint rules
that ask for newer JavaScript than Node 20 has are off, because the headless
daemon supports Node 20.

## Building installers

```bash
pnpm dist         # build + package installers for the current platform into dist/
pnpm dist:mac     # mac-only (.dmg + .zip in dist/)
```

A locally built app is never quarantined, so it opens straight away. A
*downloaded* `.dmg` is another matter — macOS reports the unsigned build as
"damaged" until the quarantine flag is cleared; the
[install guide](https://joe-lloyd.github.io/git-gud/install/macos) covers it.
`scripts/install-macos.sh` (the `curl | bash` installer the guide leads with)
sidesteps the flag entirely by downloading outside the browser.

## Releasing (in-app updates)

The app checks GitHub Releases on launch — `electron-updater` on Windows/Linux,
and the custom `src/main/mac-updater.ts` on macOS (Squirrel.Mac refuses to swap
an unsigned bundle, so that path downloads, verifies, and replaces the app
itself). To ship an update:

1. From a clean, up-to-date `main`, run `pnpm release:patch` (or `release:minor` / `release:major`).
2. The script bumps `version` in `package.json` on a `release/vX.Y.Z` branch, opens and merges a `release vX.Y.Z` pull request, then tags the merged commit and pushes the tag. `main` only accepts pull requests, so the bump cannot be pushed to it directly. The script needs an authenticated `gh`.
3. For a dev build, run `pnpm release:dev` on a feature branch. It commits the bump to that branch and pushes the branch and a prerelease tag.
4. GitHub Actions (`.github/workflows/release.yml`) builds macOS / Linux / Windows installers, the headless daemon + relay (`gitgud-headless-<v>.js`, `gitgud-relay-<v>.js`, with `.sha256`), and the Android companion APK, and publishes everything to the matching GitHub Release. The release notes get a **QR code of the APK's download URL** — scan it with your phone to sideload the companion app straight from the release.

   The release stays a hidden draft until every installer is there. If GitHub had no free Mac, run **Release** by hand (Actions → Release → Run workflow) with the tag and **Build the Mac app** ticked. It builds only the Mac app, from the tag, and then publishes.

5. Running apps see the new version within ~5 seconds of launch, download in background, and the new binary swaps in on next quit. `gitgud-headless update` does the same for the daemon.

The APK builds from caches that `.github/workflows/android-cache.yml` keeps on
`main`: Gradle's downloads and outputs, and the compiled C++. Without them it
takes 9 to 15 minutes instead of 3.

The APK is signed with the React Native template's public `debug.keystore`
unless you add repo secrets `COMPANION_KEYSTORE_B64` (base64 of a `.keystore`),
`COMPANION_KEYSTORE_PASSWORD`, `COMPANION_KEY_ALIAS`, `COMPANION_KEY_PASSWORD`
— then `scripts/companion-android-signing.mjs` switches the release build to
that key. Either way the signing key is stable, so a newer APK installs over
the old one. Switching keys later means uninstalling first.

Local manual publish (skip Actions):

```bash
cp .env.example .env       # then paste your GH_TOKEN inside
pnpm release               # reads .env, builds, uploads to the GitHub Release
```

`.env` is gitignored. Generate the token at <https://github.com/settings/tokens> with the `repo` scope. If the token leaks, revoke it from the same page immediately.

## Layout

- `src/main/` — Electron main process + GitService (wraps `simple-git` + raw git); `peer-*.ts` is the peer server/client/store, `qr.ts` the zero-dep QR encoder
- `src/preload/` — IPC contract surfaced as `window.gitApi`
- `src/renderer/` — React UI (Sidebar / Graph / DiffViewer / WorkingTree / right-panel slot)
- `src/headless/` — the Linux daemon (CLI, JSONC config, control socket, systemd unit in `resources/`)
- `src/relay/` — the rendezvous/relay service (`deploy/relay/Dockerfile`)
- `packages/peer-protocol/` — shared wire types + method lists for every client
- `apps/companion/` — Expo companion app (`modules/pinned-fetch` = native certificate pinning)
- `resources/` — app icon source + generated assets
- `scripts/` — build-time helpers, installers (`install-macos.sh`, `install-headless.sh`), release QR
- `docs/` — user guide, feature coverage, README screenshots
- `docs-site/` — VitePress site (install guides + everything above), deployed to GitHub Pages
- `openspec/changes/` — in-flight feature plans (proposals, specs, tasks)
