package auth

import (
	"context"
	"database/sql"
	"errors"
	"fmt"
	"sync"
	"time"

	"github.com/google/uuid"
)

// ErrTokenNotFound reports a token that is absent or revoked.
var ErrTokenNotFound = errors.New("token not found")

// ErrNoAccount reports that no account has been created yet.
var ErrNoAccount = errors.New("no account")

// Account is the single application account (id is always 1).
type Account struct {
	Username     string
	PasswordHash string
	CreatedAt    string
}

// Token is one per-device credential. Only its hash is stored.
type Token struct {
	ID         string
	DeviceName string
	CreatedAt  string
	LastUsedAt *string
	RevokedAt  *string
}

// touchThrottle is how long TouchToken skips the write after recording a token
// as recently seen. last_used_at is a coarse "when did I last see this device"
// display value, so 5-minute granularity is ample and it keeps a 60s two-device
// sync loop from constantly write-amplifying against the single writer.
const touchThrottle = 5 * time.Minute

// Store persists the server-local auth tables (account, tokens).
type Store struct {
	db *sql.DB

	touchMu   sync.Mutex
	lastTouch map[string]time.Time
}

// NewStore returns a Store over the given database handle.
func NewStore(db *sql.DB) *Store {
	return &Store{db: db, lastTouch: make(map[string]time.Time)}
}

// Ping checks the credentials database is reachable (for /healthz).
func (s *Store) Ping(ctx context.Context) error { return s.db.PingContext(ctx) }

func nowRFC3339() string { return time.Now().UTC().Format(time.RFC3339Nano) }

// AccountExists reports whether the single account row is present.
func (s *Store) AccountExists(ctx context.Context) (bool, error) {
	var n int
	if err := s.db.QueryRowContext(ctx, `SELECT COUNT(*) FROM account WHERE id = 1`).Scan(&n); err != nil {
		return false, err
	}
	return n > 0, nil
}

// CreateAccount inserts the single account row.
func (s *Store) CreateAccount(ctx context.Context, username, passwordHash string) error {
	_, err := s.db.ExecContext(ctx,
		`INSERT INTO account (id, username, password_hash, created_at) VALUES (1, ?, ?, ?)`,
		username, passwordHash, nowRFC3339())
	return err
}

// GetAccount returns the account row, or ErrNoAccount if none exists.
func (s *Store) GetAccount(ctx context.Context) (Account, error) {
	var a Account
	err := s.db.QueryRowContext(ctx,
		`SELECT username, password_hash, created_at FROM account WHERE id = 1`).
		Scan(&a.Username, &a.PasswordHash, &a.CreatedAt)
	if errors.Is(err, sql.ErrNoRows) {
		return Account{}, ErrNoAccount
	}
	return a, err
}

// CreateToken stores a new token hash and returns its id.
func (s *Store) CreateToken(ctx context.Context, hash, deviceName string) (string, error) {
	id := uuid.Must(uuid.NewV7()).String()
	_, err := s.db.ExecContext(ctx,
		`INSERT INTO tokens (id, token_hash, device_name, created_at) VALUES (?, ?, ?, ?)`,
		id, hash, deviceName, nowRFC3339())
	if err != nil {
		return "", err
	}
	return id, nil
}

// LookupToken returns the live (non-revoked) token with the given hash, or
// ErrTokenNotFound.
func (s *Store) LookupToken(ctx context.Context, hash string) (Token, error) {
	var t Token
	var lastUsed, revoked sql.NullString
	err := s.db.QueryRowContext(ctx,
		`SELECT id, device_name, created_at, last_used_at, revoked_at
		   FROM tokens WHERE token_hash = ?`, hash).
		Scan(&t.ID, &t.DeviceName, &t.CreatedAt, &lastUsed, &revoked)
	if errors.Is(err, sql.ErrNoRows) {
		return Token{}, ErrTokenNotFound
	}
	if err != nil {
		return Token{}, err
	}
	if revoked.Valid {
		return Token{}, ErrTokenNotFound
	}
	if lastUsed.Valid {
		t.LastUsedAt = &lastUsed.String
	}
	return t, nil
}

// TouchToken updates last_used_at to now, at most once per touchThrottle per
// token. The throttle is an in-process map: a restart simply allows one extra
// write per active token, which is harmless.
func (s *Store) TouchToken(ctx context.Context, id string) error {
	s.touchMu.Lock()
	if last, ok := s.lastTouch[id]; ok && time.Since(last) < touchThrottle {
		s.touchMu.Unlock()
		return nil
	}
	s.lastTouch[id] = time.Now()
	s.touchMu.Unlock()

	_, err := s.db.ExecContext(ctx,
		`UPDATE tokens SET last_used_at = ? WHERE id = ?`, nowRFC3339(), id)
	return err
}

// RevokeToken marks one token revoked. Missing/already-revoked is
// ErrTokenNotFound.
func (s *Store) RevokeToken(ctx context.Context, id string) error {
	res, err := s.db.ExecContext(ctx,
		`UPDATE tokens SET revoked_at = ? WHERE id = ? AND revoked_at IS NULL`,
		nowRFC3339(), id)
	if err != nil {
		return err
	}
	if n, _ := res.RowsAffected(); n == 0 {
		return fmt.Errorf("%w: %s", ErrTokenNotFound, id)
	}
	return nil
}

// RevokeAllTokens marks every live token revoked.
func (s *Store) RevokeAllTokens(ctx context.Context) error {
	_, err := s.db.ExecContext(ctx,
		`UPDATE tokens SET revoked_at = ? WHERE revoked_at IS NULL`, nowRFC3339())
	return err
}

// ListTokens returns all non-revoked tokens, newest first.
func (s *Store) ListTokens(ctx context.Context) ([]Token, error) {
	rows, err := s.db.QueryContext(ctx,
		`SELECT id, device_name, created_at, last_used_at, revoked_at
		   FROM tokens WHERE revoked_at IS NULL ORDER BY created_at DESC, id`)
	if err != nil {
		return nil, err
	}
	defer rows.Close()
	out := []Token{}
	for rows.Next() {
		var t Token
		var lastUsed, revoked sql.NullString
		if err := rows.Scan(&t.ID, &t.DeviceName, &t.CreatedAt, &lastUsed, &revoked); err != nil {
			return nil, err
		}
		if lastUsed.Valid {
			t.LastUsedAt = &lastUsed.String
		}
		out = append(out, t)
	}
	return out, rows.Err()
}
