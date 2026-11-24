// Package platform is the code shared by every app in this repo (gtd, and
// Strata from M29). It holds no Go code of its own: its subpackages are hlc,
// ids and auth. This file is the layout guard for all of them.
package platform

import (
	"go/parser"
	"go/token"
	"io/fs"
	"path/filepath"
	"strconv"
	"strings"
	"testing"
)

const module = "gitea.internal.joshquinto.com/josh/gtd"

// TestPlatformNeverImportsAnApp: shared code may be imported by any app, but
// may itself import no app package — otherwise one app's code leaks into the
// other through the shared layer, and the dependency arrow points backwards.
func TestPlatformNeverImportsAnApp(t *testing.T) {
	checked := 0
	err := filepath.WalkDir(".", func(path string, d fs.DirEntry, err error) error {
		if err != nil || d.IsDir() || !strings.HasSuffix(path, ".go") {
			return err
		}
		f, err := parser.ParseFile(token.NewFileSet(), path, nil, parser.ImportsOnly)
		if err != nil {
			return err
		}
		checked++
		for _, imp := range f.Imports {
			p, _ := strconv.Unquote(imp.Path.Value)
			if !strings.HasPrefix(p, module+"/") {
				continue
			}
			if !strings.HasPrefix(p, module+"/internal/platform/") {
				t.Errorf("%s imports %s: platform code may import only other platform packages", path, p)
			}
		}
		return nil
	})
	if err != nil {
		t.Fatal(err)
	}
	if checked == 0 {
		t.Fatal("no Go files found under internal/platform")
	}
}
