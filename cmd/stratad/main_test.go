package main

import (
	"archive/zip"
	"bytes"
	"errors"
	"io"
	"log/slog"
	"os"
	"path/filepath"
	"regexp"
	"strings"
	"testing"
	"time"

	"gitea.internal.joshquinto.com/josh/gtd/internal/platform/auth"
	"gitea.internal.joshquinto.com/josh/gtd/internal/platform/hlc"
	"gitea.internal.joshquinto.com/josh/gtd/internal/strata/store"
)

var quiet = slog.New(slog.NewTextHandler(io.Discard, nil))

func cli(args ...string) (int, bool, string, string) {
	var o, e bytes.Buffer
	code, run := dispatch(args, &o, &e)
	return code, run, o.String(), e.String()
}

func TestMissingAuthDbSettingExitsOne(t *testing.T) {
	t.Setenv("STRATA_DB", filepath.Join(t.TempDir(), "strata.db"))
	t.Setenv("STRATA_AUTH_DB", "")
	err := run(quiet)
	if err == nil || !strings.Contains(err.Error(), "STRATA_AUTH_DB") {
		t.Fatalf("run = %v", err)
	}
}

func TestNoAccountYetExitsOneNamingGtdd(t *testing.T) {
	dir := t.TempDir()
	t.Setenv("STRATA_DB", filepath.Join(dir, "strata.db"))
	t.Setenv("STRATA_AUTH_DB", filepath.Join(dir, "auth.db"))
	t.Setenv("STRATA_ADDR", "127.0.0.1:0")
	t.Setenv("STRATA_HANDOFF", "off")
	err := run(quiet)
	if !errors.Is(err, errNoAccount) || !strings.Contains(err.Error(), "start gtdd first") {
		t.Fatalf("run = %v", err)
	}
}

func TestStratadNeverCreatesAnAccount(t *testing.T) {
	dir := t.TempDir()
	authPath := filepath.Join(dir, "auth.db")
	t.Setenv("STRATA_DB", filepath.Join(dir, "strata.db"))
	t.Setenv("STRATA_AUTH_DB", authPath)
	t.Setenv("STRATA_HANDOFF", "off")
	// Even with gtd's initial-credential variables in the environment.
	t.Setenv("GTD_INITIAL_USER", "me")
	t.Setenv("GTD_INITIAL_PASSWORD", "pw")
	_ = run(quiet)
	db, err := auth.Open(authPath)
	if err != nil {
		t.Fatal(err)
	}
	defer db.Close()
	if ok, _ := auth.NewStore(db).AccountExists(t.Context()); ok {
		t.Fatal("stratad created an account")
	}
}

func TestHelpListsTheEnvironment(t *testing.T) {
	code, run, out, _ := cli("help")
	if code != 0 || run {
		t.Fatalf("help: %d %v", code, run)
	}
	for _, c := range []string{"stratad export", "stratad import", "--apply"} {
		if !strings.Contains(out, c) {
			t.Errorf("help omits %s", c)
		}
	}
	for _, v := range []string{"STRATA_ADDR", "STRATA_DB", "STRATA_AUTH_DB", "STRATA_BACKUP_DIR", "STRATA_HANDOFF"} {
		if !strings.Contains(out, v) {
			t.Errorf("help omits %s", v)
		}
	}
	if code, run, _, _ := cli("nope"); code != 2 || run {
		t.Errorf("unknown subcommand: %d %v, want 2 and no server", code, run)
	}
}

func TestBackupWritesStrataFileWithOneStdoutLine(t *testing.T) {
	dir := t.TempDir()
	path := filepath.Join(dir, "strata.db")
	db, err := store.Open(path)
	if err != nil {
		t.Fatal(err)
	}
	db.Close()
	t.Setenv("STRATA_DB", path)
	t.Setenv("STRATA_BACKUP_DIR", "")
	code, _, out, stderr := cli("backup")
	if code != 0 || strings.Count(out, "\n") != 1 {
		t.Fatalf("backup: %d %q (%s)", code, out, stderr)
	}
	got := strings.TrimSpace(out)
	if !strings.HasPrefix(filepath.Base(got), "strata-") || filepath.Dir(got) != filepath.Join(dir, "backups") {
		t.Fatalf("backup at %s", got)
	}
	if _, err := os.Stat(got); err != nil {
		t.Fatal(err)
	}
}

