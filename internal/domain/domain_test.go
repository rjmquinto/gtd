package domain

import (
	"errors"
	"testing"
	"time"

	"github.com/google/uuid"
)

var allStatuses = []Status{
	StatusInbox, StatusNextAction, StatusWaitingFor, StatusSomeday,
	StatusReference, StatusDone, StatusTrash,
}

// TestStatusTransitions checks the full 7x7 transition matrix against the
// state-machine rules in the design.
func TestStatusTransitions(t *testing.T) {
	// want[from][to] — index into allStatuses order.
	// inbox next_action waiting_for someday reference done trash
	want := map[Status][]bool{
		StatusInbox:      {true, true, true, true, true, true, true},
		StatusNextAction: {true, true, true, true, true, true, true},
		StatusWaitingFor: {true, true, true, true, true, true, true},
		StatusSomeday:    {true, true, true, true, true, true, true},
		StatusReference:  {true, true, true, true, true, true, true},
		StatusDone:       {false, true, false, false, false, true, true},
		StatusTrash:      {true, false, false, false, false, false, true},
	}
	for _, from := range allStatuses {
		for i, to := range allStatuses {
			got := from.CanTransitionTo(to)
			exp := want[from][i]
			if got != exp {
				t.Errorf("%s -> %s: got %v, want %v", from, to, got, exp)
			}
		}
	}
}

func TestStatusTransitionRules(t *testing.T) {
	t.Run("same to same allowed", func(t *testing.T) {
		for _, s := range allStatuses {
			if !s.CanTransitionTo(s) {
				t.Errorf("%s -> %s should be allowed", s, s)
			}
		}
	})
	t.Run("any state to trash allowed", func(t *testing.T) {
		for _, s := range allStatuses {
			if !s.CanTransitionTo(StatusTrash) {
				t.Errorf("%s -> trash should be allowed", s)
			}
		}
	})
	t.Run("trash to inbox allowed, trash to others rejected", func(t *testing.T) {
		if !StatusTrash.CanTransitionTo(StatusInbox) {
			t.Error("trash -> inbox should be allowed")
		}
		for _, s := range []Status{StatusNextAction, StatusWaitingFor, StatusSomeday, StatusReference, StatusDone} {
			if StatusTrash.CanTransitionTo(s) {
				t.Errorf("trash -> %s should be rejected", s)
			}
		}
	})
	t.Run("active to done allowed", func(t *testing.T) {
		for _, s := range []Status{StatusInbox, StatusNextAction, StatusWaitingFor, StatusSomeday, StatusReference} {
			if !s.CanTransitionTo(StatusDone) {
				t.Errorf("%s -> done should be allowed", s)
			}
		}
	})
	t.Run("done reopen and trash only", func(t *testing.T) {
		if !StatusDone.CanTransitionTo(StatusNextAction) {
			t.Error("done -> next_action (reopen) should be allowed")
		}
		if !StatusDone.CanTransitionTo(StatusTrash) {
			t.Error("done -> trash should be allowed")
		}
		for _, s := range []Status{StatusInbox, StatusWaitingFor, StatusSomeday, StatusReference} {
			if StatusDone.CanTransitionTo(s) {
				t.Errorf("done -> %s should be rejected", s)
			}
		}
	})
	t.Run("invalid status never transitions", func(t *testing.T) {
		bad := Status("bogus")
		if bad.CanTransitionTo(StatusInbox) || StatusInbox.CanTransitionTo(bad) {
			t.Error("transitions involving an invalid status must be rejected")
		}
	})
}

func TestStatusValid(t *testing.T) {
	for _, s := range allStatuses {
		if !s.Valid() {
			t.Errorf("%s should be valid", s)
		}
	}
	if Status("").Valid() || Status("project").Valid() {
		t.Error("unknown statuses must be invalid")
	}
}

func TestProjectStatusValid(t *testing.T) {
	for _, s := range []ProjectStatus{ProjectActive, ProjectSomeday, ProjectDone, ProjectDropped} {
		if !s.Valid() {
			t.Errorf("%s should be valid", s)
		}
	}
	if ProjectStatus("inbox").Valid() || ProjectStatus("").Valid() {
		t.Error("unknown project statuses must be invalid")
	}
}

func TestNewID(t *testing.T) {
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

func TestClockNow(t *testing.T) {
	var prev time.Time
	for i := 0; i < 1000; i++ {
		now := Now()
		parsed, err := time.Parse(time.RFC3339Nano, now)
		if err != nil {
			t.Fatalf("Now() = %q does not parse as RFC3339Nano: %v", now, err)
		}
		// RFC3339Nano trims trailing-zero fractional digits, so the strings
		// are not lexically ordered — compare the parsed instants.
		if !prev.IsZero() && parsed.Before(prev) {
			t.Fatalf("Now() went backwards: %q is before %q", now, prev.Format(time.RFC3339Nano))
		}
		prev = parsed
	}
}

func TestValidateItem(t *testing.T) {
	if err := ValidateItem("Buy milk", ""); err != nil {
		t.Errorf("valid item rejected: %v", err)
	}
	if err := ValidateItem("  spaced  ", "note"); err != nil {
		t.Errorf("item with trimmable title rejected: %v", err)
	}
	for name, title := range map[string]string{
		"empty":           "",
		"whitespace only": "   \t\n ",
	} {
		if err := ValidateItem(title, ""); !errors.Is(err, ErrValidation) {
			t.Errorf("%s title: got %v, want ErrValidation", name, err)
		}
	}
	long := make([]byte, 501)
	for i := range long {
		long[i] = 'a'
	}
	if err := ValidateItem(string(long), ""); !errors.Is(err, ErrValidation) {
		t.Errorf("over-length title: got %v, want ErrValidation", err)
	}
}

func TestValidateProject(t *testing.T) {
	if err := ValidateProject("Launch site", "Site is live"); err != nil {
		t.Errorf("valid project rejected: %v", err)
	}
	if err := ValidateProject("Launch site", ""); err != nil {
		t.Errorf("valid project with empty outcome rejected: %v", err)
	}
	if err := ValidateProject("   ", ""); !errors.Is(err, ErrValidation) {
		t.Errorf("whitespace-only title: got %v, want ErrValidation", err)
	}
	if err := ValidateProject("", ""); !errors.Is(err, ErrValidation) {
		t.Errorf("empty title: got %v, want ErrValidation", err)
	}
	long := make([]byte, 501)
	for i := range long {
		long[i] = 'x'
	}
	if err := ValidateProject(string(long), ""); !errors.Is(err, ErrValidation) {
		t.Errorf("over-length title: got %v, want ErrValidation", err)
	}
}

func TestValidateContext(t *testing.T) {
	if err := ValidateContext("@home"); err != nil {
		t.Errorf("valid context rejected: %v", err)
	}
	if err := ValidateContext(""); !errors.Is(err, ErrValidation) {
		t.Errorf("empty name: got %v, want ErrValidation", err)
	}
	if err := ValidateContext("   "); !errors.Is(err, ErrValidation) {
		t.Errorf("whitespace-only name: got %v, want ErrValidation", err)
	}
	long := make([]byte, 101)
	for i := range long {
		long[i] = 'c'
	}
	if err := ValidateContext(string(long)); !errors.Is(err, ErrValidation) {
		t.Errorf("over-length name: got %v, want ErrValidation", err)
	}
}
