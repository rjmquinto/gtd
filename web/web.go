// Package web embeds the built PWA (web/dist) so the gtdd binary can serve the
// frontend and API from a single process. The dist tree is produced by the
// Vite build in this directory; see DOX.md. Until the frontend exists, dist
// holds a placeholder page.
package web

import (
	"embed"
	"io/fs"
)

//go:embed all:dist
var dist embed.FS

// FS returns the built frontend rooted at dist/, ready to hand to
// http.FileServerFS.
func FS() fs.FS {
	sub, err := fs.Sub(dist, "dist")
	if err != nil {
		// Unreachable: dist is embedded at compile time.
		panic(err)
	}
	return sub
}
