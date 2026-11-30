// Package webstatic serves an app's embedded, Vite-built PWA with the cache
// rules every app in this repo needs: fingerprinted /assets/ immutable for a
// year, everything else no-cache with a per-build ETag, a SPA fallback for
// extension-less paths, and no directory listing or traversal. Moved from
// gtd's api package in M29, unchanged, so Strata serves its PWA the same way.
package webstatic

import (
	"bytes"
	"crypto/sha256"
	"encoding/base64"
	"io/fs"
	"mime"
	"net/http"
	"path"
	"strings"
	"time"
)

func init() {
	// Not in Go's built-in table; without this Lighthouse flags the manifest.
	_ = mime.AddExtensionType(".webmanifest", "application/manifest+json")
}

// staticHandler serves the embedded PWA with two cache rules and a SPA fallback:
//
//   - /assets/*            immutable for a year (Vite fingerprints the names);
//   - everything else      no-cache (revalidate) with a per-build ETag;
//   - unknown non-/api path with no file extension -> index.html, 200 (SPA);
//   - unknown path WITH an extension              -> 404 plain text, unless it
//     is under one of the app's route prefixes (WithRoutes): a route segment
//     is user text ("/p/Node.js"), so any miss there is the SPA shell;
//   - directories                                 -> 404 (no listing);
//   - path traversal                              -> 404.
//
// /api/* must never reach here: each app registers an explicit /api/ 404 in
// front of it, so an unknown API path is JSON, never the SPA shell.
type staticHandler struct {
	fsys      fs.FS
	etags     map[string]string // clean path (no leading "/") -> quoted ETag
	index     []byte
	indexETag string
	routes    []string // clean prefixes ("p/") whose misses are always the shell
}

// Option configures New.
type Option func(*staticHandler)

// WithRoutes names SPA route prefixes such as "/p/" whose last segment is
// free text and may contain a dot. A missing path under one of them gets the
// shell even when it looks like a file name. Files that exist are served as
// usual.
func WithRoutes(prefixes ...string) Option {
	return func(h *staticHandler) {
		for _, p := range prefixes {
			p = strings.Trim(p, "/")
			if p != "" {
				h.routes = append(h.routes, p+"/")
			}
		}
	}
}

// New walks the FS once, hashing every file into an ETag table and
// caching index.html. It never fails; a nil FS yields a handler that 404s
// everything (keeps the nil-Auth test rig from panicking).
func New(fsys fs.FS, opts ...Option) http.Handler {
	h := &staticHandler{fsys: fsys, etags: map[string]string{}}
	for _, o := range opts {
		o(h)
	}
	if fsys == nil {
		return h
	}
	_ = fs.WalkDir(fsys, ".", func(p string, d fs.DirEntry, err error) error {
		if err != nil || d.IsDir() {
			return nil
		}
		body, readErr := fs.ReadFile(fsys, p)
		if readErr != nil {
			return nil
		}
		etag := etagFor(body)
		h.etags[p] = etag
		if p == "index.html" {
			h.index = body
			h.indexETag = etag
		}
		return nil
	})
	return h
}

func etagFor(body []byte) string {
	sum := sha256.Sum256(body)
	return `"` + base64.RawURLEncoding.EncodeToString(sum[:16]) + `"`
}

func cacheControlFor(p string) string {
	if strings.HasPrefix(p, "assets/") {
		return "public, max-age=31536000, immutable"
	}
	return "no-cache"
}

func contentTypeFor(p string) string {
	if ct := mime.TypeByExtension(path.Ext(p)); ct != "" {
		return ct
	}
	return "application/octet-stream"
}

func (h *staticHandler) ServeHTTP(w http.ResponseWriter, r *http.Request) {
	if h.fsys == nil {
		http.Error(w, "404 page not found", http.StatusNotFound)
		return
	}

	p := path.Clean(strings.TrimPrefix(r.URL.Path, "/"))
	if p == "" || p == "." {
		h.serveShell(w, r)
		return
	}
	if !fs.ValidPath(p) {
		http.Error(w, "404 page not found", http.StatusNotFound)
		return
	}

	info, err := fs.Stat(h.fsys, p)
	if err != nil || info.IsDir() {
		h.notFound(w, r, p)
		return
	}

	body, err := fs.ReadFile(h.fsys, p)
	if err != nil {
		h.notFound(w, r, p)
		return
	}

	w.Header().Set("Cache-Control", cacheControlFor(p))
	if etag := h.etags[p]; etag != "" {
		w.Header().Set("ETag", etag)
	}
	w.Header().Set("Content-Type", contentTypeFor(p))
	http.ServeContent(w, r, p, time.Time{}, bytes.NewReader(body))
}

// notFound: a missing file with an extension is a hard 404 (a missing .js must
// never get the HTML shell); anything else, and any miss under a route prefix,
// is the SPA fallback.
func (h *staticHandler) notFound(w http.ResponseWriter, r *http.Request, p string) {
	for _, pre := range h.routes {
		if strings.HasPrefix(p, pre) {
			h.serveShell(w, r)
			return
		}
	}
	if path.Ext(p) != "" {
		http.Error(w, "404 page not found", http.StatusNotFound)
		return
	}
	h.serveShell(w, r)
}

func (h *staticHandler) serveShell(w http.ResponseWriter, r *http.Request) {
	if h.index == nil {
		http.Error(w, "404 page not found", http.StatusNotFound)
		return
	}
	w.Header().Set("Cache-Control", "no-cache")
	w.Header().Set("ETag", h.indexETag)
	w.Header().Set("Content-Type", "text/html; charset=utf-8")
	http.ServeContent(w, r, "index.html", time.Time{}, bytes.NewReader(h.index))
}
