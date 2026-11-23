package auth

import (
	"context"
	"database/sql"
	"errors"
	"path/filepath"
	"strings"
	"testing"
	"time"

	_ "modernc.org/sqlite"
)

func TestHashVerifyRoundTrip(t *testing.T) {
	enc, err := Hash("correct horse battery staple")
	if err != nil {
		t.Fatalf("Hash: %v", err)
	}
	ok, err := Verify(enc, "correct horse battery staple")
	if err != nil {
		t.Fatalf("Verify: %v", err)
	}
	if !ok {
		t.Error("Verify rejected the correct password")
	}
}

func TestVerifyRejectsWrongPassword(t *testing.T) {
	enc, _ := Hash("hunter2")
	ok, err := Verify(enc, "hunter3")
	if err != nil {
		t.Fatalf("Verify: %v", err)
	}
	if ok {
		t.Error("Verify accepted the wrong password")
	}
}

func TestVerifyRejectsGarbageEncoding(t *testing.T) {
	for _, bad := range []string{
		"", "not-a-hash", "$argon2id$v=19$bogus",
		"$argon2i$v=19$m=65536,t=2,p=2$c2FsdA$aGFzaA",
	} {
		if _, err := Verify(bad, "whatever"); !errors.Is(err, ErrBadHash) {
			t.Errorf("Verify(%q): got %v, want ErrBadHash", bad, err)
		}
	}
}

func TestNewTokenUniquenessAndHashDeterminism(t *testing.T) {
	seen := make(map[string]struct{})
	for i := 0; i < 1000; i++ {
		plain, hash := NewToken()
		if _, dup := seen[plain]; dup {
			t.Fatalf("NewToken produced a duplicate plaintext")
		}
		seen[plain] = struct{}{}
		if HashToken(plain) != hash {
			t.Fatal("HashToken(plain) != hash returned by NewToken")
		}
		if HashToken(plain) != HashToken(plain) {
			t.Fatal("HashToken is not deterministic")
		}
	}
}

func TestLimiter(t *testing.T) {
	now := time.Unix(1_700_000_000, 0)
	l := NewLimiter()
	l.now = func() time.Time { return now }

	for i := 0; i < 4; i++ {
		l.RecordFailure("user:me")
		if ok, _ := l.Allowed("user:me"); !ok {
			t.Fatalf("locked after only %d failures", i+1)
		}
	}
	l.RecordFailure("user:me")
	ok, retryAfter := l.Allowed("user:me")
	if ok {
		t.Fatal("expected lock after 5 failures")
	}
	if retryAfter <= 0 {
		t.Fatalf("retryAfter = %v, want > 0", retryAfter)
	}

	// A different key is unaffected.
	if ok, _ := l.Allowed("ip:10.0.0.1"); !ok {
		t.Error("unrelated key should not be locked")
	}

	// Success clears the state.
	l.RecordSuccess("user:me")
	if ok, _ := l.Allowed("user:me"); !ok {
		t.Error("RecordSuccess should clear the lock")
	}

	// Backoff grows with continued failures.
	for i := 0; i < 6; i++ {
		l.RecordFailure("user:me")
	}
	_, retry1 := l.Allowed("user:me")
	l.RecordFailure("user:me")
	_, retry2 := l.Allowed("user:me")
	if retry2 <= retry1 {
		t.Errorf("backoff did not grow: %v then %v", retry1, retry2)
	}
}

// authSchema is the account and tokens DDL as gtd's migration 00002 creates
// it. auth is platform code and may not open an app's store, so its tests
// build the two tables themselves. M28 moves this schema into auth's own
// migrations, and this copy goes away.
const authSchema = `
CREATE TABLE account (
    id            INTEGER PRIMARY KEY CHECK (id = 1),
    username      TEXT NOT NULL,
    password_hash TEXT NOT NULL,
    created_at    TEXT NOT NULL
) STRICT;
CREATE TABLE tokens (
    id           TEXT PRIMARY KEY,
    token_hash   TEXT NOT NULL UNIQUE,
    device_name  TEXT NOT NULL DEFAULT '',
    created_at   TEXT NOT NULL,
    last_used_at TEXT,
    revoked_at   TEXT
) STRICT;
CREATE INDEX idx_tokens_token_hash ON tokens (token_hash);`

func testAuthStore(t *testing.T) *sql.DB {
	t.Helper()
	db, err := sql.Open("sqlite", filepath.Join(t.TempDir(), "auth.db"))
	if err != nil {
		t.Fatalf("sql.Open: %v", err)
	}
	t.Cleanup(func() { db.Close() })
	if _, err := db.Exec(authSchema); err != nil {
		t.Fatalf("schema: %v", err)
	}
	return db
}

