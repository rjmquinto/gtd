package main

import (
	"errors"
	"io"
	"log/slog"
	"os"
	"path/filepath"
	"strings"
	"testing"

	"gitea.internal.joshquinto.com/josh/gtd/internal/platform/auth"
)

// runWithInbox runs the server entry point with GTD_NOTES_INBOX set to inbox
// and a throwaway database path. Every case here must fail before store.Open,
// so the database file is never created and no port is bound.
func runWithInbox(t *testing.T, inbox string) (error, string) {
	t.Helper()
	dbPath := filepath.Join(t.TempDir(), "gtd.db")
	t.Setenv("GTD_DB", dbPath)
	t.Setenv("GTD_ADDR", "127.0.0.1:0")
	t.Setenv("GTD_NOTES_INBOX", inbox)
	err := run(slog.New(slog.NewTextHandler(io.Discard, nil)))
	return err, dbPath
}

func assertRefused(t *testing.T, err error, dbPath, want string) {
	t.Helper()
	if err == nil {
		t.Fatal("run started without a usable notes inbox")
	}
	if !strings.Contains(err.Error(), want) {
		t.Errorf("error %q does not mention %q", err, want)
	}
	if _, statErr := os.Stat(dbPath); statErr == nil {
		t.Error("the database was opened before the notes inbox was checked")
	}
}

func TestNotesInboxUnsetExitsOne(t *testing.T) {
	err, db := runWithInbox(t, "")
	assertRefused(t, err, db, "GTD_NOTES_INBOX")
}

func TestNotesInboxParentMissingExitsOne(t *testing.T) {
	missing := filepath.Join(t.TempDir(), "notes")
	err, db := runWithInbox(t, filepath.Join(missing, "inbox"))
	assertRefused(t, err, db, "mount the notes volume")
	if _, statErr := os.Stat(missing); statErr == nil {
		t.Error("gtdd created the missing notes folder")
	}
}

func TestNotesInboxReadOnlyExitsOne(t *testing.T) {
	if os.Geteuid() == 0 {
		t.Skip("root ignores directory permissions")
	}
	inbox := filepath.Join(t.TempDir(), "inbox")
	if err := os.Mkdir(inbox, 0o555); err != nil {
		t.Fatal(err)
	}
	t.Cleanup(func() { os.Chmod(inbox, 0o755) })
	err, db := runWithInbox(t, inbox)
	assertRefused(t, err, db, "not writable")
}

func TestNotesInboxIsCreatedOnlyUnderAnExistingParent(t *testing.T) {
	// The create path is shared with run; exercise it directly with a parent
	// that exists, then confirm run's check accepts it by letting it proceed
	// past PrepareInbox (it then fails on the missing account, not the inbox).
	parent := t.TempDir()
	inbox := filepath.Join(parent, "inbox")
	t.Setenv("GTD_INITIAL_USER", "")
	t.Setenv("GTD_INITIAL_PASSWORD", "")
	err, _ := runWithInbox(t, inbox)
	if err == nil || strings.Contains(err.Error(), "notes") {
		t.Fatalf("run = %v, want it past the inbox check", err)
	}
	if st, statErr := os.Stat(inbox); statErr != nil || !st.IsDir() {
		t.Fatal("the inbox folder was not created under its existing parent")
	}
}

func TestHelpListsGTD_NOTES_INBOX(t *testing.T) {
	_, _, stdout, _ := cli(t, "help")
	if !strings.Contains(stdout, "GTD_NOTES_INBOX") {
		t.Fatalf("help omits GTD_NOTES_INBOX:\n%s", stdout)
	}
}

func TestDockerfileDefaultsNotesInboxOnAVolume(t *testing.T) {
	b, err := os.ReadFile("../../Dockerfile")
	if err != nil {
		t.Fatal(err)
	}
	df := string(b)
	for _, want := range []string{"GTD_NOTES_INBOX=/notes/inbox", "VOLUME /data /notes /auth", "chown gtd:gtd /data /notes /auth"} {
		if !strings.Contains(df, want) {
			t.Errorf("Dockerfile lacks %q", want)
		}
	}
	// Only /notes itself comes from the image; inbox is created by gtdd under
	// the mounted volume, so it lands in the shared space and not the layer.
	if strings.Contains(df, "/notes/inbox &&") || strings.Contains(df, "mkdir -p /notes/inbox") {
		t.Error("the image must not create /notes/inbox")
	}
}

func TestStartupWithoutAccountOrInitialCredsNamesGtdSettings(t *testing.T) {
	t.Setenv("GTD_INITIAL_USER", "")
	t.Setenv("GTD_INITIAL_PASSWORD", "")
	err, _ := runWithInbox(t, filepath.Join(t.TempDir(), "inbox"))
	if !errors.Is(err, auth.ErrNeedInitialCredentials) {
		t.Fatalf("err = %v, want ErrNeedInitialCredentials", err)
	}
	const want = "no account exists: set GTD_INITIAL_USER and GTD_INITIAL_PASSWORD to create one on first run"
	if err.Error() != want {
		t.Fatalf("message = %q, want %q", err, want)
	}
}
