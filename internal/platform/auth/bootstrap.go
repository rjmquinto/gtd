package auth

import (
	"context"
	"database/sql"
	"errors"
)

// ErrNeedInitialCredentials means there is no account and no initial
// credentials to create one. It names no app's settings: each app's binary
// wraps it with the variables its operator actually sets.
var ErrNeedInitialCredentials = errors.New(
	"no account exists: set the initial username and password to create one on first run")

// EnsureAccount creates the single account on first run.
//
//   - If an account already exists: returns nil and ignores username/password.
//   - If none exists and both username and password are non-empty: hashes the
//     password and creates the account.
//   - If none exists and either is empty: returns ErrNeedInitialCredentials.
func EnsureAccount(ctx context.Context, db *sql.DB, username, password string) error {
	s := NewStore(db)
	exists, err := s.AccountExists(ctx)
	if err != nil {
		return err
	}
	if exists {
		return nil
	}
	if username == "" || password == "" {
		return ErrNeedInitialCredentials
	}
	hash, err := Hash(password)
	if err != nil {
		return err
	}
	return s.CreateAccount(ctx, username, hash)
}
