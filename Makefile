.DEFAULT_GOAL := build

# Local dev database (gitignored).
GTD_DB ?= dist-local/gtd.db

.PHONY: build
build:
	go build -trimpath -o dist-local/gtdd ./cmd/gtdd

.PHONY: run
run:
	mkdir -p dist-local
	GTD_ADDR=127.0.0.1:8080 GTD_DB=$(GTD_DB) go run ./cmd/gtdd

.PHONY: test
test:
	go test ./...

# Go-only tests: the fast inner loop while working on the backend.
.PHONY: test-go
test-go:
	go test ./...

.PHONY: vet
vet:
	go vet ./...
	gofmt -l -d .

.PHONY: tidy
tidy:
	go mod tidy

.PHONY: docker
docker:
	docker build -t gtdd:local .

.PHONY: clean
clean:
	rm -rf dist-local
