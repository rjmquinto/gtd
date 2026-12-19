# syntax=docker/dockerfile:1

FROM golang:1.26-alpine AS build
WORKDIR /src
RUN apk add --no-cache git
COPY go.mod go.sum ./
RUN go mod download
COPY . .
# modernc.org/sqlite is pure Go, so the binary is fully static with CGO off.
# .git is present in the build context so `go build` can stamp vcs.revision,
# which /healthz reports.
RUN CGO_ENABLED=0 go build -trimpath -ldflags="-s -w" -o /gtdd ./cmd/gtdd \
 && CGO_ENABLED=0 go build -trimpath -ldflags="-s -w" -o /stratad ./cmd/stratad

FROM alpine:3.24
# The HEALTHCHECK uses BusyBox wget; GNU wget would only add pcre2 to scan.
RUN apk upgrade --no-cache \
 && adduser -D -u 10001 gtd \
 && mkdir /data /handoff /auth && chown gtd:gtd /data /handoff /auth
USER gtd
# One image, two binaries: gtdd (the default entrypoint) and stratad (the
# strata service overrides the entrypoint). Both answer /healthz on 8080, so the
# HEALTHCHECK below serves both.
COPY --from=build /gtdd /stratad /usr/local/bin/
# /handoff is the GTD hand-off drop folder (M37), shared by gtdd (which
# writes each reference into inbox/) and stratad (which imports it and moves
# it into inbox/done/) through a named volume (compose.yml). A fresh volume
# takes this directory's gtd ownership on first mount. It is deliberately NOT
# a VOLUME: an anonymous volume would let one container run without the
# shared one and hand references off where the other cannot see them.
# Instead HANDOFF_MOUNT makes both binaries refuse to start unless /handoff
# is a mount point.
# /auth holds the shared credentials database (M28), on its own volume so a
# second app can mount it without seeing gtd.db.
VOLUME /data /auth
EXPOSE 8080
ENV GTD_ADDR=:8080 \
    GTD_DB=/data/gtd.db \
    GTD_NOTES_INBOX=/handoff/inbox \
    GTD_AUTH_DB=/auth/auth.db \
    STRATA_HANDOFF=/handoff/inbox \
    HANDOFF_MOUNT=/handoff
HEALTHCHECK --interval=30s --timeout=3s --start-period=5s \
  CMD wget -qO- http://127.0.0.1:8080/healthz || exit 1
ENTRYPOINT ["gtdd"]
