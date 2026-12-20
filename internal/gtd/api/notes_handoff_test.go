package api

import (
	"context"
	"io"
	"log/slog"
	"net/http"
	"os"
	"path/filepath"
	"strconv"
	"testing"
	"time"

	"gitea.internal.joshquinto.com/josh/gtd/internal/gtd/notes"
	"gitea.internal.joshquinto.com/josh/gtd/internal/platform/auth"
	gtdweb "gitea.internal.joshquinto.com/josh/gtd/web/gtd"
)

func refEnvelope(id, status, ua string) envelope {
	return envelope{Kind: "item", Row: map[string]any{
		"id": id, "title": "Paper " + id, "note": "https://doi.org/10.1/" + id, "status": status,
		"project_id": nil, "completed_at": nil, "created_at": ua, "updated_at": ua,
		"deleted_at": nil, "server_seq": 0,
	}}
}

func TestApplyWithAnItemPokesTheExporterWithoutBlocking(t *testing.T) {
	db := openStoreAt(t, filepath.Join(t.TempDir(), "gtd.db"))
	poke := make(chan struct{}, 1)
	a := &testAPI{h: Handler(Config{
		DB: db, Auth: testAuthStore(t), Limiter: auth.NewLimiter(), WebFS: gtdweb.FS(),
		Commit: "test", NotesPoke: poke,
	})}
	rec := a.do(t, http.MethodPost, "/api/auth/login", "",
		map[string]string{"username": "me", "password": "correct horse", "device_name": "rig"})
	var out map[string]string
	mustDecode(t, rec, &out)
	a.token = out["token"]

	// A context-only batch applies no item: no poke.
	postSync(t, a, envelope{Kind: "context", Row: map[string]any{
		"id": "c1", "name": "@c", "created_at": clientHLC(0, 0), "updated_at": clientHLC(0, 0),
		"deleted_at": nil, "server_seq": 0,
	}})
	select {
	case <-poke:
		t.Fatal("a batch with no item poked the exporter")
	default:
	}

	// Two item batches with nobody draining: the second must not block.
	done := make(chan struct{})
	go func() {
		postSync(t, a, refEnvelope("r1", "reference", clientHLC(0, 1)))
		postSync(t, a, refEnvelope("r2", "reference", clientHLC(0, 2)))
		close(done)
	}()
	select {
	case <-done:
	case <-time.After(5 * time.Second):
		t.Fatal("POST /api/sync blocked on an undrained poke")
	}
	select {
	case <-poke:
	default:
		t.Fatal("an applied item did not poke the exporter")
	}
}

func TestHandedOffReferenceArrivesAsATombstoneOnPull(t *testing.T) {
	db := openStoreAt(t, filepath.Join(t.TempDir(), "gtd.db"))
	a := serverOn(t, db)
	// Filed by a client three minutes ago; the settle delay still runs from
	// when gtdd first sees it.
	ua := clientHLC(-3*time.Minute, 0)
	postSync(t, a, refEnvelope("r1", "reference", ua))
	cursor := int64(getSync(t, a, "?since=0")["cursor"].(float64))

	dir := filepath.Join(t.TempDir(), "inbox")
	if err := notes.PrepareInbox(dir); err != nil {
		t.Fatal(err)
	}
	clock := time.Now()
	ex := notes.New(db, dir, slog.New(slog.NewTextHandler(io.Discard, nil)),
		notes.WithNow(func() time.Time { return clock }))
	if n, err := ex.RunOnce(context.Background()); err != nil || n != 0 {
		t.Fatalf("first sight: RunOnce = %d, %v", n, err)
	}
	clock = clock.Add(notes.SettleDelay)
	if n, err := ex.RunOnce(context.Background()); err != nil || n != 1 {
		t.Fatalf("RunOnce = %d, %v", n, err)
	}
	if es, _ := os.ReadDir(dir); len(es) != 1 {
		t.Fatalf("inbox holds %d files, want 1", len(es))
	}

	rows := changeRows(getSync(t, a, "?since="+strconv.FormatInt(cursor, 10)))
	if len(rows) != 1 || rows[0]["id"] != "r1" || rows[0]["deleted_at"] == nil {
		t.Fatalf("pull after the hand-off = %v, want the r1 tombstone", rows)
	}
	if rows[0]["status"] != "reference" {
		t.Errorf("tombstone status %v: the hand-off must not rewrite the row's status", rows[0]["status"])
	}
}
