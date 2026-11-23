// Package gtdweb embeds the built gtd PWA (web/gtd/dist) so the gtdd binary can serve the
// frontend and API from a single process. The dist tree is committed build
// output produced by the Vite build in this directory (`make build-web`); see
// DOX.md.
package gtdweb

import (
	"embed"
	"io/fs"
)

//go:embed all:dist
var dist embed.FS

// FS returns the built frontend rooted at dist/, for the api package's
// static handler to serve.
func FS() fs.FS {
	sub, err := fs.Sub(dist, "dist")
	if err != nil {
		// Unreachable: dist is embedded at compile time.
		panic(err)
	}
	return sub
}
