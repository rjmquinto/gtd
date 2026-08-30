package domain

import (
	"fmt"
	"strings"
	"unicode/utf8"
)

const (
	maxTitleLen   = 500
	maxTextLen    = 100_000
	maxContextLen = 100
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
