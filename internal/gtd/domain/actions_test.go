package domain

import (
	"errors"
	"math"
	"os/exec"
	"sort"
	"strings"
	"testing"

	"gitea.internal.joshquinto.com/josh/gtd/internal/platform/hlc"
)

func hlcAt(ms int64) string {
	return hlc.HLC{Physical: ms, Logical: 0, Node: "00000000000000AA"}.String()
}

func nextAction(id string, key float64, createdMS int64) Item {
	return Item{Id: id, Status: StatusNextAction, SortKey: key, CreatedAt: hlcAt(createdMS)}
}

func TestValidateItemDetailDelegatedLength(t *testing.T) {
	if err := ValidateItemDetail(strings.Repeat("a", 200), 0); err != nil {
		t.Errorf("200 runes rejected: %v", err)
	}
	if err := ValidateItemDetail(strings.Repeat("a", 201), 0); !errors.Is(err, ErrValidation) {
		t.Errorf("201 ASCII runes: got %v, want ErrValidation", err)
	}
	if err := ValidateItemDetail(strings.Repeat("😀", 201), 0); !errors.Is(err, ErrValidation) {
		t.Errorf("201 astral runes: got %v, want ErrValidation", err)
	}
	if err := ValidateItemDetail("   ", 0); err != nil {
		t.Errorf("blank delegated_to rejected: %v", err)
	}
}

func TestValidateItemDetailRejectsNonFiniteSortKey(t *testing.T) {
	for _, bad := range []float64{math.NaN(), math.Inf(1), math.Inf(-1)} {
		if err := ValidateItemDetail("", bad); !errors.Is(err, ErrValidation) {
			t.Errorf("sort_key %v: got %v, want ErrValidation", bad, err)
		}
	}
	for _, ok := range []float64{0, -1e300} {
		if err := ValidateItemDetail("", ok); err != nil {
			t.Errorf("sort_key %v rejected: %v", ok, err)
		}
	}
}

// actionOrderFixture is the shared table the TS port (web/src/domain/actions.ts)
// asserts against too. Expected order under ActionLess: I2, I6, I3, I4, I1, I5.
var actionOrderFixture = []Item{
	nextAction("z-i1", 2.0, 100), // same key as i3/i4, latest of that group
	nextAction("z-i2", 1.0, 100),
	nextAction("z-i3", 2.0, 50),  // key 2.0, earliest created
	nextAction("a-i4", 2.0, 100), // key 2.0, same created as i1, lower id
	nextAction("z-i5", 3.0, 50),
	nextAction("z-i6", 1.0, 200), // same key as i2, created later
}

var actionOrderExpected = []string{"z-i2", "z-i6", "z-i3", "a-i4", "z-i1", "z-i5"}

func sortedIDs(items []Item) []string {
	cp := make([]Item, len(items))
	copy(cp, items)
	sort.Slice(cp, func(i, j int) bool { return ActionLess(cp[i], cp[j]) })
	out := make([]string, len(cp))
	for i, it := range cp {
		out[i] = it.Id
	}
	return out
}

func TestActionLessTotalOrder(t *testing.T) {
	// Strict weak ordering: never a < a, and a<b implies !(b<a).
	for _, a := range actionOrderFixture {
		if ActionLess(a, a) {
			t.Errorf("ActionLess(%s,%s) is true — not irreflexive", a.Id, a.Id)
		}
		for _, b := range actionOrderFixture {
			if ActionLess(a, b) && ActionLess(b, a) {
				t.Errorf("ActionLess not antisymmetric for %s / %s", a.Id, b.Id)
			}
		}
	}

	// Two different shuffles must sort to the identical sequence.
	shuffleA := []Item{actionOrderFixture[3], actionOrderFixture[0], actionOrderFixture[5],
		actionOrderFixture[2], actionOrderFixture[4], actionOrderFixture[1]}
	shuffleB := []Item{actionOrderFixture[5], actionOrderFixture[4], actionOrderFixture[3],
		actionOrderFixture[2], actionOrderFixture[1], actionOrderFixture[0]}
	gotA, gotB := sortedIDs(shuffleA), sortedIDs(shuffleB)
	for i := range actionOrderExpected {
		if gotA[i] != actionOrderExpected[i] {
			t.Fatalf("shuffle A sorted = %v, want %v", gotA, actionOrderExpected)
		}
	}
	for i := range gotA {
		if gotA[i] != gotB[i] {
			t.Fatalf("two shuffles disagree: %v vs %v", gotA, gotB)
		}
	}
}

