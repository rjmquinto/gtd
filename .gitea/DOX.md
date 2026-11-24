# .gitea

## Purpose
Gitea Actions CI/CD: gate pull requests and publish releases. Modelled on the
sibling `josh/tasks` pipeline, adapted to this repo's single-binary shape.

## Ownership
Owns `workflows/`. The `Dockerfile` the release workflow builds is owned by the
root; the release version lives in `../VERSION`; the test commands the jobs run
are the root `Makefile`'s targets.

## Local Contracts

### `workflows/pr.yml` (on `pull_request` → main) — four required checks
- **`version-check`** — fails unless `../VERSION` is incremented and semver-greater
  than the base branch's.
- **`go-test`** — `make vet`, then a hard gofmt gate, then `go build ./cmd/gtdd`
  and `make test-go`. `make vet` prints gofmt diffs but **exits 0**, so the
  failing gofmt check is written out explicitly in the workflow; the Makefile
  target stays diff-for-humans. Uses `make test-go` rather than `go test ./...`
  so the `GO_PKGS` filter keeps the walk out of `web/*/node_modules`.
- **`web-test`** — `npm ci`, `typecheck` (`tsc -b`), `lint`, `test`. The
  type-check is load-bearing: vitest transpiles without type-checking, so
  without it a type error in a `*.test.ts` file passes CI and breaks
  `make build-web`.
- **`dist-check`** — runs `make build-web` and fails if `git status --porcelain
  web/gtd/dist` is non-empty. **This check has no counterpart in `tasks`.** It
  exists because `web/gtd/dist` is committed build output that `go build` and the
  image embed: a `web/gtd/src` change merged without `make build-web` ships a shell
  referencing assets that are not in the repository.

### `workflows/release.yml` (on `push` → main)
- **`gate`** runs the full `make test` (Go suite + `tsc -b` + vitest). The
  `release` job `needs` it. This is not redundant with `pr.yml`: **main takes
  direct pushes in this repo**, and those never run `pr.yml`, so without `gate`
  a direct push would publish an image from code no CI had built. (In `tasks`
  this slot holds the real-Postgres integration tests instead; gtd has no
  integration tier — the store tests use temp-file SQLite inside the normal
  suite.)
- **`release`** builds **one** image — gtdd is a single binary serving the API
  and the embedded PWA — and pushes `<host>/josh/gtd` tagged with the version
  **and** `latest`, then creates a Gitea release `v<VERSION>`. HTTP 409 on the
  release POST is tolerated (already exists), anything else fails the job. The
  build always uses `--pull --no-cache`: the runner is shared, so cached base
  layers or a cached `apk upgrade` would ship old packages.
- Nothing here deploys. `compose.yml` is pull-based; bump the tag and
  `docker compose up -d` on the host.

### Repo-specific notes
- **Do not copy `tasks`' `GIT_DEFAULT_HASH: sha256`.** That repo uses Git's
  SHA-256 object format; gtd uses the default sha1, so `actions/checkout` needs
  no help. Setting it here would create a mismatched workspace.
- The image build context must keep `.git` (see the root `.dockerignore`) so
  `go build` stamps `vcs.revision`, which `/healthz` reports and the
  deploy-twice check (M-2 in `docs/operations.md`) reads.
- Node is pinned to `22` in the workflows. There is no `.nvmrc` or `engines`
  field; if `dist-check` ever fails on a byte-identical source tree, a toolchain
  drift between CI and the committing machine is the first thing to check.
- `../VERSION` (semver) is the single source of truth for image tags and release
  names. Bump it in every PR — `version-check` enforces it.

## Work Guidance / prerequisites (configure once on the Gitea instance)
- Actions enabled on the repo (it is), with a runner labelled `ubuntu-latest`
  that can reach the internet and run Docker. The instance runner is shared —
  `josh/tasks` runs green with zero *repo-scoped* runners — so gtd inherits it.
- **`release.yml` authenticates with a `PAT` secret.** The auto-provided
  `GITEA_TOKEN` proved unreliable for package pushes on this instance. A token
  with `write:package` and `write:repository` must exist as an Actions secret
  named `PAT`, visible to this repo (user-level, or set on the repo).
- **Branch protection is not code.** Enable it on `main` and mark
  `version-check`, `go-test`, `web-test` and `dist-check` as required status
  checks, or a PR can still merge with them red.

## Verification
- YAML parses:
  `python3 -c "import yaml,glob;[yaml.safe_load(open(f)) for f in glob.glob('.gitea/workflows/*.yml')]"`
- What the PR gate runs, reproduced locally: `make vet`, `make test-go`,
  `npm --prefix web/gtd run typecheck`, `npm --prefix web/gtd run lint`,
  `npm --prefix web/gtd test`, and `make build-web` followed by
  `git status --porcelain web/gtd/dist` (must be empty).
- What the release gate runs: `make test`.

## Child DOX Index
- (none)
