// Package hlc is the hybrid logical clock shared by every app in this repo:
// the fixed-width HLC encoding that stamps every synced row's updated_at, its
// parser, and the process Clock. It imports no app package.
package hlc

import (
	"crypto/rand"
	"encoding/hex"
	"errors"
	"fmt"
	"strconv"
	"strings"
	"sync"
	"time"
)

var (
	// ErrMalformedHLC reports an HLC string that does not parse. No caller
	// surfaces it to a client: the sync paths turn it into a per-row
	// "invalid" rejection.
	ErrMalformedHLC = errors.New("malformed HLC")
	// ErrClockDrift reports a remote HLC too far ahead of the local wall clock.
	// It is a protocol condition, not user input.
	ErrClockDrift = errors.New("clock drift exceeds limit")
)

// HLCLen is the fixed width of an HLC string: 12 + 1 + 4 + 1 + 16.
const HLCLen = 34

// HLC is a hybrid logical clock timestamp. Its string form is
// "<12 hex physical ms>-<4 hex logical>-<16 hex node id>", uppercase, always
// HLCLen bytes. Because the fields are fixed-width and uppercase hex sorts
// correctly under byte comparison, comparing two HLC strings byte-wise is
// exactly field-wise comparison of (Physical, Logical, Node).
type HLC struct {
	Physical int64  // Unix milliseconds, 48 bits
	Logical  uint16 // tie-breaker inside one millisecond
	Node     string // exactly 16 uppercase hex chars
}

// String renders the fixed-width, lexically sortable encoding.
func (h HLC) String() string {
	node := strings.ToUpper(h.Node)
	switch {
	case len(node) < 16:
		node = strings.Repeat("0", 16-len(node)) + node
	case len(node) > 16:
		node = node[len(node)-16:]
	}
	return fmt.Sprintf("%012X-%04X-%s", h.Physical&0xFFFFFFFFFFFF, h.Logical, node)
}

// Time returns the UTC wall clock of the physical component.
func (h HLC) Time() time.Time {
	return time.UnixMilli(h.Physical).UTC()
}

// Compare returns -1, 0 or 1. It is identical to strings.Compare of the two
// String forms.
func (h HLC) Compare(o HLC) int {
	switch {
	case h.Physical < o.Physical:
		return -1
	case h.Physical > o.Physical:
		return 1
	case h.Logical < o.Logical:
		return -1
	case h.Logical > o.Logical:
		return 1
	}
	return strings.Compare(strings.ToUpper(h.Node), strings.ToUpper(o.Node))
}

// IsZero reports whether the physical and logical components are both zero.
func (h HLC) IsZero() bool {
	return h.Physical == 0 && h.Logical == 0
}

// ParseHLC parses the fixed-width encoding. Any deviation — wrong length,
// lowercase hex, misplaced separators, non-hex characters — is ErrMalformedHLC
// (which wraps ErrValidation).
func ParseHLC(s string) (HLC, error) {
	if len(s) != HLCLen {
		return HLC{}, fmt.Errorf("%w: length %d, want %d", ErrMalformedHLC, len(s), HLCLen)
	}
	if s[12] != '-' || s[17] != '-' {
		return HLC{}, fmt.Errorf("%w: separators misplaced", ErrMalformedHLC)
	}
	phys, logical, node := s[0:12], s[13:17], s[18:34]
	for _, part := range [3]string{phys, logical, node} {
		if !isUpperHex(part) {
			return HLC{}, fmt.Errorf("%w: %q is not uppercase hex", ErrMalformedHLC, part)
		}
	}
	p, err := strconv.ParseInt(phys, 16, 64)
	if err != nil {
		return HLC{}, fmt.Errorf("%w: physical: %v", ErrMalformedHLC, err)
	}
	l, err := strconv.ParseUint(logical, 16, 16)
	if err != nil {
		return HLC{}, fmt.Errorf("%w: logical: %v", ErrMalformedHLC, err)
	}
	return HLC{Physical: p, Logical: uint16(l), Node: node}, nil
}

func isUpperHex(s string) bool {
	for i := 0; i < len(s); i++ {
		c := s[i]
		if (c < '0' || c > '9') && (c < 'A' || c > 'F') {
			return false
		}
	}
	return len(s) > 0
}

