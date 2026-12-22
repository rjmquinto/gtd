package store

import (
	"fmt"

	"gitea.internal.joshquinto.com/josh/gtd/internal/gtd/domain"
	"gitea.internal.joshquinto.com/josh/gtd/internal/platform/hlc"
)

// ValidatePinnedAt checks an item's M38 pinned_at: nil (not pinned), or an HLC
// string that hlc.ParseHLC accepts and whose String() form is the same bytes,
// so two pins always compare correctly as strings. It lives here rather than in
// ../domain because that package may not import internal/platform/hlc. Both
// the sync path (validateChange) and the REST path (../api) call it; a failure
// wraps domain.ErrValidation, so it is a per-row invalid or a 422.
func ValidatePinnedAt(p *string) error {
	if p == nil {
		return nil
	}
	h, err := hlc.ParseHLC(*p)
	if err != nil || h.String() != *p {
		return fmt.Errorf("%w: pinned_at must be an HLC string", domain.ErrValidation)
	}
	return nil
}
