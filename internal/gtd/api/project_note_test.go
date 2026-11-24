package api

import (
	"net/http"
	"testing"
)

// --- M20: projects.note on the REST and sync surfaces ----------------------

func TestProjectNoteRoundTripsThroughRest(t *testing.T) {
	a := newAPI(t)
	rec := a.auth(t, http.MethodPost, "/api/projects", map[string]any{
		"title": "Party", "note": "budget ~20k",
	})
	if rec.Code != http.StatusCreated {
		t.Fatalf("create: %d %s", rec.Code, rec.Body)
	}
	var dto map[string]any
	mustDecode(t, rec, &dto)
	if dto["note"] != "budget ~20k" {
		t.Fatalf("created note = %v", dto["note"])
	}
	id := dto["id"].(string)

	rec = a.auth(t, http.MethodPatch, "/api/projects/"+id, map[string]any{"title": "Party 2"})
	if rec.Code != http.StatusOK {
		t.Fatalf("patch title: %d %s", rec.Code, rec.Body)
	}
	mustDecode(t, rec, &dto)
	if dto["note"] != "budget ~20k" {
		t.Fatalf("a PATCH without note changed it: %v", dto["note"])
	}

	rec = a.auth(t, http.MethodPatch, "/api/projects/"+id, map[string]any{"note": "near Tagaytay"})
	if rec.Code != http.StatusOK {
		t.Fatalf("patch note: %d %s", rec.Code, rec.Body)
	}
	mustDecode(t, rec, &dto)
	if dto["note"] != "near Tagaytay" {
		t.Fatalf("patched note = %v", dto["note"])
	}

	rec = a.auth(t, http.MethodPatch, "/api/projects/"+id, map[string]any{"note": 5})
	if rec.Code != http.StatusBadRequest {
		t.Fatalf("non-string note: %d, want 400", rec.Code)
	}
}

func TestProjectNoteOverlongIs422(t *testing.T) {
	a := newAPI(t)
	long := make([]byte, 100001)
	for i := range long {
		long[i] = 'p'
	}
	rec := a.auth(t, http.MethodPost, "/api/projects", map[string]any{"title": "P", "note": string(long)})
	if rec.Code != http.StatusUnprocessableEntity {
		t.Fatalf("overlong note: %d, want 422", rec.Code)
	}
}

// The accepted cost of whole-row LWW, stated executably: a pre-M20 client
// that pushes a project row it holds omits the note key, Go decodes "", and
// the description is wiped. The mitigation is the runbook's relaunch step.
func TestConvergeAStaleClientWipesProjectNote(t *testing.T) {
	h, tok := convergeRig(t)
	a := newFakeClient(t, h, tok, "A", "00000000000000AA", 0)
	b := newFakeClient(t, h, tok, "B", "00000000000000BB", 0)

	a.create("project", map[string]any{
		"id": "P", "title": "Party", "outcome": "", "note": "budget ~20k",
		"status": "active", "source_item_id": nil, "completed_at": nil,
	})
	a.Sync()
	b.Sync()
	if b.get("project", "P")["note"] != "budget ~20k" {
		t.Fatalf("B note = %v, want the description", b.get("project", "P")["note"])
	}
	b.advanceWall(minute)

	ts := b.now()
	row := cloneRow(b.mirror["project|P"])
	row["title"] = "Party (edited on the old build)"
	row["updated_at"] = ts
	delete(row, "note")
	b.mirror["project|P"] = row
	b.outbox["project|P"] = ts
	b.Push()

	if r := b.rejectionFor("project", "P"); r != "" {
		t.Fatalf("B's push was rejected: %q", r)
	}
	srv := serverState(t, h, tok)
	if srv["project|P"]["note"] != "" {
		t.Fatalf("note = %v, want '' (the stale client never sent the key)", srv["project|P"]["note"])
	}

	a.Sync()
	b.Sync()
	assertMirrorsAgree(t, h, tok, a, b)
	assertOutboxesEmpty(t, a, b)
}