func TestLeadingNextActionPicksLowestSortKey(t *testing.T) {
	items := []Item{
		nextAction("b", 2.0, 100),
		nextAction("a", 1.0, 100),
		nextAction("c", 3.0, 100),
	}
	if got := LeadingNextAction(items); got != "a" {
		t.Fatalf("LeadingNextAction = %q, want a", got)
	}
}

func TestLeadingNextActionTieBreaksByCreatedThenId(t *testing.T) {
	items := []Item{
		{Id: "0189-BBB", Status: StatusNextAction, SortKey: 1.0, CreatedAt: hlcAt(100)},
		{Id: "0189-AAA", Status: StatusNextAction, SortKey: 1.0, CreatedAt: hlcAt(100)},
	}
	if got := LeadingNextAction(items); got != "0189-AAA" {
		t.Fatalf("LeadingNextAction = %q, want 0189-AAA", got)
	}
}

func TestLeadingNextActionSkipsTombstonesAndOtherStatuses(t *testing.T) {
	ts := hlcAt(1)
	items := []Item{
		{Id: "dead", Status: StatusNextAction, SortKey: 0.0, CreatedAt: hlcAt(1), DeletedAt: &ts},
		{Id: "waiting", Status: StatusWaitingFor, SortKey: 0.5, CreatedAt: hlcAt(1)},
		{Id: "live", Status: StatusNextAction, SortKey: 9.0, CreatedAt: hlcAt(1)},
	}
	if got := LeadingNextAction(items); got != "live" {
		t.Fatalf("LeadingNextAction = %q, want live", got)
	}
}

func TestLeadingNextActionEmptyIsStalled(t *testing.T) {
	p := Project{Id: "p", Status: ProjectActive}
	items := []Item{
		nextActionWith("d", StatusDone),
		nextActionWith("w", StatusWaitingFor),
	}
	if got := LeadingNextAction(items); got != "" {
		t.Fatalf("LeadingNextAction = %q, want empty", got)
	}
	if !IsStalled(p, items) {
		t.Fatalf("IsStalled = false, want true")
	}
}

func nextActionWith(id string, s Status) Item {
	return Item{Id: id, Status: s, CreatedAt: hlcAt(1)}
}

func TestIsStalledOnlyAppliesToActiveProjects(t *testing.T) {
	items := []Item{nextActionWith("d", StatusDone)}
	for _, s := range []ProjectStatus{ProjectSomeday, ProjectDone, ProjectDropped} {
		if IsStalled(Project{Id: "p", Status: s}, items) {
			t.Errorf("IsStalled for %s project = true, want false", s)
		}
	}
}

func TestTransitionMatrixUnchanged(t *testing.T) {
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
			if got := from.CanTransitionTo(to); got != want[from][i] {
				t.Errorf("%s -> %s: got %v, want %v (M4 must not loosen the state machine)", from, to, got, want[from][i])
			}
		}
	}
}

func TestDoneToInboxStillRejected(t *testing.T) {
	if StatusDone.CanTransitionTo(StatusInbox) {
		t.Fatal("done -> inbox must remain rejected (undo takes two hops)")
	}
}

func TestDomainHasNoDBOrHTTPImports(t *testing.T) {
	out, err := exec.Command("go", "list", "-deps", ".").Output()
	if err != nil {
		t.Fatalf("go list -deps: %v", err)
	}
	deps := map[string]bool{}
	for _, line := range strings.Split(strings.TrimSpace(string(out)), "\n") {
		deps[strings.TrimSpace(line)] = true
	}
	for _, banned := range []string{"database/sql", "net/http", "gitea.internal.joshquinto.com/josh/gtd/internal/gtd/store"} {
		if deps[banned] {
			t.Errorf("internal/domain transitively imports %q", banned)
		}
	}
	if !deps["math"] {
		t.Errorf("internal/domain no longer imports \"math\" (expected after M4)")
	}
}
