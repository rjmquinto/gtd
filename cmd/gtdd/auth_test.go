package main

import (
	"database/sql"
	"io"
	"log/slog"
	"os"
	"path/filepath"
	"regexp"
	"strings"
	"testing"

	"gitea.internal.joshquinto.com/josh/gtd/internal/gtd/store"
	"gitea.internal.joshquinto.com/josh/gtd/internal/platform/auth"
	"gitea.internal.joshquinto.com/josh/gtd/internal/platform/sqlitex"
)

var quiet = slog.New(slog.NewTextHandler(io.Discard, nil))

// legacyGtdDB makes a 1.21-shaped gtd.db: the account and two device tokens
// in gtd.db's own (00002) tables, as every deployment before M28 has them.
func legacyGtdDB(t *testing.T, dir string) (path string, liveTokens []string) {
	t.Helper()
	path = filepath.Join(dir, "gtd.db")
	db, err := store.Open(path)
	if err != nil {
		t.Fatal(err)
	}
	defer db.Close()
	if err := auth.EnsureAccount(t.Context(), db.DB, "josh", "correct horse"); err != nil {
		t.Fatal(err)
	}
	s := auth.NewStore(db.DB)
	for _, dev := range []string{"Pixel", "Laptop"} {
		plain, hash := auth.NewToken()
		if _, err := s.CreateToken(t.Context(), hash, dev); err != nil {
			t.Fatal(err)
		}
		liveTokens = append(liveTokens, plain)
	}
	return path, liveTokens
}

func TestStartupImportsLegacyDevicesOnce(t *testing.T) {
	dir := t.TempDir()
	gtdPath, toks := legacyGtdDB(t, dir)
	cfg := config{dbPath: gtdPath, authDBPath: filepath.Join(dir, "auth", "auth.db")}
	if err := os.Mkdir(filepath.Dir(cfg.authDBPath), 0o755); err != nil {
		t.Fatal(err)
	}
	gtd, err := sql.Open("sqlite", gtdPath)
	if err != nil {
		t.Fatal(err)
	}
	defer gtd.Close()

	for start := 1; start <= 2; start++ {
		adb, err := openAuth(quiet, cfg, gtd)
		if err != nil {
			t.Fatalf("start %d: %v", start, err)
		}
		s := auth.NewStore(adb)
		for _, tok := range toks {
			if _, err := s.LookupToken(t.Context(), auth.HashToken(tok)); err != nil {
				t.Errorf("start %d: a pre-1.22 device no longer authenticates: %v", start, err)
			}
		}
		var imports int
		adb.QueryRow(`SELECT COUNT(*) FROM meta WHERE key = 'legacy_import'`).Scan(&imports)
		var n int
		adb.QueryRow(`SELECT COUNT(*) FROM tokens`).Scan(&n)
		if imports != 1 || n != 2 {
			t.Errorf("start %d: %d import records and %d tokens, want 1 and 2", start, imports, n)
		}
		adb.Close()
	}
}

func TestStartupOnAFreshInstallCreatesTheAccountInAuthDB(t *testing.T) {
	dir := t.TempDir()
	gtdPath := filepath.Join(dir, "gtd.db")
	db, err := store.Open(gtdPath)
	if err != nil {
		t.Fatal(err)
	}
	defer db.Close()
	cfg := config{dbPath: gtdPath, authDBPath: filepath.Join(dir, "auth.db"), initialUser: "me", initialPassword: "pw"}
	adb, err := openAuth(quiet, cfg, db.DB)
	if err != nil {
		t.Fatal(err)
	}
	defer adb.Close()
	if ok, _ := auth.NewStore(adb).AccountExists(t.Context()); !ok {
		t.Fatal("no account in auth.db")
	}
	if ok, _ := auth.NewStore(db.DB).AccountExists(t.Context()); ok {
		t.Fatal("the account was written to gtd.db's legacy table")
	}
}

// backupRig: a gtd.db and a populated auth.db, wired through the environment.
func backupRig(t *testing.T) (dir string) {
	t.Helper()
	dir = t.TempDir()
	mkDB(t, filepath.Join(dir, "gtd.db"))
	adb, err := auth.Open(filepath.Join(dir, "auth.db"))
	if err != nil {
		t.Fatal(err)
	}
	if err := auth.EnsureAccount(t.Context(), adb, "me", "pw"); err != nil {
		t.Fatal(err)
	}
	adb.Close()
	t.Setenv("GTD_DB", filepath.Join(dir, "gtd.db"))
	t.Setenv("GTD_AUTH_DB", filepath.Join(dir, "auth.db"))
	return dir
}

func authCopyHasAccount(t *testing.T, path string) {
	t.Helper()
	db, err := sqlitex.Open(path)
	if err != nil {
		t.Fatal(err)
	}
	defer db.Close()
	var n int
	if err := db.QueryRow(`SELECT COUNT(*) FROM account`).Scan(&n); err != nil || n != 1 {
		t.Fatalf("auth copy %s: %d accounts, %v", path, n, err)
	}
}