func seedExportDB(t *testing.T) string {
	t.Helper()
	path := filepath.Join(t.TempDir(), "strata.db")
	db, err := store.Open(path)
	if err != nil {
		t.Fatal(err)
	}
	ua := hlc.HLC{Physical: time.Now().UnixMilli(), Node: "00000000000000C1"}.String()
	p := store.Page{ID: "t-1", Title: "Projects/Strata", CreatedAt: ua, UpdatedAt: ua}
	b := store.Block{ID: "b1", PageID: "t-1", SortKey: "a0", Text: "ship it", CreatedAt: ua, UpdatedAt: ua}
	lost := store.Block{ID: "b2", PageID: "t-missing", SortKey: "a0", Text: "lost", CreatedAt: ua, UpdatedAt: ua}
	if _, err := db.Apply(t.Context(), []store.Change{{Kind: store.KindPage, Page: &p}, {Kind: store.KindBlock, Block: &b}, {Kind: store.KindBlock, Block: &lost}}); err != nil {
		t.Fatal(err)
	}
	db.Close()
	return path
}

func TestExportWritesAZipAndNeverOverwrites(t *testing.T) {
	t.Setenv("STRATA_DB", seedExportDB(t))
	out := filepath.Join(t.TempDir(), "notes.zip")
	code, _, stdout, stderr := cli("export", out)
	if code != 0 || stdout != "" || !strings.Contains(stderr, "1 block(s) on deleted or missing pages were not exported") {
		t.Fatalf("export: %d %q %q", code, stdout, stderr)
	}
	if fi, err := os.Stat(out); err != nil || fi.Mode().Perm() != 0o640 {
		t.Fatalf("mode: %v %v", fi.Mode(), err)
	}
	zr, err := zip.OpenReader(out)
	if err != nil {
		t.Fatal(err)
	}
	defer zr.Close()
	if len(zr.File) != 1 || !strings.HasSuffix(zr.File[0].Name, "/Projects/Strata.md") {
		t.Fatalf("entries: %v", zr.File)
	}
	rc, _ := zr.File[0].Open()
	body, _ := io.ReadAll(rc)
	rc.Close()
	if string(body) != "- ship it\n" {
		t.Errorf("body %q", body)
	}
	entries, _ := os.ReadDir(filepath.Dir(out))
	if len(entries) != 1 {
		t.Errorf("temp file left behind: %v", entries)
	}

	before, _ := os.ReadFile(out)
	if code, _, _, stderr := cli("export", out); code != 1 || !strings.Contains(stderr, "already exists") {
		t.Fatalf("second export: %d %q", code, stderr)
	}
	if after, _ := os.ReadFile(out); !bytes.Equal(before, after) {
		t.Fatal("the existing file changed")
	}
}

func TestExportToStdoutAndUsage(t *testing.T) {
	t.Setenv("STRATA_DB", seedExportDB(t))
	code, _, stdout, stderr := cli("export", "-")
	if code != 0 {
		t.Fatalf("export -: %d %q", code, stderr)
	}
	if _, err := zip.NewReader(strings.NewReader(stdout), int64(len(stdout))); err != nil {
		t.Fatalf("stdout is not a zip: %v", err)
	}
	for _, args := range [][]string{{"export"}, {"export", "a.zip", "b.zip"}, {"export", "--help"}, {"export", "-h"}} {
		if code, run, _, _ := cli(args...); code != 2 || run {
			t.Errorf("%v: %d %v, want 2", args, code, run)
		}
	}
	t.Setenv("STRATA_DB", filepath.Join(t.TempDir(), "missing.db"))
	if code, _, _, _ := cli("export", filepath.Join(t.TempDir(), "x.zip")); code != 1 {
		t.Errorf("missing database: %d, want 1", code)
	}
}

func TestExportToStdoutReportsNothingSkippedOnFailure(t *testing.T) {
	empty := filepath.Join(t.TempDir(), "empty.db") // no tables: the snapshot fails
	if err := os.WriteFile(empty, nil, 0o644); err != nil {
		t.Fatal(err)
	}
	t.Setenv("STRATA_DB", empty)
	code, _, stdout, stderr := cli("export", "-")
	if code != 1 || stdout != "" || strings.Contains(stderr, "not exported") {
		t.Fatalf("export - on a broken db: %d %d bytes %q", code, len(stdout), stderr)
	}
}

