package api

import (
	"encoding/json"
	"fmt"
	"net/http"
	"strings"
	"testing"
	"time"
)

// --- rig extensions for the M4 detail fields --------------------------

// touch mutates one mirror row locally (fresh HLC, enqueued) — the generic form
// of EditItemTitle / DeleteItem for the M4 write paths.
func (c *fakeClient) touch(kind, id string, mutate func(row map[string]any, ts string)) {
	k := kind + "|" + id
	row := cloneRow(c.mirror[k])
	ts := c.now()
	mutate(row, ts)
	row["updated_at"] = ts
	c.mirror[k] = row
	c.outbox[k] = ts
}

// setItemStatus mirrors the client's statusOp: completed_at follows status.
func (c *fakeClient) setItemStatus(id, status string) {
	c.touch("item", id, func(r map[string]any, ts string) {
		r["status"] = status
		if status == "done" {
			r["completed_at"] = ts
		} else {
			r["completed_at"] = nil
		}
	})
}

// promoteAction writes only the promoted row: status next_action + a new
// sort_key. The incumbent is never touched.
func (c *fakeClient) promoteAction(id string, sortKey float64) {
	c.touch("item", id, func(r map[string]any, ts string) {
		r["status"] = "next_action"
		r["completed_at"] = nil
		r["sort_key"] = sortKey
	})
}

func (c *fakeClient) createAction(id, title, projectID string, sortKey float64) {
	var pid any
	if projectID != "" {
		pid = projectID
	}
	c.create("item", map[string]any{
		"id": id, "title": title, "note": "", "status": "next_action",
		"project_id": pid, "completed_at": nil, "sort_key": sortKey,
	})
}

func (c *fakeClient) createSpawnedItem(id, title, status, sourceID string) {
	c.create("item", map[string]any{
		"id": id, "title": title, "note": "", "status": status,
		"project_id": nil, "completed_at": nil, "source_item_id": sourceID,
	})
}

func (c *fakeClient) createSpawnedProject(id, title, sourceID string) {
	c.create("project", map[string]any{
		"id": id, "title": title, "outcome": "", "status": "active",
		"completed_at": nil, "source_item_id": sourceID,
	})
}

// deleteContext tombstones the context and every live link on it, mirroring
// ContextStore.SoftDelete — the server never cascades on sync.
func (c *fakeClient) deleteContext(id string) {
	c.touch("context", id, func(r map[string]any, ts string) { r["deleted_at"] = ts })
	var linkIDs []string
	for k, r := range c.mirror {
		if strings.HasPrefix(k, "item_context|") && r["context_id"] == id && r["deleted_at"] == nil {
			linkIDs = append(linkIDs, r["id"].(string))
		}
	}
	for _, lid := range linkIDs {
		c.touch("item_context", lid, func(r map[string]any, ts string) { r["deleted_at"] = ts })
	}
}

// deleteProject tombstones the project and deletes every live child with its
// live links (M24), mirroring ProjectStore.SoftDelete and the client's
// deleteProject.
func (c *fakeClient) deleteProject(id string) {
	c.touch("project", id, func(r map[string]any, ts string) { r["deleted_at"] = ts })
	var childIDs []string
	for k, r := range c.mirror {
		if strings.HasPrefix(k, "item|") && fmt.Sprint(r["project_id"]) == id && r["deleted_at"] == nil {
			childIDs = append(childIDs, r["id"].(string))
		}
	}
	for _, cid := range childIDs {
		c.DeleteItem(cid)
	}
}

// repushEntireMirror posts every mirror row again without touching the outbox.
func (c *fakeClient) repushEntireMirror(t *testing.T) map[string]any {
	t.Helper()
	var envs []wireEnv
	for k, r := range c.mirror {
		envs = append(envs, wireEnv{Kind: strings.SplitN(k, "|", 2)[0], Row: r})
	}
	rec := c.req(http.MethodPost, "/api/sync", map[string]any{"changes": envs})
	if rec.Code != http.StatusOK {
		t.Fatalf("%s repush: %d %s", c.name, rec.Code, rec.Body)
	}
	var out map[string]any
	if err := json.Unmarshal(rec.Body.Bytes(), &out); err != nil {
		t.Fatal(err)
	}
	return out
}

