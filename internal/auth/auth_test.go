package auth

import (
	"context"
	"errors"
	"path/filepath"
	"testing"
	"time"

	"gitea.internal.joshquinto.com/josh/gtd/internal/store"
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

func testAuthStore(t *testing.T) *store.DB {
	t.Helper()
	db, err := store.Open(filepath.Join(t.TempDir(), "gtd.db"))
	if err != nil {
		t.Fatalf("store.Open: %v", err)
	}
	t.Cleanup(func() { db.Close() })
	return db
}

func TestEnsureAccountRefusesWithNoAccountAndNoEnv(t *testing.T) {
	db := testAuthStore(t)
	if err := EnsureAccount(context.Background(), db.DB, "", ""); !errors.Is(err, ErrNeedInitialCredentials) {
		t.Errorf("got %v, want ErrNeedInitialCredentials", err)
	}
	if err := EnsureAccount(context.Background(), db.DB, "me", ""); !errors.Is(err, ErrNeedInitialCredentials) {
		t.Errorf("partial creds: got %v, want ErrNeedInitialCredentials", err)
	}
}

func TestEnsureAccountCreatesFromArgs(t *testing.T) {
	db := testAuthStore(t)
	ctx := context.Background()
	if err := EnsureAccount(ctx, db.DB, "me", "correct horse"); err != nil {
		t.Fatalf("EnsureAccount: %v", err)
	}
	acct, err := NewStore(db.DB).GetAccount(ctx)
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
	if err := EnsureAccount(ctx, db.DB, "me", "first pass"); err != nil {
		t.Fatal(err)
	}
	if err := EnsureAccount(ctx, db.DB, "other", "second pass"); err != nil {
		t.Fatalf("second EnsureAccount: %v", err)
	}
	acct, _ := NewStore(db.DB).GetAccount(ctx)
	if acct.Username != "me" {
		t.Errorf("username = %q, want unchanged 'me'", acct.Username)
	}
	if ok, _ := Verify(acct.PasswordHash, "first pass"); !ok {
		t.Error("password should remain the original")
	}
}
