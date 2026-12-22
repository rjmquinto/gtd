package store

import (
	"fmt"

	"gitea.internal.joshquinto.com/josh/gtd/internal/gtd/domain"
	"gitea.internal.joshquinto.com/josh/gtd/internal/platform/hlc"
)

// ValidatePin checks an item's M38 pin marker: pin_at nil with pinned false
// (never pinned), or pin_at an HLC string that hlc.ParseHLC accepts and whose
// String() form is the same bytes (so two markers always compare correctly as
// strings) with pinned either way. It lives here rather than in ../domain
// because that package may not import internal/platform/hlc. Both the sync
// path (validateChange) and the REST path (../api) call it; a failure wraps
// domain.ErrValidation, so it is a per-row invalid or a 422.
func ValidatePin(pinAt *string, pinned bool) error {
	if pinAt == nil {
		if pinned {
			return fmt.Errorf("%w: pinned requires pin_at", domain.ErrValidation)
		}
		return nil
	}
	h, err := hlc.ParseHLC(*pinAt)
	if err != nil || h.String() != *pinAt {
		return fmt.Errorf("%w: pin_at must be an HLC string", domain.ErrValidation)
	}
	return nil
}

// PinMarkerNewer reports whether pin marker a outranks b (M38). The marker
// is a register merged on its own, apart from the row's last-writer-wins:
// the greater pin_at wins, and nil is the lowest. Canonical HLC strings
// compare correctly as strings. An equal pin_at is not newer.
func PinMarkerNewer(a, b *string) bool {
	return a != nil && (b == nil || *a > *b)
}

// checkPinAhead rejects a pin_at more than the clock's max drift ahead of the
// server's wall clock (M38): such a marker would outrank every later pin or
// unpin until the clock caught up. A failure wraps domain.ErrValidation.
// pinAt must already have passed ValidatePin.
func checkPinAhead(clock *hlc.Clock, pinAt *string) error {
	if pinAt == nil {
		return nil
	}
	h, err := hlc.ParseHLC(*pinAt)
	if err != nil {
		return fmt.Errorf("%w: pin_at must be an HLC string", domain.ErrValidation)
	}
	if clock.CheckAhead(h) != nil {
		return fmt.Errorf("%w: pin_at is ahead of the server clock", domain.ErrValidation)
	}
	return nil
}

// eqPinAt reports whether two optional pin_at values are equal.
func eqPinAt(a, b *string) bool {
	if a == nil || b == nil {
		return a == b
	}
	return *a == *b
}