// leaderOf reimplements the leader rule (ActionLess over live next_action rows
// of one project) directly against a raw mirror snapshot — a test-code twin of
// domain.LeadingNextAction, kept separate because it consumes map[string]any
// wire rows rather than []domain.Item.
func leaderOf(mirror map[string]map[string]any, projectID string) string {
	var lead map[string]any
	for k, r := range mirror {
		if !strings.HasPrefix(k, "item|") || r["deleted_at"] != nil {
			continue
		}
		if r["status"] != "next_action" || fmt.Sprint(r["project_id"]) != projectID {
			continue
		}
		if lead == nil || actionLessRow(r, lead) {
			lead = r
		}
	}
	if lead == nil {
		return ""
	}
	return lead["id"].(string)
}

func actionLessRow(a, b map[string]any) bool {
	ak, bk := a["sort_key"].(float64), b["sort_key"].(float64)
	if ak != bk {
		return ak < bk
	}
	ac, bc := a["created_at"].(string), b["created_at"].(string)
	if ac != bc {
		return ac < bc
	}
	return a["id"].(string) < b["id"].(string)
}

// assertMirrorsAgree checks A, B and the server hold the same rows, key for key.
func assertMirrorsAgree(t *testing.T, h http.Handler, tok string, clients ...*fakeClient) {
	t.Helper()
	srv := serverState(t, h, tok)
	for _, c := range clients {
		if len(c.mirror) != len(srv) {
			t.Fatalf("%s holds %d rows, server has %d", c.name, len(c.mirror), len(srv))
		}
		for k, sr := range srv {
			if !rowsEqual(sr, c.mirror[k]) {
				t.Fatalf("%s disagrees on %s: server=%v client=%v", c.name, k, sr, c.mirror[k])
			}
		}
	}
}

func reconcile(clients ...*fakeClient) {
	for i := 0; i < 3; i++ {
		for _, c := range clients {
			c.Sync()
		}
	}
}

// --- §9.4 multi-client convergence -----------------------------------

func TestTwoDevicesPromoteDifferentNextActions(t *testing.T) {
	h, tok := convergeRig(t)
	a := newFakeClient(t, h, tok, "A", "00000000000000AA", 0)
	b := newFakeClient(t, h, tok, "B", "00000000000000BB", 0)

	a.CreateProject("P", "P")
	a.createAction("X", "X", "P", 1.0)
	a.createAction("Y", "Y", "P", 2.0)
	a.Sync()
	b.Sync()

	a.GoOffline()
	b.GoOffline()
	a.promoteAction("Y", 0.0)
	b.promoteAction("X", 0.0)
	a.GoOnline()
	b.GoOnline()
	reconcile(a, b)

	srv := serverState(t, h, tok)
	if srv["item|X"]["sort_key"].(float64) != 0.0 || srv["item|Y"]["sort_key"].(float64) != 0.0 {
		t.Fatalf("both promotions must survive: X=%v Y=%v", srv["item|X"]["sort_key"], srv["item|Y"]["sort_key"])
	}
	// X was created before Y, so with equal sort_keys X leads on every party.
	want := leaderOf(srv, "P")
	if want != "X" {
		t.Fatalf("server leader = %q, want X (created-at tiebreak)", want)
	}
	if got := leaderOf(a.mirror, "P"); got != want {
		t.Fatalf("A leader = %q, server = %q", got, want)
	}
	if got := leaderOf(b.mirror, "P"); got != want {
		t.Fatalf("B leader = %q, server = %q", got, want)
	}
	assertMirrorsAgree(t, h, tok, a, b)
	if a.outboxLen() != 0 || b.outboxLen() != 0 {
		t.Fatalf("outboxes not empty: A=%d B=%d", a.outboxLen(), b.outboxLen())
	}

	// No repair write: another full round changes nothing on the server.
	before := serverState(t, h, tok)
	reconcile(a, b)
	after := serverState(t, h, tok)
	for k, r := range before {
		if fmt.Sprint(r["server_seq"]) != fmt.Sprint(after[k]["server_seq"]) {
			t.Fatalf("%s server_seq moved on a quiescent round: %v -> %v", k, r["server_seq"], after[k]["server_seq"])
		}
	}
}

func TestTwoDevicesClarifySameInboxItemDifferently(t *testing.T) {
	h, tok := convergeRig(t)
	a := newFakeClient(t, h, tok, "A", "00000000000000AA", 0)
	b := newFakeClient(t, h, tok, "B", "00000000000000BB", 0)

	a.CreateItem("S", "capture")
	a.Sync()
	b.Sync()

	a.GoOffline()
	b.GoOffline()
	a.setItemStatus("S", "someday")
	b.advanceWall(time.Minute)
	b.setItemStatus("S", "next_action")
	a.GoOnline()
	b.GoOnline()
	reconcile(a, b)

	srv := serverState(t, h, tok)
	if srv["item|S"]["status"] != "next_action" {
		t.Fatalf("later HLC must win: status = %v, want next_action", srv["item|S"]["status"])
	}
	itemRows := 0
	for k := range srv {
		if strings.HasPrefix(k, "item|") {
			itemRows++
		}
	}
	if itemRows != 1 {
		t.Fatalf("spawned a duplicate: %d item rows, want 1", itemRows)
	}
	assertMirrorsAgree(t, h, tok, a, b)
}

