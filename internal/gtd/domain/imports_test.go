package domain

import (
	"os/exec"
	"strings"
	"testing"
)

func TestDomainImportsStayClean(t *testing.T) {
	out, err := exec.Command("go", "list", "-deps", ".").Output()
	if err != nil {
		t.Fatalf("go list -deps: %v", err)
	}
	deps := map[string]bool{}
	for _, line := range strings.Split(strings.TrimSpace(string(out)), "\n") {
		deps[strings.TrimSpace(line)] = true
	}
	// database/sql/driver is pulled in by github.com/google/uuid and is a tiny
	// interface-only package; the banned dependency is the database/sql access
	// layer itself.
	for _, banned := range []string{"database/sql", "net/http", "gitea.internal.joshquinto.com/josh/gtd/internal/gtd/store"} {
		if deps[banned] {
			t.Errorf("internal/gtd/domain transitively imports %q", banned)
		}
	}
	for _, want := range []string{"crypto/rand", "time"} {
		if !deps[want] {
			t.Errorf("internal/gtd/domain no longer imports %q (unexpected)", want)
		}
	}
}