func TestBackupWritesGtdAndAuthWithOneStdoutLine(t *testing.T) {
	dir := backupRig(t)
	code, _, stdout, stderr := cli(t, "backup")
	if code != 0 {
		t.Fatalf("code %d (stderr %s)", code, stderr)
	}
	if strings.Count(stdout, "\n") != 1 {
		t.Fatalf("stdout is not exactly one line: %q", stdout)
	}
	gtdCopy := strings.TrimSpace(stdout)
	stamp := strings.TrimSuffix(strings.TrimPrefix(filepath.Base(gtdCopy), "gtd-"), ".db")
	authCopy := filepath.Join(dir, "backups", "auth-"+stamp+".db")
	authCopyHasAccount(t, authCopy)
	if !strings.Contains(stderr, authCopy) {
		t.Errorf("stderr does not name the auth copy %s: %s", authCopy, stderr)
	}
}

func TestBackupExplicitPathWritesDotAuthSibling(t *testing.T) {
	dir := backupRig(t)
	want := filepath.Join(dir, "out", "snap.db")
	code, _, stdout, stderr := cli(t, "backup", want)
	if code != 0 || strings.TrimSpace(stdout) != want {
		t.Fatalf("code %d stdout %q (stderr %s)", code, stdout, stderr)
	}
	authCopyHasAccount(t, filepath.Join(dir, "out", "snap.auth.db"))
}

func TestBackupMissingAuthDbWarnsAndSucceeds(t *testing.T) {
	dir := t.TempDir()
	mkDB(t, filepath.Join(dir, "gtd.db"))
	t.Setenv("GTD_DB", filepath.Join(dir, "gtd.db"))
	t.Setenv("GTD_AUTH_DB", filepath.Join(dir, "absent", "auth.db"))
	code, _, stdout, stderr := cli(t, "backup")
	if code != 0 || strings.Count(stdout, "\n") != 1 {
		t.Fatalf("code %d stdout %q", code, stdout)
	}
	if !strings.Contains(stderr, "auth database not found") {
		t.Errorf("no warning on stderr: %s", stderr)
	}
}

func TestBackupAuthFailureExitsOneAndKeepsGtdFile(t *testing.T) {
	dir := backupRig(t)
	want := filepath.Join(dir, "snap.db")
	if err := os.WriteFile(filepath.Join(dir, "snap.auth.db"), []byte("taken"), 0o644); err != nil {
		t.Fatal(err)
	}
	code, _, stdout, stderr := cli(t, "backup", want)
	if code != 1 {
		t.Fatalf("code %d, want 1 (stderr %s)", code, stderr)
	}
	if stdout != "" {
		t.Errorf("stdout on failure: %q", stdout)
	}
	if _, err := os.Stat(want); err != nil {
		t.Errorf("the gtd backup was not kept: %v", err)
	}
	if !strings.Contains(stderr, "was kept") {
		t.Errorf("stderr does not say the gtd file was kept: %s", stderr)
	}
}

func TestKeepPrunesGtdAndAuthIndependently(t *testing.T) {
	dir := backupRig(t)
	bdir := filepath.Join(dir, "backups")
	if err := os.MkdirAll(bdir, 0o755); err != nil {
		t.Fatal(err)
	}
	// Three old gtd backups and one old auth backup, plus a protected snapshot.
	for _, n := range []string{"gtd-20260101T000000Z.db", "gtd-20260102T000000Z.db", "gtd-20260103T000000Z.db",
		"auth-20260101T000000Z.db", "pre-migration-8-20260101T000000Z.db"} {
		if err := os.WriteFile(filepath.Join(bdir, n), []byte("x"), 0o644); err != nil {
			t.Fatal(err)
		}
	}
	if code, _, _, stderr := cli(t, "backup", "--keep", "2"); code != 0 {
		t.Fatalf("code %d (%s)", code, stderr)
	}
	count := func(re string) int {
		es, _ := os.ReadDir(bdir)
		n := 0
		for _, e := range es {
			if regexp.MustCompile(re).MatchString(e.Name()) {
				n++
			}
		}
		return n
	}
	if g, a, p := count(`^gtd-`), count(`^auth-`), count(`^pre-migration-`); g != 2 || a != 2 || p != 1 {
		t.Fatalf("after --keep 2: %d gtd, %d auth, %d pre-migration; want 2, 2, 1", g, a, p)
	}
}

func TestDockerfileDefaultsAuthDbOnAVolume(t *testing.T) {
	b, err := os.ReadFile("../../Dockerfile")
	if err != nil {
		t.Fatal(err)
	}
	for _, want := range []string{"GTD_AUTH_DB=/auth/auth.db", "VOLUME /data /handoff /auth", "chown gtd:gtd /data /handoff /auth"} {
		if !strings.Contains(string(b), want) {
			t.Errorf("Dockerfile lacks %q", want)
		}
	}
}

func TestHelpListsGTD_AUTH_DB(t *testing.T) {
	_, _, stdout, _ := cli(t, "help")
	if !strings.Contains(stdout, "GTD_AUTH_DB") {
		t.Fatalf("help omits GTD_AUTH_DB:\n%s", stdout)
	}
}
