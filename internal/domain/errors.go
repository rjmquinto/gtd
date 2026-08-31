// Package domain holds the GTD entities and rules: item/project/context types,
// the item status state machine, ID generation, and input validation. It has no
// database or net/http imports — it is the part worth unit-testing hard.
package domain

import (
	"errors"
	"fmt"
)

var (
	// ErrValidation wraps every input-validation failure.
	ErrValidation = errors.New("validation failed")
	// ErrInvalidTransition is returned when an item status change is not
	// permitted by the state machine.
	ErrInvalidTransition = errors.New("invalid status transition")
	// ErrNotFound reports a missing or tombstoned entity.
	ErrNotFound = errors.New("not found")
	// ErrMalformedHLC reports an HLC string that does not parse. It wraps
	// ErrValidation so a leak through the API maps to 422.
	ErrMalformedHLC = fmt.Errorf("%w: malformed HLC", ErrValidation)
	// ErrClockDrift reports a remote HLC too far ahead of the local wall clock.
	// It is standalone — a protocol condition, not user input — so it never
	// becomes a 422 for a whole request.
	ErrClockDrift = errors.New("clock drift exceeds limit")
)
