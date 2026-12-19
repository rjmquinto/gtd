.DEFAULT_GOAL := build

# Local dev database (gitignored).
GTD_DB ?= dist-local/gtd.db
# Local hand-off drop folder (M26; Strata's since M37), shared by `make run`
# and `make run-strata`. Must be absolute; its parent must exist.
GTD_NOTES_INBOX ?= $(CURDIR)/dist-local/handoff/inbox

# Go package set for our own code, derived so a new top-level package can't be
# silently dropped from the gate. The filter keeps `./...` from walking into
# web/*/node_modules, which after `npm install` holds a stray vendored Go package
# (flatted) that is not ours. `go list` does not type-check, so this keeps
# working even if that vendored file ever breaks.
GO_PKGS := $(shell go list ./... | grep -v '/node_modules/')

# The web projects, one per app (each its own npm project with committed dist/).
WEB_APPS := gtd strata

.PHONY: build
build:
	go build -trimpath -o dist-local/gtdd ./cmd/gtdd
	go build -trimpath -o dist-local/stratad ./cmd/stratad

.PHONY: run
run:
	mkdir -p $(dir $(GTD_NOTES_INBOX))
	GTD_ADDR=127.0.0.1:8080 GTD_DB=$(GTD_DB) GTD_NOTES_INBOX=$(GTD_NOTES_INBOX) go run ./cmd/gtdd

# Strata beside a local gtdd: it shares gtdd's auth.db (run `make run` once
# first, so the account exists).
.PHONY: run-strata
run-strata:
	mkdir -p $(dir $(GTD_NOTES_INBOX))
	STRATA_ADDR=127.0.0.1:8081 STRATA_DB=dist-local/strata.db STRATA_AUTH_DB=dist-local/auth.db STRATA_HANDOFF=$(GTD_NOTES_INBOX) go run ./cmd/stratad

# Full milestone gate: Go suite, then the frontend type-check and suite.
# `npm run test` is `vitest run`, which transpiles without type-checking, so a
# type error confined to a *.test.ts file would otherwise pass the gate while
# breaking `make build-web` (`tsc -b`) — and web/gtd/dist is committed, so that is a
# broken deploy. `typecheck` runs the same `tsc -b` and closes the hole.
.PHONY: test
test: test-go
	for app in $(WEB_APPS); do \
		npm --prefix web/$$app ci && \
		npm --prefix web/$$app run typecheck && \
		npm --prefix web/$$app run test || exit 1; \
	done

# Go-only tests: the fast inner loop while working on the backend.
.PHONY: test-go
test-go:
	go test $(GO_PKGS)

# Build every app's PWA into web/<app>/dist (committed build output).
.PHONY: build-web
build-web:
	for app in $(WEB_APPS); do \
		npm --prefix web/$$app ci && npm --prefix web/$$app run build || exit 1; \
	done

.PHONY: vet
vet:
	go vet $(GO_PKGS)
	gofmt -l -d cmd internal web

.PHONY: tidy
tidy:
	go mod tidy

# Manual verification against a real running origin (localhost or the tunnel
# host). NOT part of `test` / `test-go` — the gate stays Go + node only, no
# Chrome and no network.
.PHONY: verify
verify:
	HOST=$(HOST) bash scripts/verify.sh

.PHONY: docker
docker:
	docker build -t gtdd:local .

.PHONY: clean
clean:
	rm -rf dist-local
