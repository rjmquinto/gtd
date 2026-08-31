package domain

import (
	"fmt"
	"math"
	"strings"
	"unicode/utf8"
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

// ValidateProject checks a new or patched project's title and outcome.
func ValidateProject(title, outcome string) error {
	if err := checkRequiredText("title", title, maxTitleLen); err != nil {
		return err
	}
	return checkOptionalText("outcome", outcome)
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
