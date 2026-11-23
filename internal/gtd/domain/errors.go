// Package domain holds the GTD entities and rules: item/project/context types,
// the item status state machine and input validation. (IDs and the hybrid
// logical clock are shared platform code: internal/platform/ids, .../hlc.) It has no
// database or net/http imports — it is the part worth unit-testing hard.
package domain

import "errors"

var (
	// ErrValidation wraps every input-validation failure.
	ErrValidation = errors.New("validation failed")
	// ErrInvalidTransition is returned when an item status change is not
	// permitted by the state machine.
	ErrInvalidTransition = errors.New("invalid status transition")
	// ErrNotFound reports a missing or tombstoned entity.
	ErrNotFound = errors.New("not found")
)