func TestTwoDevicesDecomposeSameInboxItem(t *testing.T) {
	h, tok := convergeRig(t)
	a := newFakeClient(t, h, tok, "A", "00000000000000AA", 0)
	b := newFakeClient(t, h, tok, "B", "00000000000000BB", 0)

	a.CreateItem("S", "doctor consult")
	a.Sync()
	b.Sync()

	a.GoOffline()
	b.GoOffline()
	a.createSpawnedItem("a1", "call clinic", "next_action", "S")
	a.createSpawnedItem("a2", "book MRI", "waiting_for", "S")
	a.setItemStatus("S", "trash")

	b.createSpawnedItem("b1", "get records", "next_action", "S")
	b.createSpawnedProject("bp1", "insurance claim", "S")
	b.setItemStatus("S", "trash")

	a.GoOnline()
	b.GoOnline()
	reconcile(a, b)

	srv := serverState(t, h, tok)
	for _, k := range []string{"item|a1", "item|a2", "item|b1", "project|bp1"} {
		if srv[k] == nil || srv[k]["deleted_at"] != nil {
			t.Fatalf("%s missing or tombstoned: %v", k, srv[k])
		}
		if srv[k]["source_item_id"] != "S" {
			t.Fatalf("%s source_item_id = %v, want S", k, srv[k]["source_item_id"])
		}
	}
	if srv["item|S"]["status"] != "trash" {
		t.Fatalf("source status = %v, want trash", srv["item|S"]["status"])
	}
	assertMirrorsAgree(t, h, tok, a, b)
}

func TestLostTombstoneOnConcurrentContextDelete(t *testing.T) {
	h, tok := convergeRig(t)
	a := newFakeClient(t, h, tok, "A", "00000000000000AA", 0)
	b := newFakeClient(t, h, tok, "B", "00000000000000BB", 0)

	a.CreateContext("ctx", "@home")
	for _, id := range []string{"i1", "i2", "i3", "i4"} {
		a.CreateItem(id, id)
	}
	a.CreateLink("l1", "i1", "ctx")
	a.CreateLink("l2", "i2", "ctx")
	a.CreateLink("l3", "i3", "ctx")
	a.Sync()
	b.Sync()

	a.GoOffline()
	b.GoOffline()
	a.deleteContext("ctx")
	b.CreateLink("l4", "i4", "ctx")
	a.GoOnline()
	b.GoOnline()
	reconcile(a, b)

	srv := serverState(t, h, tok)
	for _, l := range []string{"l1", "l2", "l3"} {
		if srv["item_context|"+l]["deleted_at"] == nil {
			t.Fatalf("%s tombstone lost", l)
		}
	}
	if srv["item_context|l4"] == nil {
		t.Fatalf("B's new link l4 is not on the server")
	}
	if srv["context|ctx"]["deleted_at"] == nil {
		t.Fatalf("@home context tombstone lost")
	}
	// Nothing hard-deleted: every row is still present on both clients.
	assertMirrorsAgree(t, h, tok, a, b)
}

func TestConcurrentProjectDeleteAndActionAdd(t *testing.T) {
	h, tok := convergeRig(t)
	a := newFakeClient(t, h, tok, "A", "00000000000000AA", 0)
	b := newFakeClient(t, h, tok, "B", "00000000000000BB", 0)

	a.CreateProject("P", "P")
	a.CreateItemInProject("c1", "C1", "P")
	a.CreateItemInProject("c2", "C2", "P")
	a.Sync()
	b.Sync()

	a.GoOffline()
	b.GoOffline()
	a.deleteProject("P")
	b.CreateItemInProject("c3", "C3", "P")
	a.GoOnline()
	b.GoOnline()
	reconcile(a, b)

	srv := serverState(t, h, tok)
	if srv["project|P"]["deleted_at"] == nil {
		t.Fatalf("P not tombstoned")
	}
	for _, c := range []string{"c1", "c2"} {
		if srv["item|"+c]["deleted_at"] == nil {
			t.Fatalf("%s not tombstoned with its project (M24)", c)
		}
	}
	if srv["item|c3"]["deleted_at"] != nil {
		t.Fatalf("c3, added offline on another device, was deleted: the server must never cascade on sync")
	}
	if fmt.Sprint(srv["item|c3"]["project_id"]) != "P" {
		t.Fatalf("c3 project_id = %v, want P (FK parent exists, tombstoned)", srv["item|c3"]["project_id"])
	}
	if a.outboxLen() != 0 || b.outboxLen() != 0 {
		t.Fatalf("outbox not drained: A=%d B=%d — a first-round missing_parent + retry must not pass silently", a.outboxLen(), b.outboxLen())
	}
	assertMirrorsAgree(t, h, tok, a, b)
}

