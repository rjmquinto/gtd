.DEFAULT_GOAL := build

# Local dev database (gitignored).
GTD_DB ?= dist-local/gtd.db
# Local notes inbox (M26). Must be absolute; its parent must exist.
GTD_NOTES_INBOX ?= $(CURDIR)/dist-local/notes/inbox

# Go package set for our own code, derived so a new top-level package can't be
# silently dropped from the gate. The filter keeps `./...` from walking into
# web/*/node_modules, which after `npm install` holds a stray vendored Go package
# (flatted) that is not ours. `go list` does not type-check, so this keeps
# working even if that vendored file ever breaks.
GO_PKGS := $(shell go list ./... | grep -v '/node_modules/')

.PHONY: build
build:
	go build -trimpath -o dist-local/gtdd ./cmd/gtdd

.PHONY: run
run:
	mkdir -p dist-local/notes
	GTD_ADDR=127.0.0.1:8080 GTD_DB=$(GTD_DB) GTD_NOTES_INBOX=$(GTD_NOTES_INBOX) go run ./cmd/gtdd

# Full milestone gate: Go suite, then the frontend type-check and suite.
# `npm run test` is `vitest run`, which transpiles without type-checking, so a
# type error confined to a *.test.ts file would otherwise pass the gate while
# breaking `make build-web` (`tsc -b`) — and web/gtd/dist is committed, so that is a
# broken deploy. `typecheck` runs the same `tsc -b` and closes the hole.
.PHONY: test
test: test-go
	npm --prefix web/gtd ci
	npm --prefix web/gtd run typecheck
	npm --prefix web/gtd run test

# Go-only tests: the fast inner loop while working on the backend.
.PHONY: test-go
test-go:
	go test $(GO_PKGS)

# Build the gtd PWA into web/gtd/dist (committed build output).
.PHONY: build-web
build-web:
	npm --prefix web/gtd ci
	npm --prefix web/gtd run build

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
