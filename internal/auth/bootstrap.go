package auth

import (
	"context"
	"database/sql"
	"errors"
)

// ErrNeedInitialCredentials explains how to seed the first account.
var ErrNeedInitialCredentials = errors.New(
	"no account exists: set GTD_INITIAL_USER and GTD_INITIAL_PASSWORD to create one on first run")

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