func writeSpace(t *testing.T) string {
	t.Helper()
	dir := t.TempDir()
	for name, body := range map[string]string{
		"Notes.md":              "- see [[Projects/Strata|strata]]\n",
		"Journal/2026-12-16.md": "# Morning\n- coffee\n",
		"Library/Std.md":        "system\n",
		"pic.png":               "png",
	} {
		p := filepath.Join(dir, filepath.FromSlash(name))
		if err := os.MkdirAll(filepath.Dir(p), 0o755); err != nil {
			t.Fatal(err)
		}
		if err := os.WriteFile(p, []byte(body), 0o600); err != nil {
			t.Fatal(err)
		}
	}
	return dir
}

func TestImportIsADryRunUnlessApplyAndARerunSkipsEverything(t *testing.T) {
	dbPath := seedExportDB(t) // has the page "Projects/Strata"
	t.Setenv("STRATA_DB", dbPath)
	src := writeSpace(t)
	maxSeq := func() int64 {
		db, err := store.OpenReadOnly(dbPath)
		if err != nil {
			t.Fatal(err)
		}
		defer db.Close()
		n, err := db.MaxSeq(t.Context())
		if err != nil {
			t.Fatal(err)
		}
		return n
	}
	before := maxSeq()
	code, _, out, stderr := cli("import", src)
	if code != 0 || !strings.Contains(out, "dry run") || !regexp.MustCompile(`pages:\s+1\n`).MatchString(out) ||
		!regexp.MustCompile(`daily notes:\s+1\n`).MatchString(out) || !strings.Contains(out, "Library/") || !strings.Contains(out, "pic.png") {
		t.Fatalf("dry run: %d\n%s%s", code, out, stderr)
	}
	if maxSeq() != before {
		t.Fatal("the dry run wrote")
	}
	code, _, out, stderr = cli("import", "--apply", src)
	if code != 0 || !strings.Contains(out, "applied") || !regexp.MustCompile(`blocks:\s+3\n`).MatchString(out) {
		t.Fatalf("apply: %d\n%s%s", code, out, stderr)
	}
	if maxSeq() != before+5 { // two pages, three blocks
		t.Fatalf("server_seq %d → %d, want +5", before, maxSeq())
	}
	code, _, out, _ = cli("import", src, "--apply")
	if code != 0 || !regexp.MustCompile(`pages:\s+0\n`).MatchString(out) || strings.Count(out, "collision") < 3 {
		t.Fatalf("re-run: %d\n%s", code, out)
	}
	if maxSeq() != before+5 {
		t.Fatal("the re-run wrote")
	}
}

func TestImportUsageAndMissingDatabase(t *testing.T) {
	src := writeSpace(t)
	for _, args := range [][]string{
		{"import"}, {"import", "--apply"}, {"import", "--help"}, {"import", src, src},
		{"import", "--apply", "--apply", src}, {"import", "-n", src}, {"import", ""},
	} {
		if code, run, _, stderr := cli(args...); code != 2 || run || !strings.Contains(stderr, "usage") {
			t.Errorf("%q: %d %v, want a usage error", args, code, run)
		}
	}
	missing := filepath.Join(t.TempDir(), "none.db")
	t.Setenv("STRATA_DB", missing)
	for _, args := range [][]string{{"import", src}, {"import", "--apply", src}} {
		if code, _, _, stderr := cli(args...); code != 1 || stderr == "" {
			t.Errorf("%q with no database: %d %q", args, code, stderr)
		}
	}
	if _, err := os.Stat(missing); err == nil {
		t.Error("import created a database")
	}
	if code, _, _, _ := cli("import", filepath.Join(src, "nope")); code != 1 {
		t.Errorf("missing source: %d, want 1", code)
	}
}

func TestImportOfASourceWithNoPagesExitsOne(t *testing.T) {
	t.Setenv("STRATA_DB", seedExportDB(t))
	empty := t.TempDir() // what an unmatched volume name mounts
	for _, args := range [][]string{{"import", empty}, {"import", "--apply", empty}} {
		code, _, out, stderr := cli(args...)
		if code != 1 || !strings.Contains(out, "no pages found") || !strings.Contains(stderr, "is the right folder or volume mounted?") {
			t.Errorf("%q: %d\n%s%s", args, code, out, stderr)
		}
	}
}

