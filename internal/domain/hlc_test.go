package domain

import (
	"errors"
	"fmt"
	"math/rand"
	"os/exec"
	"regexp"
	"sort"
	"strings"
	"testing"
	"time"
)

// goldenHLC is the shared Go/TS vector table from the M2 design §6.
var goldenHLC = []struct {
	h HLC
	s string
}{
	{HLC{Physical: 0, Logical: 0, Node: "0000000000000000"}, "000000000000-0000-0000000000000000"},
	{HLC{Physical: 1, Logical: 1, Node: "00000000000000FF"}, "000000000001-0001-00000000000000FF"},
	{HLC{Physical: 1767225600000, Logical: 0, Node: "7F3A9C21D4E5B608"}, "019B76DAA800-0000-7F3A9C21D4E5B608"},
	{HLC{Physical: 1767225600000, Logical: 65535, Node: "7F3A9C21D4E5B608"}, "019B76DAA800-FFFF-7F3A9C21D4E5B608"},
	{HLC{Physical: 281474976710655, Logical: 65535, Node: "FFFFFFFFFFFFFFFF"}, "FFFFFFFFFFFF-FFFF-FFFFFFFFFFFFFFFF"},
}

func TestHLCStringRoundTrip(t *testing.T) {
	for _, v := range goldenHLC {
		if got := v.h.String(); got != v.s {
			t.Errorf("String(%+v) = %q, want %q", v.h, got, v.s)
		}
		if len(v.s) != HLCLen {
			t.Errorf("len(%q) = %d, want %d", v.s, len(v.s), HLCLen)
		}
		parsed, err := ParseHLC(v.s)
		if err != nil {
			t.Fatalf("ParseHLC(%q): %v", v.s, err)
		}
		if parsed != v.h {
			t.Errorf("ParseHLC(%q) = %+v, want %+v", v.s, parsed, v.h)
		}
	}
}

func TestHLCStringIsFixedWidth(t *testing.T) {
	re := regexp.MustCompile(`^[0-9A-F]{12}-[0-9A-F]{4}-[0-9A-F]{16}$`)
	rng := rand.New(rand.NewSource(1))
	for i := 0; i < 1000; i++ {
		h := HLC{
			Physical: rng.Int63n(281474976710656),
			Logical:  uint16(rng.Intn(65536)),
			Node:     fmt.Sprintf("%016X", rng.Uint64()),
		}
		s := h.String()
		if len(s) != 34 {
			t.Fatalf("len(%q) = %d, want 34", s, len(s))
		}
		if !re.MatchString(s) {
			t.Fatalf("%q does not match the fixed-width pattern", s)
		}
	}
}

func TestParseHLCRejectsMalformed(t *testing.T) {
	cases := []string{
		"",
		"abc",
		"000000000000-0000-000000000000000",   // 33
		"000000000000-0000-00000000000000000", // 35
		"019b76daa800-0000-7f3a9c21d4e5b608",  // lowercase
		"0000000000000-000-0000000000000000",  // separators at wrong offsets
		"00000000000G-0000-0000000000000000",  // non-hex
		"2026-08-30T10:00:00Z",                // RFC3339 leftover from M1
	}
	for _, s := range cases {
		_, err := ParseHLC(s)
		if !errors.Is(err, ErrMalformedHLC) {
			t.Errorf("ParseHLC(%q): err = %v, want ErrMalformedHLC", s, err)
		}
		if !errors.Is(err, ErrValidation) {
			t.Errorf("ParseHLC(%q): err = %v, want it to wrap ErrValidation", s, err)
		}
	}
}

