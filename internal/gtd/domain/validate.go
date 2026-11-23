package domain

import (
	"fmt"
	"math"
	"strings"
	"unicode/utf8"

	"github.com/google/uuid"
)

const (
	maxTitleLen     = 500
	maxTextLen      = 100_000
	maxContextLen   = 100
	maxDelegatedLen = 200
)

// ValidateItem checks a new or patched item's title and note. Title must be
// non-empty after trimming and at most 500 characters; note is only length-
// bounded (it may be empty).
func ValidateItem(title, note string) error {
	if err := checkRequiredText("title", title, maxTitleLen); err != nil {
		return err
	}
	return checkOptionalText("note", note)
}

// ValidateProject checks a new or patched project's title, outcome and note
// (M20's description, bounded like an item's note).
func ValidateProject(title, outcome, note string) error {
	if err := checkRequiredText("title", title, maxTitleLen); err != nil {
		return err
	}
	if err := checkOptionalText("outcome", outcome); err != nil {
		return err
	}
	return checkOptionalText("note", note)
}

// ValidateItemDetail checks the M4 detail fields written by the clarify/engage
// paths. delegatedTo is trimmed and must be at most 200 runes (empty allowed);
// sortKey must be finite — a NaN or ±Inf makes domain.ActionLess non-total and
// the derived single next action nondeterministic across devices. Every failure
// wraps ErrValidation.
func ValidateItemDetail(delegatedTo string, sortKey float64) error {
	if utf8.RuneCountInString(strings.TrimSpace(delegatedTo)) > maxDelegatedLen {
		return fmt.Errorf("%w: delegated_to must be at most %d characters", ErrValidation, maxDelegatedLen)
	}
	if math.IsNaN(sortKey) || math.IsInf(sortKey, 0) {
		return fmt.Errorf("%w: sort_key must be finite", ErrValidation)
	}
	return nil
}

// ValidateItemDates checks the M5/M10/M17 scheduling fields. Every failure
// wraps ErrValidation. A nil pointer is "absent" and always passes. An
// occurrence_date with no rrule is legal — a one-off dated item — and a rrule
// with no occurrence_date is not: the implication (rrule ⇒ series_id and
// occurrence_date) is one-directional. occurrenceMinutes (M17) is checked only
// against its own bound: a length with no occurrence_date is legal and inert
// (U8) — rejecting it would make that row's tombstone rejected too.
func ValidateItemDates(deferDate, rrule, seriesID, occurrenceDate *string, occurrenceMinutes *int) error {
	if deferDate != nil {
		if _, err := ParseDate(*deferDate); err != nil {
			return fmt.Errorf("%w: invalid defer_date %q", ErrValidation, *deferDate)
		}
	}
	if occurrenceDate != nil {
		if _, err := ParseDateTime(*occurrenceDate); err != nil {
			return fmt.Errorf("%w: invalid occurrence_date %q (must be YYYY-MM-DDTHH:MM)", ErrValidation, *occurrenceDate)
		}
	}
	if seriesID != nil {
		if _, err := uuid.Parse(*seriesID); err != nil {
			return fmt.Errorf("%w: series_id must be UUID text", ErrValidation)
		}
	}
	if rrule != nil {
		if _, err := ParseRule(*rrule); err != nil {
			return fmt.Errorf("%w: invalid rrule %q", ErrValidation, *rrule)
		}
		if seriesID == nil {
			return fmt.Errorf("%w: rrule requires series_id", ErrValidation)
		}
		if occurrenceDate == nil {
			return fmt.Errorf("%w: rrule requires occurrence_date", ErrValidation)
		}
	}
	if occurrenceMinutes != nil && !ValidOccurrenceMinutes(*occurrenceMinutes) {
		return fmt.Errorf("%w: occurrence_minutes must be between 1 and 1439", ErrValidation)
	}
	return nil
}

// ValidateContext checks a new or patched context name.
func ValidateContext(name string) error {
	return checkRequiredText("name", name, maxContextLen)
}

func checkRequiredText(field, v string, max int) error {
	t := strings.TrimSpace(v)
	if t == "" {
		return fmt.Errorf("%w: %s is required", ErrValidation, field)
	}
	if utf8.RuneCountInString(t) > max {
		return fmt.Errorf("%w: %s must be at most %d characters", ErrValidation, field, max)
	}
	return nil
}

func checkOptionalText(field, v string) error {
	if utf8.RuneCountInString(v) > maxTextLen {
		return fmt.Errorf("%w: %s is too long", ErrValidation, field)
	}
	return nil
}
