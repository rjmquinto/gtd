package domain

import "time"

// Now returns the current timestamp as an RFC3339Nano UTC string.
//
// M2 replaces this with a real hybrid logical clock: the columns it feeds
// (created_at, updated_at) are already shaped to hold an HLC string, and
// callers treat the return value as an opaque, monotonic ordering token.
func Now() string {
	return time.Now().UTC().Format(time.RFC3339Nano)
}
