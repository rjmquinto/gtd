// Package stratweb embeds the built Strata PWA (web/strata/dist) so the stratad
// binary serves the frontend and API from one process. dist is committed build
// output (`make build-web`); see DOX.md.
package stratweb

import (
	"embed"
	"io/fs"
)

//go:embed all:dist
var dist embed.FS

// FS returns the built frontend rooted at dist/.
func FS() fs.FS {
	sub, err := fs.Sub(dist, "dist")
	if err != nil {
		panic(err) // unreachable: dist is embedded at compile time
	}
	return sub
}