// The hand-off folder (M37) is checked before strata.db is opened, so an
// unmounted handoff volume refuses the start and touches nothing.
func TestHandoffFolderIsCheckedBeforeTheDatabase(t *testing.T) {
	dir := t.TempDir()
	dbPath := filepath.Join(dir, "strata.db")
	t.Setenv("STRATA_DB", dbPath)
	t.Setenv("STRATA_AUTH_DB", filepath.Join(dir, "auth.db"))
	for _, c := range []struct{ val, want string }{
		{"", "STRATA_HANDOFF is not set"},
		{"handoff/inbox", "absolute"},
		{filepath.Join(dir, "missing", "inbox"), "mount the handoff volume"},
	} {
		t.Setenv("STRATA_HANDOFF", c.val)
		err := run(quiet)
		if err == nil || !strings.Contains(err.Error(), c.want) {
			t.Errorf("STRATA_HANDOFF=%q: run = %v, want %q", c.val, err, c.want)
		}
		if _, err := os.Stat(dbPath); !os.IsNotExist(err) {
			t.Fatalf("STRATA_HANDOFF=%q: strata.db was opened before the check", c.val)
		}
	}
	if _, err := os.Stat(filepath.Join(dir, "missing")); !os.IsNotExist(err) {
		t.Error("stratad created the missing hand-off parent")
	}
}

func TestHandoffOffSkipsTheFolderAndAFolderIsPrepared(t *testing.T) {
	dir := t.TempDir()
	t.Setenv("STRATA_DB", filepath.Join(dir, "strata.db"))
	t.Setenv("STRATA_AUTH_DB", filepath.Join(dir, "auth.db"))
	t.Setenv("STRATA_HANDOFF", "off")
	if err := run(quiet); !errors.Is(err, errNoAccount) {
		t.Fatalf("off: run = %v, want it past the check (no account)", err)
	}
	inbox := filepath.Join(dir, "inbox")
	t.Setenv("STRATA_HANDOFF", inbox)
	if err := run(quiet); !errors.Is(err, errNoAccount) {
		t.Fatalf("folder: run = %v", err)
	}
	for _, sub := range []string{"done", "failed"} {
		if st, err := os.Stat(filepath.Join(inbox, sub)); err != nil || !st.IsDir() {
			t.Errorf("%s/ not prepared: %v", sub, err)
		}
	}
}

func TestDockerfileAndComposeShareTheHandoffVolume(t *testing.T) {
	df, err := os.ReadFile("../../Dockerfile")
	if err != nil {
		t.Fatal(err)
	}
	for _, want := range []string{"STRATA_HANDOFF=/handoff/inbox", "GTD_NOTES_INBOX=/handoff/inbox", "HANDOFF_MOUNT=/handoff", "chown gtd:gtd /data /handoff /auth"} {
		if !strings.Contains(string(df), want) {
			t.Errorf("Dockerfile lacks %q", want)
		}
	}
	// No VOLUME for /handoff: an anonymous volume would let a container run
	// without the shared one (HANDOFF_MOUNT refuses that instead).
	for _, l := range strings.Split(string(df), "\n") {
		if strings.HasPrefix(l, "VOLUME") && strings.Contains(l, "/handoff") {
			t.Errorf("Dockerfile declares /handoff a VOLUME: %q", l)
		}
	}
	cf, err := os.ReadFile("../../compose.yml")
	if err != nil {
		t.Fatal(err)
	}
	if n := strings.Count(string(cf), "- handoff:/handoff"); n != 2 {
		t.Errorf("compose.yml mounts handoff:/handoff %d times, want 2 (gtdd and strata)", n)
	}
}

func TestHandoffMountThatIsNotAMountPointIsRefusedBeforeTheDatabase(t *testing.T) {
	dir := t.TempDir()
	dbPath := filepath.Join(dir, "strata.db")
	mount := filepath.Join(dir, "handoff")
	if err := os.Mkdir(mount, 0o755); err != nil {
		t.Fatal(err)
	}
	t.Setenv("STRATA_DB", dbPath)
	t.Setenv("STRATA_AUTH_DB", filepath.Join(dir, "auth.db"))
	t.Setenv("STRATA_HANDOFF", filepath.Join(mount, "inbox"))
	t.Setenv("HANDOFF_MOUNT", mount)
	if err := run(quiet); err == nil || !strings.Contains(err.Error(), "not a mounted volume") {
		t.Fatalf("run = %v", err)
	}
	if _, err := os.Stat(dbPath); !os.IsNotExist(err) {
		t.Fatal("strata.db was opened before the mount check")
	}
	// off skips the hand-off, and with it the mount check.
	t.Setenv("STRATA_HANDOFF", "off")
	if err := run(quiet); !errors.Is(err, errNoAccount) {
		t.Fatalf("off: run = %v", err)
	}
}
