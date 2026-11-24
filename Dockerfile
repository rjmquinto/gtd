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
 && mkdir /data /notes /auth && chown gtd:gtd /data /notes /auth
USER gtd
# One image, two binaries: gtdd (the default entrypoint) and stratad (the
# strata service overrides the entrypoint). Both answer /healthz on 8080, so the
# HEALTHCHECK below serves both.
COPY --from=build /gtdd /stratad /usr/local/bin/
# /notes is the notes app's space (SilverBullet's /data), shared through a
# named volume (compose.yml). A fresh volume takes this directory's gtd
# ownership on first mount, and VOLUME keeps an unmounted run's pages on an
# anonymous volume rather than in the container layer.
# /auth holds the shared credentials database (M28), on its own volume so a
# second app can mount it without seeing gtd.db.
VOLUME /data /notes /auth
EXPOSE 8080
ENV GTD_ADDR=:8080 \
    GTD_DB=/data/gtd.db \
    GTD_NOTES_INBOX=/notes/inbox \
    GTD_AUTH_DB=/auth/auth.db
HEALTHCHECK --interval=30s --timeout=3s --start-period=5s \
  CMD wget -qO- http://127.0.0.1:8080/healthz || exit 1
ENTRYPOINT ["gtdd"]