// NewNodeID returns 16 uppercase hex characters from crypto/rand.
func NewNodeID() string {
	var b [8]byte
	if _, err := rand.Read(b[:]); err != nil {
		panic("domain: crypto/rand failed: " + err.Error())
	}
	return strings.ToUpper(hex.EncodeToString(b[:]))
}

// Clock is a process-owned hybrid logical clock. It is safe for concurrent use.
type Clock struct {
	mu       sync.Mutex
	node     string
	wall     func() time.Time
	last     HLC
	maxDrift time.Duration
}

// ClockOption configures a Clock at construction.
type ClockOption func(*Clock)

// WithWall overrides the physical time source (tests inject a fake wall).
func WithWall(f func() time.Time) ClockOption { return func(c *Clock) { c.wall = f } }

// WithSeed sets the clock's initial last-issued value. Seeding is a direct
// assignment and is not subject to the drift guard — it is how the server clock
// stays monotone across a restart whose wall clock stepped backwards.
func WithSeed(h HLC) ClockOption { return func(c *Clock) { c.last = h } }

// WithMaxDrift overrides the 10-minute default remote-ahead tolerance.
func WithMaxDrift(d time.Duration) ClockOption { return func(c *Clock) { c.maxDrift = d } }

// NewClock returns a Clock stamping events with the given 16-hex node id.
func NewClock(node string, opts ...ClockOption) *Clock {
	c := &Clock{
		node:     strings.ToUpper(node),
		wall:     func() time.Time { return time.Now() },
		maxDrift: 10 * time.Minute,
	}
	for _, o := range opts {
		o(c)
	}
	c.last.Node = c.node
	return c
}

// Now returns a fresh HLC for a local (send) event.
func (c *Clock) Now() HLC {
	c.mu.Lock()
	defer c.mu.Unlock()
	pt := c.wall().UnixMilli()
	var next HLC
	if pt > c.last.Physical {
		next = HLC{Physical: pt, Logical: 0}
	} else {
		next = HLC{Physical: c.last.Physical, Logical: c.last.Logical + 1}
	}
	if c.last.Logical == 0xFFFF {
		next = HLC{Physical: c.last.Physical + 1, Logical: 0}
	}
	next.Node = c.node
	c.last = next
	return next
}

// Update folds a remote HLC into the clock for a receive event and returns the
// new local time. A remote whose physical component is more than maxDrift ahead
// of our wall clock is rejected with ErrClockDrift and last is left untouched.
func (c *Clock) Update(remote HLC) (HLC, error) {
	c.mu.Lock()
	defer c.mu.Unlock()
	pt := c.wall().UnixMilli()
	if remote.Physical-pt > c.maxDrift.Milliseconds() {
		return HLC{}, ErrClockDrift
	}
	m := pt
	if c.last.Physical > m {
		m = c.last.Physical
	}
	if remote.Physical > m {
		m = remote.Physical
	}
	var lg uint16
	switch {
	case m == c.last.Physical && m == remote.Physical:
		lg = maxU16(c.last.Logical, remote.Logical) + 1
	case m == c.last.Physical:
		lg = c.last.Logical + 1
	case m == remote.Physical:
		lg = remote.Logical + 1
	default:
		lg = 0
	}
	c.last = HLC{Physical: m, Logical: lg, Node: c.node}
	return c.last, nil
}

// CheckAhead reports ErrClockDrift when h's physical component is more than
// maxDrift ahead of the wall clock — Update's drift guard, without folding h
// into the clock. For HLC values carried as data (the M38 pin marker) rather
// than as a receive event.
func (c *Clock) CheckAhead(h HLC) error {
	c.mu.Lock()
	defer c.mu.Unlock()
	if h.Physical-c.wall().UnixMilli() > c.maxDrift.Milliseconds() {
		return ErrClockDrift
	}
	return nil
}

// Last returns the most recently issued HLC without advancing the clock.
func (c *Clock) Last() HLC {
	c.mu.Lock()
	defer c.mu.Unlock()
	return c.last
}

func maxU16(a, b uint16) uint16 {
	if a > b {
		return a
	}
	return b
}
