package ids

import (
	"testing"

	"github.com/google/uuid"
)

func TestIDsAreUUIDv7(t *testing.T) {
	const n = 10_000
	seen := make(map[string]struct{}, n)
	prev := ""
	for i := 0; i < n; i++ {
		id := NewID()
		u, err := uuid.Parse(id)
		if err != nil {
			t.Fatalf("NewID produced unparseable UUID %q: %v", id, err)
		}
		if u.Version() != 7 {
			t.Fatalf("NewID version = %d, want 7", u.Version())
		}
		if _, dup := seen[id]; dup {
			t.Fatalf("NewID produced a duplicate: %q", id)
		}
		seen[id] = struct{}{}
		if prev != "" && id < prev {
			t.Fatalf("NewID not lexically non-decreasing: %q after %q", id, prev)
		}
		prev = id
	}
}