func TestDecompositionPushedOfflineArrivesIntact(t *testing.T) {
	h, tok := convergeRig(t)
	a := newFakeClient(t, h, tok, "A", "00000000000000AA", 0)

	a.CreateItem("S", "doctor consultation")
	a.Sync()

	a.GoOffline()
	a.createSpawnedProject("p1", "referral", "S")
	a.createSpawnedProject("p2", "insurance", "S")
	a.createSpawnedItem("act1", "fill the form", "next_action", "S")
	a.setItemStatus("S", "trash")
	a.GoOnline()
	a.Sync()

	srv := serverState(t, h, tok)
	for _, k := range []string{"project|p1", "project|p2", "item|act1"} {
		if srv[k] == nil {
			t.Fatalf("%s not applied", k)
		}
		if srv[k]["source_item_id"] != "S" {
			t.Fatalf("%s source_item_id = %v, want S", k, srv[k]["source_item_id"])
		}
	}
	if srv["item|S"]["status"] != "trash" {
		t.Fatalf("source status = %v, want trash", srv["item|S"]["status"])
	}
	if a.outboxLen() != 0 {
		t.Fatalf("A outbox = %d after sync, want 0", a.outboxLen())
	}
}

func TestConcurrentCompleteAndReopen(t *testing.T) {
	h, tok := convergeRig(t)
	a := newFakeClient(t, h, tok, "A", "00000000000000AA", 0)
	b := newFakeClient(t, h, tok, "B", "00000000000000BB", 0)

	a.createAction("X", "X", "", 1.0)
	a.Sync()
	b.Sync()

	a.GoOffline()
	b.GoOffline()
	a.setItemStatus("X", "done")
	b.advanceWall(time.Minute)
	b.setItemStatus("X", "next_action")
	a.GoOnline()
	b.GoOnline()
	reconcile(a, b)

	srv := serverState(t, h, tok)
	if srv["item|X"]["status"] != "next_action" {
		t.Fatalf("status = %v, want next_action", srv["item|X"]["status"])
	}
	if srv["item|X"]["completed_at"] != nil {
		t.Fatalf("completed_at = %v, want null (reopen must clear it)", srv["item|X"]["completed_at"])
	}
	assertMirrorsAgree(t, h, tok, a, b)
	if a.get("item", "X")["completed_at"] != nil || b.get("item", "X")["completed_at"] != nil {
		t.Fatalf("a client still holds completed_at")
	}
}

func TestRepushAfterConvergenceIsNoOp(t *testing.T) {
	h, tok := convergeRig(t)
	a := newFakeClient(t, h, tok, "A", "00000000000000AA", 0)
	b := newFakeClient(t, h, tok, "B", "00000000000000BB", 0)

	a.CreateProject("P", "P")
	a.createAction("X", "X", "P", 1.0)
	a.createAction("Y", "Y", "P", 2.0)
	a.CreateContext("ctx", "@home")
	a.CreateLink("l1", "X", "ctx")
	a.Sync()
	b.Sync()
	a.promoteAction("Y", 0.0)
	a.Sync()
	b.Sync()

	before := serverState(t, h, tok)
	for _, c := range []*fakeClient{a, b} {
		out := c.repushEntireMirror(t)
		if len(out["applied"].([]any)) != 0 {
			t.Fatalf("%s repush applied %d rows, want 0", c.name, len(out["applied"].([]any)))
		}
		for _, r := range out["rejected"].([]any) {
			if reason := r.(map[string]any)["reason"]; reason != "duplicate" {
				t.Fatalf("%s repush reason %v, want duplicate", c.name, reason)
			}
		}
	}
	// Zero writes: every row keeps its server_seq and no row is added.
	after := serverState(t, h, tok)
	if len(after) != len(before) {
		t.Fatalf("row count changed on repush: %d -> %d", len(before), len(after))
	}
	for k, r := range before {
		if fmt.Sprint(r["server_seq"]) != fmt.Sprint(after[k]["server_seq"]) {
			t.Fatalf("%s server_seq moved on repush: %v -> %v", k, r["server_seq"], after[k]["server_seq"])
		}
	}
}
