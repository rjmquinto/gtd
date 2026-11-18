package api

import (
	"encoding/json"
	"net/http"
	"testing"
	"time"
)

// M23: project templates cross the wire as the fifth sync kind. `actions` is
// a real JSON array in both directions (never a JSON string of JSON).

func tplEnvelope(id, hlc, name string, actions any) envelope {
	return envelope{Kind: "project_template", Row: map[string]any{
		"id": id, "name": name, "outcome": "Reimbursed", "note": "keep the OR",
		"actions":    actions,
		"created_at": hlc, "updated_at": hlc, "deleted_at": nil, "server_seq": 0,
	}}
}

var reimbursement = []any{
	map[string]any{"title": "Scan receipts", "status": "next_action", "delegated_to": "", "context_ids": []any{}},
	map[string]any{"title": "Wait for transaction interface", "status": "waiting_for", "delegated_to": "Finance", "context_ids": []any{}},
	map[string]any{"title": "File in system", "status": "next_action", "delegated_to": "", "context_ids": []any{}},
	map[string]any{"title": "Submit physical documents", "status": "next_action", "delegated_to": "", "context_ids": []any{}},
}

func TestSyncProjectTemplateRoundTripsWithActionsAsAnArray(t *testing.T) {
	a := newAPI(t)
	h := clientHLC(-time.Second, 0)
	out := postSync(t, a, tplEnvelope("tpl-1", h, "Work reimbursement", reimbursement))
	if n := len(out["applied"].([]any)); n != 1 {
		t.Fatalf("applied = %d, want 1: %v", n, out)
	}

	var got map[string]any
	for _, r := range changeRows(getSync(t, a, "?since=0")) {
		if r["__kind"] == "project_template" {
			got = r
		}
	}
	if got == nil {
		t.Fatal("GET /api/sync did not emit the template")
	}
	if got["name"] != "Work reimbursement" || got["outcome"] != "Reimbursed" || got["note"] != "keep the OR" {
		t.Fatalf("template = %v", got)
	}
	list, ok := got["actions"].([]any)
	if !ok || len(list) != 4 {
		t.Fatalf("actions = %#v, want a 4-element array", got["actions"])
	}
	second := list[1].(map[string]any)
	if second["title"] != "Wait for transaction interface" || second["status"] != "waiting_for" || second["delegated_to"] != "Finance" {
		t.Fatalf("actions[1] = %v", second)
	}
}

// A malformed template is that row's `invalid`, with a 200 for the batch and
// the other rows applied: never a 400 (stall mechanism 2) or a 500.
func TestPostSyncBadTemplateIsAPerRowInvalid(t *testing.T) {
	a := newAPI(t)
	h1, h2, h3 := clientHLC(-3*time.Second, 0), clientHLC(-2*time.Second, 0), clientHLC(-time.Second, 0)
	out := postSync(t, a,
		tplEnvelope("tpl-obj", h1, "T", map[string]any{"title": "not a list"}),
		tplEnvelope("tpl-num", h2, "T", []any{map[string]any{"title": 5, "status": "next_action"}}),
		tplEnvelope("tpl-ok", h3, "T", reimbursement),
	)
	if n := len(out["applied"].([]any)); n != 1 {
		t.Fatalf("applied = %d, want 1: %v", n, out)
	}
	rej := map[string]string{}
	for _, r := range out["rejected"].([]any) {
		m := r.(map[string]any)
		rej[m["id"].(string)] = m["reason"].(string)
	}
	if rej["tpl-obj"] != "invalid" || rej["tpl-num"] != "invalid" {
		t.Fatalf("rejected = %v", rej)
	}
}

// A row with no actions key (or null) is the empty list.
func TestPostSyncTemplateWithoutActionsIsTheEmptyList(t *testing.T) {
	a := newAPI(t)
	h := clientHLC(-time.Second, 0)
	rec := a.auth(t, http.MethodPost, "/api/sync", map[string]any{"changes": []any{
		map[string]any{"kind": "project_template", "row": map[string]any{
			"id": "tpl-bare", "name": "Bare", "outcome": "", "note": "",
			"created_at": h, "updated_at": h, "deleted_at": nil, "server_seq": 0,
		}},
	}})
	if rec.Code != http.StatusOK {
		t.Fatalf("status %d: %s", rec.Code, rec.Body)
	}
	var out struct {
		Applied []struct {
			Row struct {
				Actions json.RawMessage `json:"actions"`
			} `json:"row"`
		} `json:"applied"`
	}
	mustDecode(t, rec, &out)
	if len(out.Applied) != 1 || string(out.Applied[0].Row.Actions) != "[]" {
		t.Fatalf("applied = %+v", out)
	}
}