func TestEnsureAccountRefusesWithNoAccountAndNoEnv(t *testing.T) {
	db := testAuthStore(t)
	if err := EnsureAccount(context.Background(), db, "", ""); !errors.Is(err, ErrNeedInitialCredentials) {
		t.Errorf("got %v, want ErrNeedInitialCredentials", err)
	}
	if err := EnsureAccount(context.Background(), db, "me", ""); !errors.Is(err, ErrNeedInitialCredentials) {
		t.Errorf("partial creds: got %v, want ErrNeedInitialCredentials", err)
	}
}

func TestEnsureAccountCreatesFromArgs(t *testing.T) {
	db := testAuthStore(t)
	ctx := context.Background()
	if err := EnsureAccount(ctx, db, "me", "correct horse"); err != nil {
		t.Fatalf("EnsureAccount: %v", err)
	}
	acct, err := NewStore(db).GetAccount(ctx)
	if err != nil {
		t.Fatalf("GetAccount: %v", err)
	}
	if acct.Username != "me" {
		t.Errorf("username = %q, want me", acct.Username)
	}
	ok, err := Verify(acct.PasswordHash, "correct horse")
	if err != nil || !ok {
		t.Errorf("stored hash does not verify: ok=%v err=%v", ok, err)
	}
}

func TestEnsureAccountIgnoresArgsWhenExists(t *testing.T) {
	db := testAuthStore(t)
	ctx := context.Background()
	if err := EnsureAccount(ctx, db, "me", "first pass"); err != nil {
		t.Fatal(err)
	}
	if err := EnsureAccount(ctx, db, "other", "second pass"); err != nil {
		t.Fatalf("second EnsureAccount: %v", err)
	}
	acct, _ := NewStore(db).GetAccount(ctx)
	if acct.Username != "me" {
		t.Errorf("username = %q, want unchanged 'me'", acct.Username)
	}
	if ok, _ := Verify(acct.PasswordHash, "first pass"); !ok {
		t.Error("password should remain the original")
	}
}

// A real deployment could not log in with a generated password containing `$`
// and `!`. The mangling happened upstream — docker compose expands `$VAR`
// inside .env values, and a double-quoted shell string does the same — but the
// symptom (a 401 from a password the operator is certain of) points squarely at
// this package. These cases pin that it is not: whatever bytes arrive are the
// bytes stored and the bytes verified, so a mismatch is always upstream.
func TestPasswordsWithShellMetacharactersRoundTripExactly(t *testing.T) {
	passwords := []string{
		`aB$Cd!3F&gh%Ij4K`,        // the shape that broke: $-run plus !
		`$$double`,                // compose's own escape sequence, literally
		`${BRACED}`,               // looks like an interpolation
		`back\slash and "quotes"`, //nolint:gocritic // exercised as-is
		`trailing space `,         // a shell would trim this unquoted
		`unicode: pässwörd ✓ 日本語`, // argon2 hashes bytes, not runes
		`a`,                       // degenerate but legal
	}
	for _, pw := range passwords {
		t.Run(pw, func(t *testing.T) {
			db := testAuthStore(t)
			ctx := context.Background()
			if err := EnsureAccount(ctx, db, "josh", pw); err != nil {
				t.Fatalf("EnsureAccount: %v", err)
			}
			acct, err := NewStore(db).GetAccount(ctx)
			if err != nil {
				t.Fatalf("GetAccount: %v", err)
			}
			ok, err := Verify(acct.PasswordHash, pw)
			if err != nil || !ok {
				t.Fatalf("exact password does not verify: ok=%v err=%v", ok, err)
			}
			// And the interpolated form must NOT verify: that is the whole
			// reason the operator sees "invalid credentials".
			if mangled := stripDollarRuns(pw); mangled != pw {
				if ok, _ := Verify(acct.PasswordHash, mangled); ok {
					t.Errorf("mangled password %q verified against %q", mangled, pw)
				}
			}
		})
	}
}

// stripDollarRuns imitates what a shell or a compose .env file does to an
// unescaped `$NAME`: it removes it. Only used to prove the two differ.
func stripDollarRuns(s string) string {
	var b strings.Builder
	for i := 0; i < len(s); i++ {
		if s[i] != '$' {
			b.WriteByte(s[i])
			continue
		}
		i++
		for i < len(s) && (s[i] == '_' ||
			('a' <= s[i] && s[i] <= 'z') ||
			('A' <= s[i] && s[i] <= 'Z') ||
			('0' <= s[i] && s[i] <= '9')) {
			i++
		}
		i--
	}
	return b.String()
}