func TestHLCLexicalOrderMatchesCausalOrder(t *testing.T) {
	base := time.Date(2026, 1, 1, 0, 0, 0, 0, time.UTC)
	rng := rand.New(rand.NewSource(2))
	clocks := make([]*Clock, 3)
	for i := range clocks {
		i := i
		off := time.Duration(rng.Intn(2000)-1000) * time.Millisecond
		clocks[i] = NewClock(fmt.Sprintf("%016X", uint64(i+1)),
			WithWall(func() time.Time { return base.Add(off + time.Duration(rng.Intn(5))*time.Millisecond) }))
	}

	var all []HLC
	perClock := make([][]HLC, len(clocks))
	for n := 0; n < 500; n++ {
		ci := rng.Intn(len(clocks))
		var h HLC
		if n > 0 && rng.Intn(2) == 0 {
			// receive event: fold in some other clock's latest
			other := all[rng.Intn(len(all))]
			var err error
			h, err = clocks[ci].Update(other)
			if err != nil {
				continue
			}
		} else {
			h = clocks[ci].Now()
		}
		if p := perClock[ci]; len(p) > 0 {
			prev := p[len(p)-1]
			if !(prev.String() < h.String()) {
				t.Fatalf("clock %d not strictly increasing: %q then %q", ci, prev.String(), h.String())
			}
		}
		perClock[ci] = append(perClock[ci], h)
		all = append(all, h)
	}

	byCompare := make([]HLC, len(all))
	copy(byCompare, all)
	sort.Slice(byCompare, func(i, j int) bool { return byCompare[i].Compare(byCompare[j]) < 0 })
	byString := make([]HLC, len(all))
	copy(byString, all)
	sort.Slice(byString, func(i, j int) bool { return byString[i].String() < byString[j].String() })
	for i := range byCompare {
		if byCompare[i].String() != byString[i].String() {
			t.Fatalf("sort by Compare and sort by String disagree at %d", i)
		}
	}
}

func TestHLCCompareEqualsStringCompare(t *testing.T) {
	pairs := [][2]HLC{
		{{Physical: 10, Logical: 0, Node: "0000000000000001"}, {Physical: 20, Logical: 0, Node: "0000000000000001"}},
		{{Physical: 10, Logical: 1, Node: "0000000000000001"}, {Physical: 10, Logical: 2, Node: "0000000000000001"}},
		{{Physical: 10, Logical: 5, Node: "0000000000000001"}, {Physical: 10, Logical: 5, Node: "0000000000000002"}},
		{{Physical: 10, Logical: 5, Node: "00000000000000AA"}, {Physical: 11, Logical: 1, Node: "0000000000000001"}},
		{{Physical: 7, Logical: 7, Node: "00000000000000FF"}, {Physical: 7, Logical: 7, Node: "00000000000000FF"}},
	}
	sign := func(n int) int {
		switch {
		case n < 0:
			return -1
		case n > 0:
			return 1
		}
		return 0
	}
	for _, p := range pairs {
		a, b := p[0], p[1]
		if sign(a.Compare(b)) != sign(strings.Compare(a.String(), b.String())) {
			t.Errorf("Compare(%q,%q)=%d but strings.Compare=%d", a, b, a.Compare(b), strings.Compare(a.String(), b.String()))
		}
		if sign(b.Compare(a)) != sign(strings.Compare(b.String(), a.String())) {
			t.Errorf("reverse: Compare(%q,%q)=%d but strings.Compare=%d", b, a, b.Compare(a), strings.Compare(b.String(), a.String()))
		}
	}
}

func TestClockNowMonotonicAtSamePhysicalMs(t *testing.T) {
	T := int64(1767225600000)
	wall := time.UnixMilli(T)
	c := NewClock("000000000000000A", WithWall(func() time.Time { return wall }))
	prev := ""
	for i := 0; i < 1000; i++ {
		h := c.Now()
		if h.Physical != T {
			t.Fatalf("call %d: Physical = %d, want %d", i, h.Physical, T)
		}
		if int(h.Logical) != i {
			t.Fatalf("call %d: Logical = %d, want %d", i, h.Logical, i)
		}
		if prev != "" && !(prev < h.String()) {
			t.Fatalf("not strictly increasing: %q then %q", prev, h.String())
		}
		prev = h.String()
	}
}

func TestClockNowAdvancesWithWall(t *testing.T) {
	T := int64(1767225600000)
	var ms int64 = T
	c := NewClock("000000000000000A", WithWall(func() time.Time { return time.UnixMilli(ms) }))
	if h := c.Now(); h.Physical != T || h.Logical != 0 {
		t.Fatalf("first = {%d,%d}, want {%d,0}", h.Physical, h.Logical, T)
	}
	ms = T + 1
	if h := c.Now(); h.Physical != T+1 || h.Logical != 0 {
		t.Fatalf("second = {%d,%d}, want {%d,0}", h.Physical, h.Logical, T+1)
	}
}

func TestClockNowWallGoesBackwards(t *testing.T) {
	T := int64(1767225600000)
	var ms int64 = T + 100
	c := NewClock("000000000000000A", WithWall(func() time.Time { return time.UnixMilli(ms) }))
	first := c.Now()
	if first.Physical != T+100 || first.Logical != 0 {
		t.Fatalf("first = {%d,%d}, want {%d,0}", first.Physical, first.Logical, T+100)
	}
	ms = T
	second := c.Now()
	if second.Physical != T+100 || second.Logical != 1 {
		t.Fatalf("second = {%d,%d}, want {%d,1}", second.Physical, second.Logical, T+100)
	}
	if !(first.String() < second.String()) {
		t.Fatalf("second %q not greater than first %q", second.String(), first.String())
	}
}

