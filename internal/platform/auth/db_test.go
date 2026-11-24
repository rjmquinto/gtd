package auth

import (
	"context"
	"database/sql"
	"path/filepath"
	"strings"
	"testing"

	_ "modernc.org/sqlite"
)

// legacySrc builds a pre-1.22-shaped app database: an account and tokens
// table exactly as gtd's 00002 created them, and nothing of auth's own.
func legacySrc(t *testing.T) *sql.DB {
	t.Helper()
	db, err := sql.Open("sqlite", filepath.Join(t.TempDir(), "gtd.db"))
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(func() { db.Close() })
	if _, err := db.Exec(`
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
) STRICT;`); err != nil {
		t.Fatal(err)
	}
	return db
}

func seedLegacy(t *testing.T, src *sql.DB) (livePlain string) {
	t.Helper()
	hash, err := Hash("correct horse")
	if err != nil {
		t.Fatal(err)
	}
	plain, h := NewToken()
	_, h2 := NewToken()
	for _, q := range []struct {
		sql  string
		args []any
	}{
		{`INSERT INTO account VALUES (1, 'josh', ?, '2026-01-01T00:00:00Z')`, []any{hash}},
		{`INSERT INTO tokens VALUES ('t-live', ?, 'Pixel', '2026-02-01T00:00:00Z', '2026-11-01T00:00:00Z', NULL)`, []any{h}},
		{`INSERT INTO tokens VALUES ('t-gone', ?, 'Old laptop', '2026-01-02T00:00:00Z', NULL, '2026-03-01T00:00:00Z')`, []any{h2}},
	} {
		if _, err := src.Exec(q.sql, q.args...); err != nil {
			t.Fatal(err)
		}
	}
	return plain
}

func TestOpenCreatesAccountTokensAndMeta(t *testing.T) {
	db := testAuthStore(t)
	for _, tbl := range []string{"account", "tokens", "meta"} {
		var n int
		if err := db.QueryRow(`SELECT COUNT(*) FROM sqlite_master WHERE type='table' AND name=?`, tbl).Scan(&n); err != nil || n != 1 {
			t.Errorf("table %s missing (%v)", tbl, err)
		}
	}
	// Opening again is a no-op.
	path := filepath.Join(t.TempDir(), "again.db")
	for i := 0; i < 2; i++ {
		d, err := Open(path)
		if err != nil {
			t.Fatalf("Open #%d: %v", i+1, err)
		}
		d.Close()
	}
}

func dump(t *testing.T, db *sql.DB, q string) []string {
	t.Helper()
	rows, err := db.Query(q)
	if err != nil {
		t.Fatal(err)
	}
	defer rows.Close()
	cols, _ := rows.Columns()
	var out []string
	for rows.Next() {
		vals := make([]sql.NullString, len(cols))
		ptrs := make([]any, len(cols))
		for i := range vals {
			ptrs[i] = &vals[i]
		}
		if err := rows.Scan(ptrs...); err != nil {
			t.Fatal(err)
		}
		var parts []string
		for _, v := range vals {
			if v.Valid {
				parts = append(parts, v.String)
			} else {
				parts = append(parts, "NULL")
			}
		}
		out = append(out, strings.Join(parts, "|"))
	}
	return out
}

func TestImportLegacyCopiesAccountAndEveryTokenVerbatim(t *testing.T) {
	src := legacySrc(t)
	seedLegacy(t, src)
	dst := testAuthStore(t)
	ok, n, err := ImportLegacy(context.Background(), dst, src)
	if err != nil || !ok || n != 2 {
		t.Fatalf("ImportLegacy = %v, %d, %v; want true, 2, nil", ok, n, err)
	}
	for _, q := range []string{
		`SELECT * FROM account`,
		`SELECT id, token_hash, device_name, created_at, last_used_at, revoked_at FROM tokens ORDER BY id`,
	} {
		if a, b := dump(t, src, q), dump(t, dst, q); strings.Join(a, "\n") != strings.Join(b, "\n") {
			t.Errorf("%s\nsrc: %v\ndst: %v", q, a, b)
		}
	}
	if got := dump(t, dst, `SELECT key FROM meta`); len(got) != 1 || got[0] != "legacy_import" {
		t.Errorf("meta = %v, want legacy_import", got)
	}
}

func TestImportLegacyKeepsRevokedTokensRevoked(t *testing.T) {
	src := legacySrc(t)
	seedLegacy(t, src)
	dst := testAuthStore(t)
	if _, _, err := ImportLegacy(context.Background(), dst, src); err != nil {
		t.Fatal(err)
	}
	toks, err := NewStore(dst).ListTokens(context.Background())
	if err != nil {
		t.Fatal(err)
	}
	if len(toks) != 1 || toks[0].ID != "t-live" {
		t.Fatalf("live tokens after import = %+v, want only t-live", toks)
	}
}

