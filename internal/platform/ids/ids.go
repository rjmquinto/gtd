// Package ids mints the UUIDv7 row ids shared by every app in this repo.
package ids

import "github.com/google/uuid"

// NewID returns a fresh UUIDv7 string. v7 is time-ordered, so IDs generated in
// sequence sort lexically in creation order — useful for client-side offline
// creates and for stable pagination.
func NewID() string {
	return uuid.Must(uuid.NewV7()).String()
}