func TestClockLogicalOverflow(t *testing.T) {
	T := int64(1767225600000)
	wall := time.UnixMilli(T)
	c := NewClock("000000000000000A",
		WithWall(func() time.Time { return wall }),
		WithSeed(HLC{Physical: T, Logical: 0xFFFF}))
	seed := HLC{Physical: T, Logical: 0xFFFF, Node: "000000000000000A"}
	h := c.Now()
	if h.Physical != T+1 || h.Logical != 0 {
		t.Fatalf("overflow = {%d,%d}, want {%d,0}", h.Physical, h.Logical, T+1)
	}
	if len(h.String()) != 34 {
		t.Fatalf("len = %d, want 34", len(h.String()))
	}
	if !(seed.String() < h.String()) {
		t.Fatalf("%q not greater than seed %q", h.String(), seed.String())
	}
}

func TestClockUpdateTakesMaxPhysical(t *testing.T) {
	wall := time.UnixMilli(100)
	c := NewClock("000000000000000A",
		WithWall(func() time.Time { return wall }),
		WithSeed(HLC{Physical: 100, Logical: 5}))
	got, err := c.Update(HLC{Physical: 200, Logical: 0, Node: "000000000000000B"})
	if err != nil {
		t.Fatal(err)
	}
	if got.Physical != 200 || got.Logical != 1 {
		t.Fatalf("Update = {%d,%d}, want {200,1}", got.Physical, got.Logical)
	}
	if last := c.Last(); last.Physical != 200 || last.Logical != 1 {
		t.Fatalf("Last = {%d,%d}, want {200,1}", last.Physical, last.Logical)
	}
	if n := c.Now(); n.Physical != 200 || n.Logical != 2 {
		t.Fatalf("Now = {%d,%d}, want {200,2}", n.Physical, n.Logical)
	}
}

func TestClockUpdateSamePhysicalBumpsMaxLogical(t *testing.T) {
	wall := time.UnixMilli(100)
	a := NewClock("000000000000000A", WithWall(func() time.Time { return wall }), WithSeed(HLC{Physical: 100, Logical: 7}))
	if got, _ := a.Update(HLC{Physical: 100, Logical: 3}); got.Physical != 100 || got.Logical != 8 {
		t.Fatalf("(a) = {%d,%d}, want {100,8}", got.Physical, got.Logical)
	}
	b := NewClock("000000000000000A", WithWall(func() time.Time { return wall }), WithSeed(HLC{Physical: 100, Logical: 3}))
	if got, _ := b.Update(HLC{Physical: 100, Logical: 7}); got.Physical != 100 || got.Logical != 8 {
		t.Fatalf("(b) = {%d,%d}, want {100,8}", got.Physical, got.Logical)
	}
}

func TestClockUpdateWallAheadOfBoth(t *testing.T) {
	wall := time.UnixMilli(300)
	c := NewClock("000000000000000A", WithWall(func() time.Time { return wall }), WithSeed(HLC{Physical: 100, Logical: 5}))
	got, err := c.Update(HLC{Physical: 100, Logical: 9})
	if err != nil {
		t.Fatal(err)
	}
	if got.Physical != 300 || got.Logical != 0 {
		t.Fatalf("= {%d,%d}, want {300,0}", got.Physical, got.Logical)
	}
}

func TestClockUpdateRejectsFarFutureRemote(t *testing.T) {
	T := int64(1767225600000)
	wall := time.UnixMilli(T)
	c := NewClock("000000000000000A",
		WithWall(func() time.Time { return wall }),
		WithMaxDrift(10*time.Minute))
	before := c.Last()
	remote := HLC{Physical: T + int64(time.Hour/time.Millisecond), Logical: 0, Node: "000000000000000B"}
	_, err := c.Update(remote)
	if !errors.Is(err, ErrClockDrift) {
		t.Fatalf("err = %v, want ErrClockDrift", err)
	}
	if c.Last() != before {
		t.Fatalf("Last changed after a rejected Update: %+v -> %+v", before, c.Last())
	}
	if n := c.Now(); !(n.String() < remote.String()) {
		t.Fatalf("clock was poisoned: Now %q >= rejected remote %q", n.String(), remote.String())
	}
}