func TestImportedTokenStillAuthenticates(t *testing.T) {
	src := legacySrc(t)
	plain := seedLegacy(t, src)
	dst := testAuthStore(t)
	if _, _, err := ImportLegacy(context.Background(), dst, src); err != nil {
		t.Fatal(err)
	}
	tok, err := NewStore(dst).LookupToken(context.Background(), HashToken(plain))
	if err != nil || tok.ID != "t-live" || tok.DeviceName != "Pixel" {
		t.Fatalf("LookupToken = %+v, %v", tok, err)
	}
	acct, err := NewStore(dst).GetAccount(context.Background())
	if err != nil {
		t.Fatal(err)
	}
	if ok, _ := Verify(acct.PasswordHash, "correct horse"); !ok {
		t.Fatal("imported password no longer verifies")
	}
}

func TestImportLegacyIsANoOpWhenDstHasAnAccount(t *testing.T) {
	src := legacySrc(t)
	seedLegacy(t, src)
	dst := testAuthStore(t)
	if err := EnsureAccount(context.Background(), dst, "other", "pw-other"); err != nil {
		t.Fatal(err)
	}
	ok, _, err := ImportLegacy(context.Background(), dst, src)
	if err != nil || ok {
		t.Fatalf("ImportLegacy = %v, %v; want false, nil", ok, err)
	}
	if acct, _ := NewStore(dst).GetAccount(context.Background()); acct.Username != "other" {
		t.Fatalf("existing account overwritten: %q", acct.Username)
	}
	if got := dump(t, dst, `SELECT id FROM tokens`); len(got) != 0 {
		t.Fatalf("tokens merged into an existing auth db: %v", got)
	}
	// And a second import after a successful one is also a no-op.
	dst2 := testAuthStore(t)
	if ok, _, _ := ImportLegacy(context.Background(), dst2, src); !ok {
		t.Fatal("first import did not run")
	}
	if ok, _, err := ImportLegacy(context.Background(), dst2, src); ok || err != nil {
		t.Fatalf("second import = %v, %v", ok, err)
	}
}

func TestImportLegacyIsANoOpWhenSrcHasNone(t *testing.T) {
	ctx := context.Background()
	dst := testAuthStore(t)
	empty := legacySrc(t) // tables, no account row
	if ok, _, err := ImportLegacy(ctx, dst, empty); ok || err != nil {
		t.Fatalf("no account: %v, %v", ok, err)
	}
	bare, err := sql.Open("sqlite", filepath.Join(t.TempDir(), "bare.db"))
	if err != nil {
		t.Fatal(err)
	}
	defer bare.Close()
	if ok, _, err := ImportLegacy(ctx, dst, bare); ok || err != nil {
		t.Fatalf("no tables: %v, %v", ok, err)
	}
}

func TestImportLegacyIsOneTransaction(t *testing.T) {
	src := legacySrc(t)
	seedLegacy(t, src)
	// A second token with a duplicate hash makes the copy fail midway.
	var h string
	if err := src.QueryRow(`SELECT token_hash FROM tokens WHERE id='t-live'`).Scan(&h); err != nil {
		t.Fatal(err)
	}
	if _, err := src.Exec(`DROP INDEX IF EXISTS x; CREATE TABLE tokens2 AS SELECT * FROM tokens; DROP TABLE tokens;
		CREATE TABLE tokens (id TEXT, token_hash TEXT, device_name TEXT, created_at TEXT, last_used_at TEXT, revoked_at TEXT);
		INSERT INTO tokens SELECT * FROM tokens2; INSERT INTO tokens VALUES ('t-dup', ?, 'dup', '2026-12-01', NULL, NULL);`, h); err != nil {
		t.Fatal(err)
	}
	dst := testAuthStore(t)
	if ok, _, err := ImportLegacy(context.Background(), dst, src); err == nil || ok {
		t.Fatalf("ImportLegacy with a duplicate hash = %v, %v; want an error", ok, err)
	}
	for _, tbl := range []string{"account", "tokens", "meta"} {
		if got := dump(t, dst, `SELECT * FROM `+tbl); len(got) != 0 {
			t.Errorf("%s not empty after a failed import: %v", tbl, got)
		}
	}
}

func TestEnsureAccountErrorNamesNoApp(t *testing.T) {
	err := EnsureAccount(context.Background(), testAuthStore(t), "", "")
	if err != ErrNeedInitialCredentials {
		t.Fatalf("err = %v", err)
	}
	if strings.Contains(err.Error(), "GTD") || strings.Contains(err.Error(), "STRATA") {
		t.Errorf("platform error names an app's settings: %q", err)
	}
}

// TestImportLegacyNeverRunsTwice: the password-reset procedure deletes the
// account from auth.db. The frozen legacy account still sits in the old app
// database; it must not come back on the next start.
func TestImportLegacyNeverRunsTwice(t *testing.T) {
	ctx := context.Background()
	src := legacySrc(t)
	seedLegacy(t, src)
	dst := testAuthStore(t)
	if ok, _, err := ImportLegacy(ctx, dst, src); !ok || err != nil {
		t.Fatalf("first import = %v, %v", ok, err)
	}
	if _, err := dst.Exec(`DELETE FROM account; DELETE FROM tokens`); err != nil {
		t.Fatal(err)
	}
	if ok, _, err := ImportLegacy(ctx, dst, src); ok || err != nil {
		t.Fatalf("import after a reset = %v, %v; want false, nil", ok, err)
	}
	if exists, _ := NewStore(dst).AccountExists(ctx); exists {
		t.Fatal("the legacy account came back after a password reset")
	}
}