func TestClockUpdateAcceptsModestSkew(t *testing.T) {
	T := int64(1767225600000)
	wall := time.UnixMilli(T)
	c := NewClock("000000000000000A", WithWall(func() time.Time { return wall }), WithMaxDrift(10*time.Minute))
	remotePhys := T + int64(5*time.Minute/time.Millisecond)
	got, err := c.Update(HLC{Physical: remotePhys, Logical: 0, Node: "000000000000000B"})
	if err != nil {
		t.Fatalf("modest skew rejected: %v", err)
	}
	if got.Physical != remotePhys || got.Logical != 1 {
		t.Fatalf("= {%d,%d}, want {%d,1}", got.Physical, got.Logical, remotePhys)
	}
}

func TestClockUpdateIgnoresRemoteInPast(t *testing.T) {
	T := int64(1767225600000)
	wall := time.UnixMilli(T)
	c := NewClock("000000000000000A", WithWall(func() time.Time { return wall }), WithSeed(HLC{Physical: T, Logical: 0}))
	got, err := c.Update(HLC{Physical: T - 60000, Logical: 9})
	if err != nil {
		t.Fatal(err)
	}
	if got.Physical != T || got.Logical != 1 {
		t.Fatalf("= {%d,%d}, want {%d,1}", got.Physical, got.Logical, T)
	}
}

func TestTwoNodesSamePhysicalOrderByNodeID(t *testing.T) {
	T := int64(1767225600000)
	wall := func() time.Time { return time.UnixMilli(T) }
	a := NewClock("000000000000000A", WithWall(wall))
	b := NewClock("000000000000000B", WithWall(wall))

	ha, hb := a.Now(), b.Now()
	if ha.Physical != hb.Physical || ha.Logical != hb.Logical {
		t.Fatalf("physical/logical differ: %+v vs %+v", ha, hb)
	}
	if !(ha.String() < hb.String()) {
		t.Fatalf("A %q not < B %q", ha.String(), hb.String())
	}
	if ha.Compare(hb) != -1 {
		t.Fatalf("A.Compare(B) = %d, want -1", ha.Compare(hb))
	}

	a2 := NewClock("000000000000000A", WithWall(wall), WithSeed(HLC{Physical: T, Logical: 0}))
	b2 := NewClock("000000000000000B", WithWall(wall), WithSeed(HLC{Physical: T, Logical: 0}))
	ua, _ := a2.Update(HLC{Physical: T, Logical: 0})
	ub, _ := b2.Update(HLC{Physical: T, Logical: 0})
	if ua.Physical != ub.Physical || ua.Logical != ub.Logical {
		t.Fatalf("update physical/logical differ: %+v vs %+v", ua, ub)
	}
	if !(ua.String() < ub.String()) || ua.Compare(ub) != -1 {
		t.Fatalf("update: A %q not < B %q", ua.String(), ub.String())
	}
}

func TestNewNodeIDShape(t *testing.T) {
	re := regexp.MustCompile(`^[0-9A-F]{16}$`)
	seen := make(map[string]struct{}, 1000)
	for i := 0; i < 1000; i++ {
		id := NewNodeID()
		if !re.MatchString(id) {
			t.Fatalf("NewNodeID = %q, want 16 uppercase hex", id)
		}
		if _, dup := seen[id]; dup {
			t.Fatalf("NewNodeID produced a duplicate: %q", id)
		}
		seen[id] = struct{}{}
	}
}

func TestHLCTime(t *testing.T) {
	h := HLC{Physical: 1767225600000}
	want := time.Date(2026, 1, 1, 0, 0, 0, 0, time.UTC)
	if !h.Time().Equal(want) {
		t.Fatalf("Time() = %v, want %v", h.Time(), want)
	}
	if h.Time().UnixMilli() != h.Physical {
		t.Fatalf("UnixMilli round-trip = %d, want %d", h.Time().UnixMilli(), h.Physical)
	}
}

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
	for _, banned := range []string{"database/sql", "net/http", "gitea.internal.joshquinto.com/josh/gtd/internal/store"} {
		if deps[banned] {
			t.Errorf("internal/domain transitively imports %q", banned)
		}
	}
	for _, want := range []string{"crypto/rand", "time"} {
		if !deps[want] {
			t.Errorf("internal/domain no longer imports %q (unexpected)", want)
		}
	}
}
