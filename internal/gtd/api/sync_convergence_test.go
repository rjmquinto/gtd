package api

import (
	"bytes"
	"encoding/json"
	"fmt"
	"io"
	"net/http"
	"net/http/httptest"
	"sort"
	"strings"
	"sync"
	"testing"
	"time"

	"gitea.internal.joshquinto.com/josh/gtd/internal/gtd/domain"
	"gitea.internal.joshquinto.com/josh/gtd/internal/platform/hlc"
	"gitea.internal.joshquinto.com/josh/gtd/internal/platform/ids"
)

// --- fake wall ----------------------------------------------------------

type advWall struct {
	mu sync.Mutex
	t  time.Time
}

func (w *advWall) now() time.Time      { w.mu.Lock(); defer w.mu.Unlock(); return w.t }
func (w *advWall) add(d time.Duration) { w.mu.Lock(); w.t = w.t.Add(d); w.mu.Unlock() }
func (w *advWall) set(t time.Time)     { w.mu.Lock(); w.t = t; w.mu.Unlock() }

// --- fakeClient: implements the same client rules as web/ --------------

type fakeClient struct {
	t      *testing.T
	name   string
	wall   *advWall
	clock  *hlc.Clock
	h      http.Handler
	token  string
	online bool

	clockBlocked bool
	cursor       int64
	pullLimit    int

	mirror map[string]map[string]any // key "kind|id" -> full sync row
	outbox map[string]string         // key -> updated_at recorded at push-enqueue time

	// lastRejections records the reasons from the most recent Push, keyed
	// "kind|id". Push already parsed them; it just discarded them.
	lastRejections map[string]string
}

// rejectionFor returns the reason the server gave for rejecting (kind, id) on
// the last Push, or "" if it was not rejected.
func (c *fakeClient) rejectionFor(kind, id string) string {
	return c.lastRejections[kind+"|"+id]
}

func newFakeClient(t *testing.T, h http.Handler, token, name, node string, wallOffset time.Duration) *fakeClient {
	w := &advWall{t: time.Now().Add(wallOffset)}
	return &fakeClient{
		t: t, name: name, wall: w,
		clock:  hlc.NewClock(node, hlc.WithWall(w.now)),
		h:      h,
		token:  token,
		online: true,
		mirror: map[string]map[string]any{},
		outbox: map[string]string{},
	}
}

func (c *fakeClient) now() string { return c.clock.Now().String() }

func (c *fakeClient) req(method, path string, body any) *httptest.ResponseRecorder {
	c.t.Helper()
	var r io.Reader
	if body != nil {
		b, err := json.Marshal(body)
		if err != nil {
			c.t.Fatal(err)
		}
		r = bytes.NewReader(b)
	}
	req := httptest.NewRequest(method, path, r)
	req.Header.Set("Authorization", "Bearer "+c.token)
	rec := httptest.NewRecorder()
	c.h.ServeHTTP(rec, req)
	return rec
}

func (c *fakeClient) GoOffline()                  { c.online = false }
func (c *fakeClient) GoOnline()                   { c.online = true }
func (c *fakeClient) advanceWall(d time.Duration) { c.wall.add(d) }

// --- local writes (mutate path) --------------------------------------

func (c *fakeClient) create(kind string, row map[string]any) {
	ts := c.now()
	row["created_at"] = ts
	row["updated_at"] = ts
	row["deleted_at"] = nil
	row["server_seq"] = float64(0)
	// The mirror stores the whole wire object, so a client always carries every
	// column the server knows — the M4 detail fields included.
	switch kind {
	case "item":
		if _, ok := row["delegated_to"]; !ok {
			row["delegated_to"] = ""
		}
		if _, ok := row["sort_key"]; !ok {
			row["sort_key"] = float64(0)
		}
		if _, ok := row["source_item_id"]; !ok {
			row["source_item_id"] = nil
		}
		for _, k := range []string{"defer_date", "rrule", "series_id", "occurrence_date"} {
			if _, ok := row[k]; !ok {
				row[k] = nil
			}
		}
	case "project":
		if _, ok := row["source_item_id"]; !ok {
			row["source_item_id"] = nil
		}
	}
	k := kind + "|" + row["id"].(string)
	c.mirror[k] = row
	c.outbox[k] = ts
}

func (c *fakeClient) CreateItem(id, title string) {
	c.create("item", map[string]any{
		"id": id, "title": title, "note": "", "status": "inbox",
		"project_id": nil, "completed_at": nil,
	})
}

func (c *fakeClient) CreateItemInProject(id, title, projectID string) {
	c.create("item", map[string]any{
		"id": id, "title": title, "note": "", "status": "inbox",
		"project_id": projectID, "completed_at": nil,
	})
}

func (c *fakeClient) CreateProject(id, title string) {
	c.create("project", map[string]any{
		"id": id, "title": title, "outcome": "", "status": "active", "completed_at": nil,
	})
}

func (c *fakeClient) CreateContext(id, name string) {
	c.create("context", map[string]any{"id": id, "name": name})
}

func (c *fakeClient) CreateLink(id, itemID, contextID string) {
	c.create("item_context", map[string]any{
		"id": id, "item_id": itemID, "context_id": contextID,
	})
}

func (c *fakeClient) EditItemTitle(id, title string) {
	k := "item|" + id
	row := cloneRow(c.mirror[k])
	row["title"] = title
	ts := c.now()
	row["updated_at"] = ts
	c.mirror[k] = row
	c.outbox[k] = ts
}

func (c *fakeClient) DeleteItem(id string) {
	ik := "item|" + id
	ts := c.now()
	row := cloneRow(c.mirror[ik])
	row["deleted_at"] = ts
	row["updated_at"] = ts
	c.mirror[ik] = row
	c.outbox[ik] = ts
	// Cascade to this device's live links, locally, in the same "transaction".
	for k, r := range c.mirror {
		if strings.HasPrefix(k, "item_context|") && r["item_id"] == id && r["deleted_at"] == nil {
			ts2 := c.now()
			lr := cloneRow(r)
			lr["deleted_at"] = ts2
			lr["updated_at"] = ts2
			c.mirror[k] = lr
			c.outbox[k] = ts2
		}
	}
}

func cloneRow(in map[string]any) map[string]any {
	out := make(map[string]any, len(in))
	for k, v := range in {
		out[k] = v
	}
	return out
}

// --- sync loop --------------------------------------------------------

type wireEnv struct {
	Kind string         `json:"kind"`
	Row  map[string]any `json:"row"`
}

func (c *fakeClient) absorb(stamp string) {
	if h, err := hlc.ParseHLC(stamp); err == nil {
		_, _ = c.clock.Update(h) // a server ahead only warns the client; keep working
	}
}

// Push posts the outbox (reading the current mirror), then compares-and-clears.
// A losing local edit is adopted, never re-stamped.
func (c *fakeClient) Push() {
	if !c.online || c.clockBlocked || len(c.outbox) == 0 {
		return
	}
	keys := sortedKeys(c.outbox)
	recorded := map[string]string{}
	var envs []wireEnv
	for _, k := range keys {
		kind := strings.SplitN(k, "|", 2)[0]
		envs = append(envs, wireEnv{Kind: kind, Row: c.mirror[k]})
		recorded[k] = c.outbox[k]
	}

	rec := c.req(http.MethodPost, "/api/sync", map[string]any{"changes": envs})
	if rec.Code != http.StatusOK {
		c.t.Fatalf("%s Push: status %d %s", c.name, rec.Code, rec.Body)
	}
	var resp struct {
		Applied  []wireEnv `json:"applied"`
		Rejected []struct {
			Kind, ID, Reason string
			Row              map[string]any `json:"row"`
		} `json:"rejected"`
		ServerHLC string `json:"server_hlc"`
	}
	if err := json.Unmarshal(rec.Body.Bytes(), &resp); err != nil {
		c.t.Fatal(err)
	}
	c.absorb(resp.ServerHLC)

	for _, e := range resp.Applied {
		k := e.Kind + "|" + e.Row["id"].(string)
		stillMatches := c.mirror[k] != nil && c.mirror[k]["updated_at"] == recorded[k]
		c.mirror[k] = e.Row // adopt authoritative row (server_seq)
		if stillMatches {
			delete(c.outbox, k)
		}
	}
	c.lastRejections = map[string]string{}
	for _, r := range resp.Rejected {
		k := r.Kind + "|" + r.ID
		c.lastRejections[k] = r.Reason
		switch r.Reason {
		case "stale", "duplicate":
			if r.Row != nil {
				c.mirror[k] = r.Row // adopt the winner
			}
			delete(c.outbox, k) // never re-stamp a losing local edit
		case "clock_drift":
			c.clockBlocked = true // block pushes; pull keeps running
		case "missing_parent":
			// keep the entry; retry next cycle
		default: // invalid
			// keep the entry
		}
	}
}

// Pull fetches from the cursor to the end, applying rows without ever enqueuing.
func (c *fakeClient) Pull() {
	if !c.online {
		return
	}
	for {
		if !c.pullPage() {
			break
		}
	}
}

// pullPage fetches exactly one page; returns true if there is more to fetch.
func (c *fakeClient) pullPage() bool {
	if !c.online {
		return false
	}
	limit := c.pullLimit
	if limit == 0 {
		limit = 500
	}
	rec := c.req(http.MethodGet, fmt.Sprintf("/api/sync?since=%d&limit=%d", c.cursor, limit), nil)
	if rec.Code != http.StatusOK {
		c.t.Fatalf("%s Pull: status %d %s", c.name, rec.Code, rec.Body)
	}
	var resp struct {
		Changes []struct {
			Kind string         `json:"kind"`
			Row  map[string]any `json:"row"`
		} `json:"changes"`
		Cursor    int64  `json:"cursor"`
		HasMore   bool   `json:"has_more"`
		Reset     bool   `json:"reset"`
		ServerHLC string `json:"server_hlc"`
	}
	if err := json.Unmarshal(rec.Body.Bytes(), &resp); err != nil {
		c.t.Fatal(err)
	}
	c.absorb(resp.ServerHLC)
	if resp.Reset {
		c.cursor = 0
		return true
	}
	for _, ch := range resp.Changes {
		c.applyRemote(ch.Kind, ch.Row)
	}
	c.cursor = resp.Cursor
	return resp.HasMore
}

func (c *fakeClient) applyRemote(kind string, row map[string]any) {
	k := kind + "|" + row["id"].(string)
	if local, ok := c.mirror[k]; ok {
		if local["updated_at"].(string) > row["updated_at"].(string) {
			return // strictly-newer local edit: keep it, its outbox entry will push
		}
	}
	c.mirror[k] = row
	delete(c.outbox, k) // a pull only ever deletes a superseded entry
}

func (c *fakeClient) Sync() {
	c.Push()
	c.Pull()
}

// PushDroppingResponse posts the batch but discards the response entirely and
// leaves the outbox untouched — a crash between server commit and local clear.
func (c *fakeClient) PushDroppingResponse() {
	if !c.online || len(c.outbox) == 0 {
		return
	}
	var envs []wireEnv
	for _, k := range sortedKeys(c.outbox) {
		envs = append(envs, wireEnv{Kind: strings.SplitN(k, "|", 2)[0], Row: c.mirror[k]})
	}
	rec := c.req(http.MethodPost, "/api/sync", map[string]any{"changes": envs})
	if rec.Code != http.StatusOK {
		c.t.Fatalf("%s PushDroppingResponse: status %d %s", c.name, rec.Code, rec.Body)
	}
}

// --- inspection -------------------------------------------------------

func (c *fakeClient) get(kind, id string) map[string]any { return c.mirror[kind+"|"+id] }

func (c *fakeClient) liveItemTitles() map[string]string {
	out := map[string]string{}
	for k, r := range c.mirror {
		if strings.HasPrefix(k, "item|") && r["deleted_at"] == nil {
			out[r["id"].(string)] = r["title"].(string)
		}
	}
	return out
}

func (c *fakeClient) outboxLen() int { return len(c.outbox) }

func sortedKeys(m map[string]string) []string {
	ks := make([]string, 0, len(m))
	for k := range m {
		ks = append(ks, k)
	}
	sort.Strings(ks)
	return ks
}

// --- shared rig ------------------------------------------------------

func convergeRig(t *testing.T) (http.Handler, string) {
	a := newAPI(t)
	return a.h, a.token
}

// serverState pulls the whole feed with a throwaway client and returns rows
// keyed "kind|id".
func serverState(t *testing.T, h http.Handler, token string) map[string]map[string]any {
	c := newFakeClient(t, h, token, "inspector", "0000000000000FFF", 0)
	c.Pull()
	return c.mirror
}

func rowsEqual(a, b map[string]any) bool {
	if a == nil || b == nil {
		return a == nil && b == nil
	}
	fields := []string{"id", "updated_at", "server_seq"}
	for _, f := range fields {
		if fmt.Sprint(a[f]) != fmt.Sprint(b[f]) {
			return false
		}
	}
	return fmt.Sprint(a["deleted_at"]) == fmt.Sprint(b["deleted_at"])
}

func assertConverged(t *testing.T, key string, parties ...map[string]any) {
	t.Helper()
	for i := 1; i < len(parties); i++ {
		if !rowsEqual(parties[0], parties[i]) {
			t.Fatalf("%s did not converge: %v vs %v", key, parties[0], parties[i])
		}
	}
}

// --- D1..D16 ---------------------------------------------------------

func TestConvergeConcurrentEditsSameItem(t *testing.T) {
	run := func(t *testing.T, aFirst bool) {
		h, tok := convergeRig(t)
		a := newFakeClient(t, h, tok, "A", "00000000000000AA", 0)
		b := newFakeClient(t, h, tok, "B", "00000000000000BB", 0)

		a.CreateItem("X", "orig")
		a.Sync()
		b.Sync()

		a.GoOffline()
		b.GoOffline()
		a.EditItemTitle("X", "A-title")
		aHLC := a.get("item", "X")["updated_at"].(string)
		b.advanceWall(time.Second)
		b.EditItemTitle("X", "B-title")
		bHLC := b.get("item", "X")["updated_at"].(string)
		if !(bHLC > aHLC) {
			t.Fatalf("test setup: b %q not > a %q", bHLC, aHLC)
		}
		a.GoOnline()
		b.GoOnline()

		order := []*fakeClient{a, b, a}
		if !aFirst {
			order = []*fakeClient{b, a, b}
		}
		for _, c := range order {
			c.Sync()
		}
		// one more full round so the loser converges
		a.Sync()
		b.Sync()

		srv := serverState(t, h, tok)["item|X"]
		if srv["title"] != "B-title" || srv["updated_at"] != bHLC {
			t.Fatalf("server row = %v, want B-title @ %q", srv, bHLC)
		}
		assertConverged(t, "item|X", srv, a.get("item", "X"), b.get("item", "X"))
		if a.get("item", "X")["title"] != "B-title" || b.get("item", "X")["title"] != "B-title" {
			t.Fatalf("clients not on B-title: A=%v B=%v", a.get("item", "X")["title"], b.get("item", "X")["title"])
		}
		if a.outboxLen() != 0 || b.outboxLen() != 0 {
			t.Fatalf("outboxes not empty: A=%d B=%d", a.outboxLen(), b.outboxLen())
		}
	}
	t.Run("A syncs first", func(t *testing.T) { run(t, true) })
	t.Run("B syncs first", func(t *testing.T) { run(t, false) })
}

func TestConvergeTieBrokenByNodeID(t *testing.T) {
	run := func(t *testing.T, aFirst bool) {
		h, tok := convergeRig(t)
		a := newFakeClient(t, h, tok, "A", "00000000000000AA", time.Minute)
		b := newFakeClient(t, h, tok, "B", "00000000000000BB", time.Minute)

		a.CreateItem("X", "orig")
		a.Sync()
		b.Sync()

		a.GoOffline()
		b.GoOffline()
		// Pin both walls to one shared instant, comfortably ahead of every
		// prior Now() and of the server clock: both edits then land at {P,0}.
		tie := time.Now().Add(4 * time.Minute)
		a.wall.set(tie)
		b.wall.set(tie)
		a.EditItemTitle("X", "A-title")
		b.EditItemTitle("X", "B-title")
		ah := a.get("item", "X")["updated_at"].(string)
		bh := b.get("item", "X")["updated_at"].(string)
		if ah[:17] != bh[:17] {
			t.Fatalf("physical/logical differ: %q vs %q", ah, bh)
		}
		a.GoOnline()
		b.GoOnline()

		order := []*fakeClient{a, b, a, b}
		if !aFirst {
			order = []*fakeClient{b, a, b, a}
		}
		for _, c := range order {
			c.Sync()
		}

		// Lexically greater node id wins: B ("...BB") > A ("...AA").
		srv := serverState(t, h, tok)["item|X"]
		if srv["title"] != "B-title" {
			t.Fatalf("winner = %v, want B-title (greater node id)", srv["title"])
		}
		assertConverged(t, "item|X", srv, a.get("item", "X"), b.get("item", "X"))
	}
	t.Run("A first", func(t *testing.T) { run(t, true) })
	t.Run("B first", func(t *testing.T) { run(t, false) })
}

func TestConvergeDeleteBeatsEdit(t *testing.T) {
	run := func(t *testing.T, aFirst bool) {
		h, tok := convergeRig(t)
		a := newFakeClient(t, h, tok, "A", "00000000000000AA", 0)
		b := newFakeClient(t, h, tok, "B", "00000000000000BB", 0)

		a.CreateItem("X", "orig")
		a.Sync()
		b.Sync()

		a.GoOffline()
		b.GoOffline()
		b.EditItemTitle("X", "B-edit")
		a.advanceWall(2 * time.Minute)
		a.DeleteItem("X")
		if !(a.get("item", "X")["updated_at"].(string) > b.get("item", "X")["updated_at"].(string)) {
			t.Fatal("setup: delete HLC not > edit HLC")
		}
		a.GoOnline()
		b.GoOnline()

		order := []*fakeClient{a, b}
		if !aFirst {
			order = []*fakeClient{b, a}
		}
		for i := 0; i < 2; i++ {
			for _, c := range order {
				c.Sync()
			}
		}

		srv := serverState(t, h, tok)["item|X"]
		if srv["deleted_at"] == nil {
			t.Fatalf("server row for X not tombstoned: %v", srv)
		}
		if a.get("item", "X")["deleted_at"] == nil {
			t.Fatal("A mirror X not tombstoned")
		}
		if b.get("item", "X")["deleted_at"] == nil {
			t.Fatal("B mirror X not tombstoned (B must adopt the tombstone)")
		}
		if b.outboxLen() != 0 {
			t.Fatalf("B outbox not empty: %d (B kept retrying its lost edit)", b.outboxLen())
		}
		rec := httptest.NewRequest(http.MethodGet, "/api/items", nil)
		rec.Header.Set("Authorization", "Bearer "+tok)
		w := httptest.NewRecorder()
		h.ServeHTTP(w, rec)
		var items []map[string]any
		json.Unmarshal(w.Body.Bytes(), &items)
		for _, it := range items {
			if it["id"] == "X" {
				t.Fatal("GET /api/items still lists X")
			}
		}
	}
	t.Run("A first", func(t *testing.T) { run(t, true) })
	t.Run("B first", func(t *testing.T) { run(t, false) })
}

func TestConvergeEditBeatsDelete(t *testing.T) {
	h, tok := convergeRig(t)
	a := newFakeClient(t, h, tok, "A", "00000000000000AA", 0)
	b := newFakeClient(t, h, tok, "B", "00000000000000BB", 0)

	a.CreateItem("X", "orig")
	a.Sync()
	b.Sync()

	a.GoOffline()
	b.GoOffline()
	a.DeleteItem("X")
	b.advanceWall(2 * time.Minute)
	b.EditItemTitle("X", "B-edit")
	a.GoOnline()
	b.GoOnline()

	for i := 0; i < 2; i++ {
		a.Sync()
		b.Sync()
	}

	srv := serverState(t, h, tok)["item|X"]
	if srv["deleted_at"] != nil {
		t.Fatalf("X should be live: %v", srv)
	}
	if srv["title"] != "B-edit" {
		t.Fatalf("title = %v, want B-edit", srv["title"])
	}
	assertConverged(t, "item|X", srv, a.get("item", "X"), b.get("item", "X"))
	if a.get("item", "X")["deleted_at"] != nil || b.get("item", "X")["deleted_at"] != nil {
		t.Fatal("a client still holds a tombstone for a resurrected row")
	}
}

func TestNoLostTombstone(t *testing.T) {
	t.Run("a: silent B never made an edit", func(t *testing.T) {
		h, tok := convergeRig(t)
		a := newFakeClient(t, h, tok, "A", "00000000000000AA", 0)
		b := newFakeClient(t, h, tok, "B", "00000000000000BB", 0)

		a.CreateItem("X", "orig")
		a.Sync()
		b.Sync()
		if b.get("item", "X") == nil {
			t.Fatal("B did not receive X")
		}
		b.GoOffline()
		a.advanceWall(time.Minute)
		a.DeleteItem("X")
		a.Sync()

		b.GoOnline()
		b.Sync()
		if b.get("item", "X")["deleted_at"] == nil {
			t.Fatal("B did not receive the tombstone")
		}
		// A syncs again: must not resurrect.
		a.Sync()
		if serverState(t, h, tok)["item|X"]["deleted_at"] == nil {
			t.Fatal("X resurrected on the server")
		}
	})

	t.Run("b: B made a stale edit then adopts the tombstone", func(t *testing.T) {
		h, tok := convergeRig(t)
		a := newFakeClient(t, h, tok, "A", "00000000000000AA", 0)
		b := newFakeClient(t, h, tok, "B", "00000000000000BB", 0)

		a.CreateItem("X", "orig")
		a.Sync()
		b.Sync()

		b.GoOffline()
		b.EditItemTitle("X", "B-stale")
		a.advanceWall(2 * time.Minute)
		a.DeleteItem("X")
		a.Sync()

		b.GoOnline()
		b.Sync()
		if b.get("item", "X")["deleted_at"] == nil {
			t.Fatal("B did not adopt the authoritative tombstone")
		}
		if b.outboxLen() != 0 {
			t.Fatalf("B outbox = %d, want 0", b.outboxLen())
		}
		a.Sync()
		b.Sync()
		if serverState(t, h, tok)["item|X"]["deleted_at"] == nil {
			t.Fatal("X resurrected after a later sync")
		}
	})
}

func TestFreshClientFullPull(t *testing.T) {
	h, tok := convergeRig(t)
	a := newFakeClient(t, h, tok, "A", "00000000000000AA", 0)

	for i := 0; i < 3; i++ {
		a.CreateProject(fmt.Sprintf("p%d", i), fmt.Sprintf("P%d", i))
	}
	for i := 0; i < 10; i++ {
		if i < 4 {
			a.CreateItemInProject(fmt.Sprintf("i%d", i), fmt.Sprintf("I%d", i), fmt.Sprintf("p%d", i%3))
		} else {
			a.CreateItem(fmt.Sprintf("i%d", i), fmt.Sprintf("I%d", i))
		}
	}
	for i := 0; i < 4; i++ {
		a.CreateContext(fmt.Sprintf("c%d", i), fmt.Sprintf("@c%d", i))
	}
	for i := 0; i < 6; i++ {
		a.CreateLink(fmt.Sprintf("l%d", i), fmt.Sprintf("i%d", i), fmt.Sprintf("c%d", i%4))
	}
	a.Sync()
	a.advanceWall(time.Minute)
	a.DeleteItem("i8")
	a.DeleteItem("i9")
	// delete a context by pushing a tombstone through the mutate path
	c0 := cloneRow(a.mirror["context|c0"])
	ts := a.now()
	c0["deleted_at"] = ts
	c0["updated_at"] = ts
	a.mirror["context|c0"] = c0
	a.outbox["context|c0"] = ts
	a.Sync()

	c := newFakeClient(t, h, tok, "C", "00000000000000CC", 0)
	c.Pull()

	if len(c.mirror) != len(a.mirror) {
		t.Fatalf("C has %d rows, A has %d", len(c.mirror), len(a.mirror))
	}
	tombstones := 0
	for k, ar := range a.mirror {
		cr := c.mirror[k]
		if cr == nil {
			t.Fatalf("C missing %s", k)
		}
		if !rowsEqual(ar, cr) {
			t.Fatalf("%s differs: A=%v C=%v", k, ar, cr)
		}
		if ar["deleted_at"] != nil {
			tombstones++
		}
	}
	if tombstones != 3 {
		t.Fatalf("expected 3 tombstones mirrored, got %d", tombstones)
	}
	srvMax := int64(0)
	for _, r := range c.mirror {
		if s := int64(r["server_seq"].(float64)); s > srvMax {
			srvMax = s
		}
	}
	if c.cursor != srvMax {
		t.Fatalf("C cursor = %d, want server max seq %d", c.cursor, srvMax)
	}
	if c.outboxLen() != 0 {
		t.Fatalf("C outbox = %d, want 0 (a pull never enqueues)", c.outboxLen())
	}
}

func TestPushCrashBeforeClearingOutboxRePushes(t *testing.T) {
	h, tok := convergeRig(t)
	a := newFakeClient(t, h, tok, "A", "00000000000000AA", 0)

	a.GoOffline()
	for i := 0; i < 5; i++ {
		a.CreateItem(fmt.Sprintf("i%d", i), fmt.Sprintf("I%d", i))
	}
	a.GoOnline()

	a.PushDroppingResponse() // server applied; client "crashed" before clearing

	firstSeqs := map[string]any{}
	for k, r := range serverState(t, h, tok) {
		firstSeqs[k] = r["server_seq"]
	}
	if len(firstSeqs) != 5 {
		t.Fatalf("server has %d rows after first push, want 5", len(firstSeqs))
	}

	// "restart": outbox still full, mirror intact. Push again.
	rec := a.req(http.MethodPost, "/api/sync", func() any {
		var envs []wireEnv
		for _, k := range sortedKeys(a.outbox) {
			envs = append(envs, wireEnv{Kind: "item", Row: a.mirror[k]})
		}
		return map[string]any{"changes": envs}
	}())
	var resp struct {
		Applied  []wireEnv                 `json:"applied"`
		Rejected []struct{ Reason string } `json:"rejected"`
	}
	json.Unmarshal(rec.Body.Bytes(), &resp)
	if len(resp.Applied) != 0 || len(resp.Rejected) != 5 {
		t.Fatalf("re-push: applied=%d rejected=%d, want 0/5", len(resp.Applied), len(resp.Rejected))
	}
	for _, r := range resp.Rejected {
		if r.Reason != "duplicate" {
			t.Fatalf("re-push reason = %q, want duplicate", r.Reason)
		}
	}
	// now do a proper sync to clear the outbox
	a.Sync()
	if a.outboxLen() != 0 {
		t.Fatalf("A outbox = %d after a clean sync, want 0", a.outboxLen())
	}

	after := serverState(t, h, tok)
	if len(after) != 5 {
		t.Fatalf("server has %d rows, want 5 (no duplicates)", len(after))
	}
	for k, r := range after {
		if fmt.Sprint(r["server_seq"]) != fmt.Sprint(firstSeqs[k]) {
			t.Fatalf("%s server_seq changed on re-push: %v -> %v", k, firstSeqs[k], r["server_seq"])
		}
	}
	c := newFakeClient(t, h, tok, "C", "00000000000000CC", 0)
	c.Pull()
	if n := len(c.mirror); n != 5 {
		t.Fatalf("fresh client sees %d items, want 5", n)
	}
}

func TestPushCrashBeforeServerCommit(t *testing.T) {
	h, tok := convergeRig(t)
	a := newFakeClient(t, h, tok, "A", "00000000000000AA", 0)

	a.GoOffline()
	for i := 0; i < 5; i++ {
		a.CreateItem(fmt.Sprintf("i%d", i), fmt.Sprintf("I%d", i))
	}
	// transport error before the request is sent == still offline, no request.
	a.Push()

	if len(serverState(t, h, tok)) != 0 {
		t.Fatal("server holds rows despite the request never being sent")
	}
	if a.outboxLen() != 5 {
		t.Fatalf("A outbox = %d, want 5", a.outboxLen())
	}

	a.GoOnline()
	a.Sync()
	if a.outboxLen() != 0 {
		t.Fatalf("A outbox = %d after sync, want 0", a.outboxLen())
	}
	if n := len(serverState(t, h, tok)); n != 5 {
		t.Fatalf("server has %d rows, want exactly 5", n)
	}
}

func TestConvergeClockSkewFiveMinutes(t *testing.T) {
	h, tok := convergeRig(t)
	a := newFakeClient(t, h, tok, "A", "00000000000000AA", 0)
	b := newFakeClient(t, h, tok, "B", "00000000000000BB", 5*time.Minute)

	a.CreateItem("X", "A-create")
	aCreateHLC := a.get("item", "X")["updated_at"].(string)
	a.Sync()

	b.Sync() // B absorbs A's HLC
	b.EditItemTitle("X", "B-edit")
	bEditHLC := b.get("item", "X")["updated_at"].(string)
	b.Sync()

	a.Sync() // A's clock jumps forward via server_hlc
	a.EditItemTitle("X", "A-edit")
	aEditHLC := a.get("item", "X")["updated_at"].(string)
	a.Sync()

	b.Sync()

	if !(aCreateHLC < bEditHLC && bEditHLC < aEditHLC) {
		t.Fatalf("causal chain broken: %q < %q < %q", aCreateHLC, bEditHLC, aEditHLC)
	}
	srv := serverState(t, h, tok)["item|X"]
	if srv["title"] != "A-edit" {
		t.Fatalf("final title = %v, want A-edit", srv["title"])
	}
	if !(srv["updated_at"].(string) > bEditHLC) {
		t.Fatalf("final updated_at %q not greater than B's edit %q despite A's slow wall", srv["updated_at"], bEditHLC)
	}
	assertConverged(t, "item|X", srv, a.get("item", "X"), b.get("item", "X"))
}

func TestSkewedClientDoesNotStarveTheOther(t *testing.T) {
	h, tok := convergeRig(t)
	a := newFakeClient(t, h, tok, "A", "00000000000000AA", 0)
	b := newFakeClient(t, h, tok, "B", "00000000000000BB", 5*time.Minute)

	a.CreateItem("X", "start")
	a.Sync()
	b.Sync()

	var prev string
	var lastTitle string
	for round := 0; round < 10; round++ {
		lastTitle = fmt.Sprintf("A-%d", round)
		a.EditItemTitle("X", lastTitle)
		h1 := a.get("item", "X")["updated_at"].(string)
		if prev != "" && !(h1 > prev) {
			t.Fatalf("round %d A: HLC %q not > %q", round, h1, prev)
		}
		prev = h1
		a.Sync()
		b.Sync()
		if b.get("item", "X")["title"] != lastTitle {
			t.Fatalf("round %d: B did not converge to A's edit", round)
		}

		lastTitle = fmt.Sprintf("B-%d", round)
		b.EditItemTitle("X", lastTitle)
		h2 := b.get("item", "X")["updated_at"].(string)
		if !(h2 > prev) {
			t.Fatalf("round %d B: HLC %q not > %q", round, h2, prev)
		}
		prev = h2
		b.Sync()
		a.Sync()
		if a.get("item", "X")["title"] != lastTitle {
			t.Fatalf("round %d: A did not converge to B's edit (A starved?)", round)
		}
	}
	srv := serverState(t, h, tok)["item|X"]
	if srv["title"] != lastTitle {
		t.Fatalf("final title = %v, want %q", srv["title"], lastTitle)
	}
}

func TestConvergeInterleavedCreatesAndDeletes(t *testing.T) {
	run := func(t *testing.T, aFirst bool) {
		h, tok := convergeRig(t)
		a := newFakeClient(t, h, tok, "A", "00000000000000AA", 0)
		b := newFakeClient(t, h, tok, "B", "00000000000000BB", 0)

		a.CreateItem("S", "shared")
		a.Sync()
		b.Sync()

		a.GoOffline()
		b.GoOffline()
		a.CreateItem("a1", "A1")
		a.CreateItem("a2", "A2")
		a.advanceWall(2 * time.Minute)
		a.DeleteItem("S")
		b.CreateItem("b1", "B1")
		b.EditItemTitle("S", "B-touched-S")
		a.GoOnline()
		b.GoOnline()

		order := []*fakeClient{a, b}
		if !aFirst {
			order = []*fakeClient{b, a}
		}
		for i := 0; i < 3; i++ {
			for _, c := range order {
				c.Sync()
			}
		}

		for _, id := range []string{"a1", "a2", "b1"} {
			if a.get("item", id)["deleted_at"] != nil || b.get("item", id)["deleted_at"] != nil {
				t.Fatalf("%s not live on both clients", id)
			}
		}
		assertConverged(t, "item|S", serverState(t, h, tok)["item|S"], a.get("item", "S"), b.get("item", "S"))
		if a.outboxLen() != 0 || b.outboxLen() != 0 {
			t.Fatalf("outboxes: A=%d B=%d", a.outboxLen(), b.outboxLen())
		}
	}
	t.Run("A first", func(t *testing.T) { run(t, true) })
	t.Run("B first", func(t *testing.T) { run(t, false) })
}

func TestConvergeDuplicateContextNameOffline(t *testing.T) {
	h, tok := convergeRig(t)
	a := newFakeClient(t, h, tok, "A", "00000000000000AA", 0)
	b := newFakeClient(t, h, tok, "B", "00000000000000BB", 0)

	a.CreateItem("ia", "IA")
	b.CreateItem("ib", "IB")
	a.Sync()
	b.Sync()
	a.Sync()

	a.GoOffline()
	b.GoOffline()
	a.CreateContext("ctx-aaa", "@errands")
	a.CreateLink("la", "ia", "ctx-aaa")
	b.CreateContext("ctx-bbb", "@errands")
	b.CreateLink("lb", "ib", "ctx-bbb")
	a.GoOnline()
	b.GoOnline()

	for i := 0; i < 3; i++ {
		a.Sync()
		b.Sync()
	}

	srv := serverState(t, h, tok)
	liveErrands := 0
	for k, r := range srv {
		if strings.HasPrefix(k, "context|") && r["name"] == "@errands" && r["deleted_at"] == nil {
			liveErrands++
		}
	}
	if liveErrands != 1 {
		t.Fatalf("live @errands on server = %d, want 1", liveErrands)
	}
	if srv["context|ctx-bbb"]["deleted_at"] == nil {
		t.Fatal("higher-id context should be a tombstone")
	}
	// both items resolve to the surviving context ctx-aaa
	for _, item := range []string{"ia", "ib"} {
		found := false
		for k, r := range srv {
			if strings.HasPrefix(k, "item_context|") && r["item_id"] == item &&
				r["context_id"] == "ctx-aaa" && r["deleted_at"] == nil {
				found = true
			}
		}
		if !found {
			t.Fatalf("item %s has no live link to the surviving context", item)
		}
	}
	// both clients agree with the server, field-for-field
	for k, r := range srv {
		kind := strings.SplitN(k, "|", 2)[0]
		id := r["id"].(string)
		assertConverged(t, k, r, a.get(kind, id))
		assertConverged(t, k, r, b.get(kind, id))
	}
}

func TestConvergeSameLinkPairOffline(t *testing.T) {
	h, tok := convergeRig(t)
	a := newFakeClient(t, h, tok, "A", "00000000000000AA", 0)
	b := newFakeClient(t, h, tok, "B", "00000000000000BB", 0)

	a.CreateItem("I", "I")
	a.CreateContext("C", "@c")
	a.Sync()
	b.Sync()

	a.GoOffline()
	b.GoOffline()
	a.CreateLink("link-aaa", "I", "C")
	b.CreateLink("link-bbb", "I", "C")
	a.GoOnline()
	b.GoOnline()

	for i := 0; i < 3; i++ {
		a.Sync()
		b.Sync()
	}

	srv := serverState(t, h, tok)
	live := 0
	for k, r := range srv {
		if strings.HasPrefix(k, "item_context|") && r["deleted_at"] == nil {
			live++
		}
	}
	if live != 1 {
		t.Fatalf("live link rows = %d, want 1", live)
	}
	countLinks := func(c *fakeClient) int {
		n := 0
		for k, r := range c.mirror {
			if strings.HasPrefix(k, "item_context|") && r["item_id"] == "I" &&
				r["context_id"] == "C" && r["deleted_at"] == nil {
				n++
			}
		}
		return n
	}
	if countLinks(a) != 1 || countLinks(b) != 1 {
		t.Fatalf("context appears %d/%d times on the item, want 1/1", countLinks(a), countLinks(b))
	}
}

func TestConvergeThreeWay(t *testing.T) {
	h, tok := convergeRig(t)
	a := newFakeClient(t, h, tok, "A", "00000000000000AA", 0)
	b := newFakeClient(t, h, tok, "B", "00000000000000BB", 0)

	a.CreateItem("X", "orig")
	a.Sync()
	b.Sync()
	b.EditItemTitle("X", "B-edit")
	b.Sync()

	c := newFakeClient(t, h, tok, "C", "00000000000000CC", 0)
	c.Pull()
	c.advanceWall(time.Minute)
	c.EditItemTitle("X", "C-edit")
	c.Sync()

	a.Sync()
	b.Sync()
	c.Sync()

	srv := serverState(t, h, tok)["item|X"]
	if srv["title"] != "C-edit" {
		t.Fatalf("final title = %v, want C-edit", srv["title"])
	}
	assertConverged(t, "item|X", srv, a.get("item", "X"), b.get("item", "X"), c.get("item", "X"))
}

func TestConvergeCursorNeverSkips(t *testing.T) {
	h, tok := convergeRig(t)
	a := newFakeClient(t, h, tok, "A", "00000000000000AA", 0)
	b := newFakeClient(t, h, tok, "B", "00000000000000BB", 0)

	for i := 0; i < 6; i++ {
		a.CreateItem(fmt.Sprintf("seed%d", i), fmt.Sprintf("S%d", i))
	}
	a.Sync()

	b.pullLimit = 2
	// B fetches page 1 of 3.
	b.pullPage()
	firstCursor := b.cursor

	// A pushes another batch mid-pull.
	for i := 0; i < 4; i++ {
		a.CreateItem(fmt.Sprintf("late%d", i), fmt.Sprintf("L%d", i))
	}
	a.Sync()

	// B finishes paging, then pulls once more.
	for b.pullPage() {
	}
	b.Pull()

	if b.cursor < firstCursor {
		t.Fatalf("B cursor went backwards: %d -> %d", firstCursor, b.cursor)
	}
	srv := serverState(t, h, tok)
	if len(b.mirror) != len(srv) {
		t.Fatalf("B holds %d rows, server has %d", len(b.mirror), len(srv))
	}
	for k, r := range srv {
		if !rowsEqual(r, b.mirror[k]) {
			t.Fatalf("%s not held by B: server=%v B=%v", k, r, b.mirror[k])
		}
	}
}

// --- M7 §8.3: action kinds inside a project -------------------------------

// SetItemFields patches one mirror row (fresh HLC, enqueued) — the generic M7
// form of EditItemTitle for a status + delegate change.
func (c *fakeClient) SetItemFields(id string, fields map[string]any) {
	k := "item|" + id
	row := cloneRow(c.mirror[k])
	ts := c.now()
	for f, v := range fields {
		row[f] = v
	}
	row["updated_at"] = ts
	c.mirror[k] = row
	c.outbox[k] = ts
}

func delegateFields(who string) map[string]any {
	return map[string]any{"status": "waiting_for", "delegated_to": who, "completed_at": nil}
}

// mirrorIsStalled runs the real domain.IsStalled over a mirror snapshot.
func mirrorIsStalled(mirror map[string]map[string]any, projectID string) bool {
	var items []domain.Item
	for k, r := range mirror {
		if !strings.HasPrefix(k, "item|") || fmt.Sprint(r["project_id"]) != projectID {
			continue
		}
		it := domain.Item{
			Id:        r["id"].(string),
			Status:    domain.Status(fmt.Sprint(r["status"])),
			SortKey:   r["sort_key"].(float64),
			CreatedAt: fmt.Sprint(r["created_at"]),
		}
		if r["deleted_at"] != nil {
			s := fmt.Sprint(r["deleted_at"])
			it.DeletedAt = &s
		}
		items = append(items, it)
	}
	pr := mirror["project|"+projectID]
	p := domain.Project{Id: projectID, Status: domain.ProjectStatus(fmt.Sprint(pr["status"]))}
	return domain.IsStalled(p, items)
}

func itemsLive(t *testing.T, h http.Handler, tok string) map[string]bool {
	t.Helper()
	rec := httptest.NewRequest(http.MethodGet, "/api/items", nil)
	rec.Header.Set("Authorization", "Bearer "+tok)
	w := httptest.NewRecorder()
	h.ServeHTTP(w, rec)
	var items []map[string]any
	if err := json.Unmarshal(w.Body.Bytes(), &items); err != nil {
		t.Fatal(err)
	}
	out := map[string]bool{}
	for _, it := range items {
		out[it["id"].(string)] = true
	}
	return out
}

func TestConvergeDelegateVersusCompleteSameAction(t *testing.T) {
	h, tok := convergeRig(t)
	a := newFakeClient(t, h, tok, "A", "00000000000000AA", 0)
	b := newFakeClient(t, h, tok, "B", "00000000000000BB", 0)

	a.CreateProject("P", "P")
	a.createAction("X", "X", "P", 1.0)
	a.createAction("Y", "Y", "P", 2.0)
	a.Sync()
	b.Sync()
	ySeq := serverState(t, h, tok)["item|Y"]["server_seq"]

	a.GoOffline()
	b.GoOffline()
	a.SetItemFields("X", delegateFields("Alex"))
	b.advanceWall(time.Minute)
	b.setItemStatus("X", "done") // later HLC
	a.GoOnline()
	b.GoOnline()
	reconcile(a, b)

	srv := serverState(t, h, tok)
	if srv["item|X"]["status"] != "done" {
		t.Fatalf("X status = %v, want done (later writer)", srv["item|X"]["status"])
	}
	if srv["item|X"]["delegated_to"] != "" {
		t.Fatalf("delegated_to = %v, want \"\" — the whole row is LWW, B's row wins verbatim", srv["item|X"]["delegated_to"])
	}
	for _, m := range []map[string]map[string]any{srv, a.mirror, b.mirror} {
		if got := leaderOf(m, "P"); got != "Y" {
			t.Fatalf("leader = %q, want Y", got)
		}
	}
	if a.outboxLen() != 0 || b.outboxLen() != 0 {
		t.Fatalf("outboxes not empty: A=%d B=%d", a.outboxLen(), b.outboxLen())
	}
	if fmt.Sprint(srv["item|Y"]["server_seq"]) != fmt.Sprint(ySeq) {
		t.Fatalf("Y server_seq moved: %v -> %v (a repair write happened)", ySeq, srv["item|Y"]["server_seq"])
	}
	assertMirrorsAgree(t, h, tok, a, b)
}

func TestConvergeDelegateVersusCompleteEarlierWriterLoses(t *testing.T) {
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
	b.setItemStatus("X", "done")
	a.advanceWall(time.Minute)
	a.SetItemFields("X", delegateFields("Alex")) // later HLC
	a.GoOnline()
	b.GoOnline()
	reconcile(a, b)

	srv := serverState(t, h, tok)
	if srv["item|X"]["status"] != "waiting_for" {
		t.Fatalf("X status = %v, want waiting_for", srv["item|X"]["status"])
	}
	if srv["item|X"]["delegated_to"] != "Alex" {
		t.Fatalf("delegated_to = %v, want Alex", srv["item|X"]["delegated_to"])
	}
	for _, m := range []map[string]map[string]any{srv, a.mirror, b.mirror} {
		if got := leaderOf(m, "P"); got != "Y" {
			t.Fatalf("leader = %q, want Y", got)
		}
	}
	assertMirrorsAgree(t, h, tok, a, b)
}

func TestConvergeTwoDevicesDelegateSameActionToDifferentPeople(t *testing.T) {
	h, tok := convergeRig(t)
	a := newFakeClient(t, h, tok, "A", "00000000000000AA", 0)
	b := newFakeClient(t, h, tok, "B", "00000000000000BB", 0)

	a.CreateProject("P", "P")
	a.createAction("X", "X", "P", 1.0)
	a.Sync()
	b.Sync()

	a.GoOffline()
	b.GoOffline()
	a.SetItemFields("X", delegateFields("Alex"))
	b.advanceWall(time.Minute)
	b.SetItemFields("X", delegateFields("Bo")) // later HLC
	a.GoOnline()
	b.GoOnline()
	reconcile(a, b)

	srv := serverState(t, h, tok)
	if srv["item|X"]["delegated_to"] != "Bo" {
		t.Fatalf("delegated_to = %v, want Bo (higher HLC)", srv["item|X"]["delegated_to"])
	}
	itemRows := 0
	for k := range srv {
		if strings.HasPrefix(k, "item|") {
			itemRows++
		}
	}
	if itemRows != 1 {
		t.Fatalf("item rows = %d, want 1 (no duplicate)", itemRows)
	}
	if a.get("item", "X")["delegated_to"] != "Bo" || b.get("item", "X")["delegated_to"] != "Bo" {
		t.Fatalf("clients disagree: A=%v B=%v", a.get("item", "X")["delegated_to"], b.get("item", "X")["delegated_to"])
	}
	if a.outboxLen() != 0 || b.outboxLen() != 0 {
		t.Fatalf("outboxes not empty: A=%d B=%d", a.outboxLen(), b.outboxLen())
	}
}

func TestConvergeDelegateLeaderWhileOtherPromotesAnother(t *testing.T) {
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
	a.SetItemFields("X", delegateFields("Alex"))
	xAfterDelegate := a.get("item", "X")["updated_at"]
	b.promoteAction("Y", 0.0)
	a.GoOnline()
	b.GoOnline()
	reconcile(a, b)

	srv := serverState(t, h, tok)
	if srv["item|X"]["status"] != "waiting_for" {
		t.Fatalf("X status = %v, want waiting_for", srv["item|X"]["status"])
	}
	if srv["item|Y"]["sort_key"].(float64) != 0.0 {
		t.Fatalf("Y sort_key = %v, want 0", srv["item|Y"]["sort_key"])
	}
	for _, m := range []map[string]map[string]any{srv, a.mirror, b.mirror} {
		if got := leaderOf(m, "P"); got != "Y" {
			t.Fatalf("leader = %q, want Y", got)
		}
	}
	// X's row carries ONLY A's delegate write — the leader recalculation caused
	// by B promoting Y writes no repair row for X on the server or either client.
	if srv["item|X"]["updated_at"] != xAfterDelegate {
		t.Fatalf("X updated_at = %v, want %v (a repair write rewrote X)", srv["item|X"]["updated_at"], xAfterDelegate)
	}
	if a.get("item", "X")["updated_at"] != xAfterDelegate || b.get("item", "X")["updated_at"] != xAfterDelegate {
		t.Fatalf("a client rewrote X: A=%v B=%v want %v", a.get("item", "X")["updated_at"], b.get("item", "X")["updated_at"], xAfterDelegate)
	}
	assertMirrorsAgree(t, h, tok, a, b)
}

func TestNoLostTombstoneWhenTheOtherDeviceDelegates(t *testing.T) {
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
	b.SetItemFields("X", delegateFields("Alex"))
	a.advanceWall(2 * time.Minute)
	a.DeleteItem("X") // later HLC
	a.GoOnline()
	b.GoOnline()
	reconcile(a, b)

	srv := serverState(t, h, tok)
	if srv["item|X"]["deleted_at"] == nil {
		t.Fatalf("X not tombstoned: %v", srv["item|X"])
	}
	if a.get("item", "X")["deleted_at"] == nil || b.get("item", "X")["deleted_at"] == nil {
		t.Fatal("a client did not adopt the tombstone")
	}
	if itemsLive(t, h, tok)["X"] {
		t.Fatal("GET /api/items still lists the tombstoned X")
	}
	for _, m := range []map[string]map[string]any{srv, a.mirror, b.mirror} {
		if got := leaderOf(m, "P"); got != "Y" {
			t.Fatalf("leader = %q, want Y", got)
		}
	}
	if b.outboxLen() != 0 {
		t.Fatalf("B outbox = %d — B kept retrying its lost delegate", b.outboxLen())
	}
	assertMirrorsAgree(t, h, tok, a, b)
}

func TestConvergeDelegateBeatsAnEarlierTombstone(t *testing.T) {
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
	a.DeleteItem("X")
	b.advanceWall(2 * time.Minute)
	b.SetItemFields("X", delegateFields("Alex")) // later HLC
	a.GoOnline()
	b.GoOnline()
	reconcile(a, b)

	srv := serverState(t, h, tok)
	if srv["item|X"]["deleted_at"] != nil {
		t.Fatalf("X should be live: %v", srv["item|X"])
	}
	if srv["item|X"]["status"] != "waiting_for" {
		t.Fatalf("X status = %v, want waiting_for", srv["item|X"]["status"])
	}
	for _, m := range []map[string]map[string]any{srv, a.mirror, b.mirror} {
		if got := leaderOf(m, "P"); got != "Y" {
			t.Fatalf("leader = %q, want Y", got)
		}
	}
	assertMirrorsAgree(t, h, tok, a, b)
}

func TestConvergeStalledAgreesAcrossDevices(t *testing.T) {
	h, tok := convergeRig(t)
	a := newFakeClient(t, h, tok, "A", "00000000000000AA", 0)
	b := newFakeClient(t, h, tok, "B", "00000000000000BB", 0)

	a.CreateProject("P", "P")
	a.createAction("X", "X", "P", 1.0)
	a.Sync()
	b.Sync()

	// Negative control: while X is still next_action the adapter must see it and
	// report NOT stalled — otherwise a project_id filter that matched nothing
	// would also make the true-direction assertion below pass vacuously.
	if mirrorIsStalled(a.mirror, "P") {
		t.Fatal("mirrorIsStalled(P) == true while X is still a next_action — the adapter is not measuring the action set")
	}

	a.GoOffline()
	b.GoOffline()
	a.SetItemFields("X", delegateFields("Alex"))
	b.touch("project", "P", func(r map[string]any, ts string) { r["title"] = "P (renamed)" })
	a.GoOnline()
	b.GoOnline()
	reconcile(a, b)

	srv := serverState(t, h, tok)
	if srv["item|X"]["status"] != "waiting_for" {
		t.Fatalf("X status = %v, want waiting_for", srv["item|X"]["status"])
	}
	if srv["project|P"]["title"] != "P (renamed)" {
		t.Fatalf("project title = %v, want renamed", srv["project|P"]["title"])
	}
	if !mirrorIsStalled(a.mirror, "P") || !mirrorIsStalled(b.mirror, "P") {
		t.Fatalf("IsStalled disagreement: A=%v B=%v", mirrorIsStalled(a.mirror, "P"), mirrorIsStalled(b.mirror, "P"))
	}
	assertMirrorsAgree(t, h, tok, a, b)
}

func TestConvergeRecurringProjectActionDelegatedWhileCompleted(t *testing.T) {
	h, tok := convergeRig(t)
	a := newFakeClient(t, h, tok, "A", "00000000000000AA", 0)
	b := newFakeClient(t, h, tok, "B", "00000000000000BB", 0)

	a.CreateProject("P", "P")
	a.createRecurringInstance("X", "weekly chore", "S",
		"FREQ=WEEKLY;INTERVAL=1;BYDAY=MO", "2026-03-02T14:00",
		map[string]any{"project_id": "P"})
	a.Sync()
	b.Sync()

	a.GoOffline()
	b.GoOffline()
	a.SetItemFields("X", delegateFields("Alex"))
	b.advanceWall(time.Minute)
	xprime := b.completeInstance("X", "2026-03-02") // later HLC: B's done wins; mints X'
	if xprime == "" {
		t.Fatal("B's completion should have minted a successor")
	}
	a.GoOnline()
	b.GoOnline()
	reconcile(a, b)

	srv := serverState(t, h, tok)
	series := 0
	for k, r := range srv {
		if strings.HasPrefix(k, "item|") && r["series_id"] == seriesUUID("S") && r["deleted_at"] == nil {
			series++
		}
	}
	if series != 2 {
		t.Fatalf("series rows = %d, want exactly 2 (X + X')", series)
	}
	if !rowsEqual(a.get("item", xprime), b.get("item", xprime)) {
		t.Fatalf("X' differs across clients: A=%v B=%v", a.get("item", xprime), b.get("item", xprime))
	}
	for _, m := range []map[string]map[string]any{srv, a.mirror, b.mirror} {
		if got := leaderOf(m, "P"); got != xprime {
			t.Fatalf("leader = %q, want the minted X' %q", got, xprime)
		}
	}
	assertMirrorsAgree(t, h, tok, a, b)
}

func TestSyncAcceptsWaitingForWithAProjectId(t *testing.T) {
	a := newAPI(t)
	ua := clientHLC(-time.Second, 0)
	ua2 := clientHLC(-time.Second, 1)
	out := postSync(t, a,
		envelope{Kind: "project", Row: map[string]any{"id": "P", "title": "P", "outcome": "", "status": "active", "completed_at": nil, "created_at": ua, "updated_at": ua, "deleted_at": nil, "server_seq": 0}},
		envelope{Kind: "item", Row: map[string]any{"id": "W", "title": "chase alex", "note": "", "status": "waiting_for", "project_id": "P", "delegated_to": "Alex", "completed_at": nil, "sort_key": 0, "created_at": ua2, "updated_at": ua2, "deleted_at": nil, "server_seq": 0}},
	)
	if len(out["applied"].([]any)) != 2 || len(out["rejected"].([]any)) != 0 {
		t.Fatalf("applied=%v rejected=%v, want 2/0", out["applied"], out["rejected"])
	}
	for _, r := range changeRows(getSync(t, a, "?since=0")) {
		if r["id"] == "W" {
			if r["status"] != "waiting_for" || fmt.Sprint(r["project_id"]) != "P" || r["delegated_to"] != "Alex" {
				t.Fatalf("round-tripped row = %v", r)
			}
			return
		}
	}
	t.Fatal("W not in the change feed")
}

func TestSyncAcceptsSomedayWithAProjectId(t *testing.T) {
	a := newAPI(t)
	ua := clientHLC(-time.Second, 0)
	ua2 := clientHLC(-time.Second, 1)
	out := postSync(t, a,
		envelope{Kind: "project", Row: map[string]any{"id": "P", "title": "P", "outcome": "", "status": "active", "completed_at": nil, "created_at": ua, "updated_at": ua, "deleted_at": nil, "server_seq": 0}},
		envelope{Kind: "item", Row: map[string]any{"id": "S", "title": "maybe later", "note": "", "status": "someday", "project_id": "P", "delegated_to": "", "completed_at": nil, "sort_key": 0, "created_at": ua2, "updated_at": ua2, "deleted_at": nil, "server_seq": 0}},
	)
	if len(out["applied"].([]any)) != 2 || len(out["rejected"].([]any)) != 0 {
		t.Fatalf("applied=%v rejected=%v, want 2/0", out["applied"], out["rejected"])
	}
	for _, r := range changeRows(getSync(t, a, "?since=0")) {
		if r["id"] == "S" {
			if r["status"] != "someday" || fmt.Sprint(r["project_id"]) != "P" {
				t.Fatalf("round-tripped row = %v", r)
			}
			return
		}
	}
	t.Fatal("S not in the change feed")
}

func TestSyncAcceptsAnIllegalTransitionBecauseApplyDoesNotCheck(t *testing.T) {
	a := newAPI(t)
	base := map[string]any{
		"id": "I", "title": "t", "note": "", "status": "done", "project_id": nil,
		"delegated_to": "", "completed_at": clientHLC(-2*time.Second, 0), "sort_key": 0,
		"created_at": clientHLC(-2*time.Second, 0), "updated_at": clientHLC(-2*time.Second, 0),
		"deleted_at": nil, "server_seq": 0,
	}
	if n := len(postSync(t, a, envelope{Kind: "item", Row: base})["applied"].([]any)); n != 1 {
		t.Fatalf("initial insert applied = %d, want 1", n)
	}

	illegal := cloneRow(base)
	illegal["status"] = "waiting_for" // done -> waiting_for is illegal in domain, but Apply does not check
	illegal["completed_at"] = nil
	illegal["updated_at"] = clientHLC(-time.Second, 0)
	out := postSync(t, a, envelope{Kind: "item", Row: illegal})
	if len(out["applied"].([]any)) != 1 || len(out["rejected"].([]any)) != 0 {
		t.Fatalf("illegal transition applied=%v rejected=%v, want 1/0 — the client is the only gate", out["applied"], out["rejected"])
	}
}

func TestSyncNeverResurrectsViaCascade(t *testing.T) {
	h, tok := convergeRig(t)
	a := newFakeClient(t, h, tok, "A", "00000000000000AA", 0)
	b := newFakeClient(t, h, tok, "B", "00000000000000BB", 0)

	a.CreateItem("I", "I")
	a.CreateContext("C", "@c")
	a.CreateLink("L", "I", "C")
	a.Sync()
	b.Sync()
	if b.get("item_context", "L") == nil {
		t.Fatal("B did not receive the link")
	}

	b.GoOffline()
	a.advanceWall(time.Minute)
	a.DeleteItem("I") // cascades to link L locally
	a.Sync()

	b.GoOnline()
	b.Pull()

	if b.get("item_context", "L")["deleted_at"] == nil {
		t.Fatal("B's link row was not tombstoned by the pull")
	}
	if b.outboxLen() != 0 {
		t.Fatalf("B outbox = %d — B must not push a live version back", b.outboxLen())
	}
	b.Push()
	a.Sync()
	if serverState(t, h, tok)["item|I"]["deleted_at"] == nil {
		t.Fatal("item I resurrected")
	}
	if serverState(t, h, tok)["item_context|L"]["deleted_at"] == nil {
		t.Fatal("link L resurrected via cascade")
	}
}

// --- M8 §8.3: safe completion and undo (un-tombstoning, now load-bearing) ----

// RestoreItem is the undoDelete inverse of DeleteItem for the item row: clear
// deleted_at, stamp a fresh HLC into updated_at, enqueue. It restores ONLY the
// item (never "every link on it"); a test restores individual links explicitly,
// matching undoDelete restoring exactly the refs deleteItem returned.
func (c *fakeClient) RestoreItem(id string) {
	ik := "item|" + id
	ts := c.now()
	row := cloneRow(c.mirror[ik])
	row["deleted_at"] = nil
	row["updated_at"] = ts
	c.mirror[ik] = row
	c.outbox[ik] = ts
}

func TestSyncResurrectsATombstonedItem(t *testing.T) {
	h, tok := convergeRig(t)
	a := newFakeClient(t, h, tok, "A", "00000000000000AA", 0)

	a.CreateItem("X", "X")
	a.Push()
	if a.outboxLen() != 0 {
		t.Fatal("create not applied")
	}
	a.advanceWall(time.Minute)
	a.DeleteItem("X")
	a.Push()
	if a.outboxLen() != 0 {
		t.Fatal("tombstone not applied")
	}
	deletedSeq := serverState(t, h, tok)["item|X"]["server_seq"]

	a.advanceWall(time.Minute)
	a.RestoreItem("X")
	a.Push()
	if a.outboxLen() != 0 {
		t.Fatal("un-delete not applied — the server rejected a resurrecting row")
	}

	srv := serverState(t, h, tok)
	if srv["item|X"]["deleted_at"] != nil {
		t.Fatalf("X still tombstoned after un-delete: %v", srv["item|X"])
	}
	if fmt.Sprint(srv["item|X"]["server_seq"]) == fmt.Sprint(deletedSeq) {
		t.Fatalf("server_seq did not advance on the un-delete: still %v", deletedSeq)
	}
}

func TestSyncAcceptsAnInsertAsTombstone(t *testing.T) {
	h, tok := convergeRig(t)
	a := newFakeClient(t, h, tok, "A", "00000000000000AA", 0)

	// Captured offline, deleted, undone — all before a push. The two local ops
	// coalesce to ONE outbox entry carrying the already-tombstoned row for an id
	// the server has never seen.
	a.CreateItem("X", "X")
	a.advanceWall(time.Minute)
	a.DeleteItem("X")
	if a.outboxLen() != 1 {
		t.Fatalf("outbox = %d, want 1 coalesced entry", a.outboxLen())
	}
	a.Push()

	if a.outboxLen() != 0 {
		t.Fatal("insert-as-tombstone not applied (invalid or missing_parent)")
	}
	srv := serverState(t, h, tok)
	if srv["item|X"] == nil || srv["item|X"]["deleted_at"] == nil {
		t.Fatalf("feed does not carry X tombstoned: %v", srv["item|X"])
	}
}

func TestSyncAcceptsARestoredLinkForATombstonedItem(t *testing.T) {
	h, tok := convergeRig(t)
	a := newFakeClient(t, h, tok, "A", "00000000000000AA", 0)

	a.CreateItem("X", "X")
	a.CreateContext("C", "@c")
	a.Push()
	a.advanceWall(time.Minute)
	a.DeleteItem("X") // X tombstoned, no links yet
	a.Push()

	a.advanceWall(time.Minute)
	a.CreateLink("L", "X", "C") // a live link whose item parent is tombstoned
	a.Push()

	if a.outboxLen() != 0 {
		t.Fatal("restored link rejected — checkParents did not accept a tombstoned parent")
	}
	srv := serverState(t, h, tok)
	if srv["item_context|L"] == nil || srv["item_context|L"]["deleted_at"] != nil {
		t.Fatalf("link L not applied live: %v", srv["item_context|L"])
	}
}

func TestConvergeUndoDeleteVersusReDelete(t *testing.T) {
	h, tok := convergeRig(t)
	a := newFakeClient(t, h, tok, "A", "00000000000000AA", 0)
	b := newFakeClient(t, h, tok, "B", "00000000000000BB", 0)

	a.CreateItem("X", "X")
	a.Sync()
	b.Sync()
	a.advanceWall(time.Minute)
	a.DeleteItem("X")
	a.Sync()
	b.Sync() // X tombstoned on both

	a.GoOffline()
	b.GoOffline()
	b.DeleteItem("X") // re-delete, earlier HLC
	a.advanceWall(2 * time.Minute)
	a.RestoreItem("X") // undo-delete, later HLC
	a.GoOnline()
	b.GoOnline()
	reconcile(a, b)

	srv := serverState(t, h, tok)
	if srv["item|X"]["deleted_at"] != nil {
		t.Fatalf("X should be live (undo won): %v", srv["item|X"])
	}
	assertMirrorsAgree(t, h, tok, a, b)
	if a.outboxLen() != 0 || b.outboxLen() != 0 {
		t.Fatalf("outboxes not empty: A=%d B=%d", a.outboxLen(), b.outboxLen())
	}
}

func TestConvergeReDeleteBeatsAnEarlierUndoDelete(t *testing.T) {
	h, tok := convergeRig(t)
	a := newFakeClient(t, h, tok, "A", "00000000000000AA", 0)
	b := newFakeClient(t, h, tok, "B", "00000000000000BB", 0)

	a.CreateItem("X", "X")
	a.Sync()
	b.Sync()
	a.advanceWall(time.Minute)
	a.DeleteItem("X")
	a.Sync()
	b.Sync()

	a.GoOffline()
	b.GoOffline()
	a.RestoreItem("X") // undo-delete, earlier HLC
	b.advanceWall(2 * time.Minute)
	b.DeleteItem("X") // re-delete, later HLC — the lost tombstone must NOT lose
	a.GoOnline()
	b.GoOnline()
	reconcile(a, b)

	srv := serverState(t, h, tok)
	if srv["item|X"]["deleted_at"] == nil {
		t.Fatalf("X resurrected by a losing undo: %v", srv["item|X"])
	}
	if itemsLive(t, h, tok)["X"] {
		t.Fatal("GET /api/items lists the re-deleted X")
	}
	assertMirrorsAgree(t, h, tok, a, b)
	if a.outboxLen() != 0 || b.outboxLen() != 0 {
		t.Fatalf("outboxes not empty: A=%d B=%d", a.outboxLen(), b.outboxLen())
	}
}

func TestConvergeUndoCompleteVersusCompleteSameAction(t *testing.T) {
	h, tok := convergeRig(t)
	a := newFakeClient(t, h, tok, "A", "00000000000000AA", 0)
	b := newFakeClient(t, h, tok, "B", "00000000000000BB", 0)

	a.CreateProject("P", "P")
	a.createAction("X", "X", "P", 1.0)
	a.createAction("Y", "Y", "P", 2.0)
	a.Sync()
	b.Sync()
	ySeq := serverState(t, h, tok)["item|Y"]["server_seq"]

	a.GoOffline()
	b.GoOffline()
	b.setItemStatus("X", "done") // earlier HLC
	a.setItemStatus("X", "done")
	a.advanceWall(time.Minute)
	a.setItemStatus("X", "next_action") // A's undoComplete — later HLC
	a.GoOnline()
	b.GoOnline()
	reconcile(a, b)

	srv := serverState(t, h, tok)
	if srv["item|X"]["status"] != "next_action" || srv["item|X"]["completed_at"] != nil {
		t.Fatalf("X = %v, want next_action / completed_at nil", srv["item|X"])
	}
	for _, m := range []map[string]map[string]any{srv, a.mirror, b.mirror} {
		if got := leaderOf(m, "P"); got != "X" {
			t.Fatalf("leader = %q, want X", got)
		}
	}
	if fmt.Sprint(srv["item|Y"]["server_seq"]) != fmt.Sprint(ySeq) {
		t.Fatalf("Y server_seq moved %v -> %v (a repair write happened)", ySeq, srv["item|Y"]["server_seq"])
	}
	assertMirrorsAgree(t, h, tok, a, b)
	if a.outboxLen() != 0 || b.outboxLen() != 0 {
		t.Fatalf("outboxes not empty: A=%d B=%d", a.outboxLen(), b.outboxLen())
	}
}

func TestConvergeUndoCompleteLosesToALaterCompletion(t *testing.T) {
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
	a.setItemStatus("X", "done")
	a.setItemStatus("X", "next_action") // A's undoComplete — earlier HLC
	b.advanceWall(time.Minute)
	b.setItemStatus("X", "done") // later HLC
	a.GoOnline()
	b.GoOnline()
	reconcile(a, b)

	srv := serverState(t, h, tok)
	if srv["item|X"]["status"] != "done" || srv["item|X"]["completed_at"] == nil {
		t.Fatalf("X = %v, want done with completed_at set", srv["item|X"])
	}
	for _, m := range []map[string]map[string]any{srv, a.mirror, b.mirror} {
		if got := leaderOf(m, "P"); got != "Y" {
			t.Fatalf("leader = %q, want Y", got)
		}
	}
	assertMirrorsAgree(t, h, tok, a, b)
}

func TestConvergeTwoDevicesCompleteARecurringTaskAndOneUndoes(t *testing.T) {
	h, tok := convergeRig(t)
	a := newFakeClient(t, h, tok, "A", "00000000000000AA", 0)
	b := newFakeClient(t, h, tok, "B", "00000000000000BB", 0)

	a.CreateProject("P", "P")
	a.createRecurringInstance("X", "weekly chore", "S",
		"FREQ=WEEKLY;INTERVAL=1;BYDAY=MO", "2026-03-02T14:00",
		map[string]any{"project_id": "P"})
	a.Sync()
	b.Sync()

	a.GoOffline()
	b.GoOffline()
	xprime := a.completeInstance("X", "2026-03-02")  // A mints X'
	xdouble := b.completeInstance("X", "2026-03-02") // B mints X''
	if xprime == "" || xdouble == "" || xprime == xdouble {
		t.Fatalf("expected two distinct minted successors, got %q / %q", xprime, xdouble)
	}
	a.advanceWall(time.Minute)
	a.DeleteItem(xprime)                // A's undo tombstones the instance it minted
	a.setItemStatus("X", "next_action") // and restores the source
	a.GoOnline()
	b.GoOnline()
	reconcile(a, b)

	srv := serverState(t, h, tok)
	series := map[string]bool{}
	for k, r := range srv {
		if strings.HasPrefix(k, "item|") && r["series_id"] == seriesUUID("S") {
			series[r["id"].(string)] = r["deleted_at"] == nil
		}
	}
	if len(series) != 3 {
		t.Fatalf("series has %d rows, want exactly 3 (X, X', X'')", len(series))
	}
	if !series["X"] || series[xprime] || !series[xdouble] {
		t.Fatalf("series liveness wrong: X=%v X'=%v X''=%v (want live/tombstoned/live)",
			series["X"], series[xprime], series[xdouble])
	}
	if srv["item|X"]["status"] != "next_action" {
		t.Fatalf("X status = %v, want next_action", srv["item|X"]["status"])
	}
	assertMirrorsAgree(t, h, tok, a, b)
	if a.outboxLen() != 0 || b.outboxLen() != 0 {
		t.Fatalf("outboxes not empty: A=%d B=%d", a.outboxLen(), b.outboxLen())
	}
}

func TestConvergeUndoDeleteRestoresTheLinkSet(t *testing.T) {
	h, tok := convergeRig(t)
	a := newFakeClient(t, h, tok, "A", "00000000000000AA", 0)
	b := newFakeClient(t, h, tok, "B", "00000000000000BB", 0)

	a.CreateItem("X", "X")
	a.CreateContext("C1", "@c1")
	a.CreateContext("C2", "@c2")
	a.CreateLink("L1", "X", "C1")
	a.CreateLink("L2", "X", "C2")
	a.Sync()
	b.Sync()

	// The user removes L2 earlier, as a separate change, and it syncs.
	a.advanceWall(time.Minute)
	a.touch("item_context", "L2", func(r map[string]any, ts string) { r["deleted_at"] = ts })
	a.Sync()
	b.Sync()

	a.GoOffline()
	b.GoOffline()
	a.DeleteItem("X") // tombstones X and its one live link L1
	a.advanceWall(time.Minute)
	a.RestoreItem("X") // undo: restore exactly what the delete took —
	a.touch("item_context", "L1", func(r map[string]any, _ string) { r["deleted_at"] = nil })
	a.GoOnline()
	b.GoOnline()
	reconcile(a, b)

	srv := serverState(t, h, tok)
	if srv["item|X"]["deleted_at"] != nil {
		t.Fatalf("X not restored: %v", srv["item|X"])
	}
	if srv["item_context|L1"]["deleted_at"] != nil {
		t.Fatalf("L1 not restored: %v", srv["item_context|L1"])
	}
	if srv["item_context|L2"]["deleted_at"] == nil {
		t.Fatalf("L2 resurrected — undo restored more than the delete took: %v", srv["item_context|L2"])
	}
	assertMirrorsAgree(t, h, tok, a, b)
	if a.outboxLen() != 0 || b.outboxLen() != 0 {
		t.Fatalf("outboxes not empty: A=%d B=%d", a.outboxLen(), b.outboxLen())
	}
}

// --- M9 section 7.6: the server-side pins for validation parity ----------
//
// These prove the premise of the milestone: what the server does with the
// values the client sends today. Every exotic code point is a Go escape.

func (c *fakeClient) createItemWithDelegatedTo(id, delegatedTo string) {
	c.create("item", map[string]any{
		"id": id, "title": "delegated task", "note": "", "status": "waiting_for",
		"project_id": nil, "completed_at": nil, "delegated_to": delegatedTo,
	})
}

func (c *fakeClient) forcePush(kind, id string, mutate func(row map[string]any)) {
	k := kind + "|" + id
	row := cloneRow(c.mirror[k])
	mutate(row)
	ts := c.now()
	row["updated_at"] = ts
	c.mirror[k] = row
	c.outbox[k] = ts
	c.Push()
}

func TestSyncAcceptsATitleAtTheBoundary(t *testing.T) {
	h, tok := convergeRig(t)
	a := newFakeClient(t, h, tok, "A", "00000000000000AA", 0)
	a.CreateItem("X", strings.Repeat("a", 500))
	a.Push()
	if a.rejectionFor("item", "X") != "" || a.outboxLen() != 0 {
		t.Fatalf("500-rune title rejected: %q outbox=%d", a.rejectionFor("item", "X"), a.outboxLen())
	}
	if serverState(t, h, tok)["item|X"] == nil {
		t.Fatal("X not in the feed")
	}
}

func TestSyncAcceptsFiveHundredAstralScalars(t *testing.T) {
	h, tok := convergeRig(t)
	a := newFakeClient(t, h, tok, "A", "00000000000000AA", 0)
	a.CreateItem("X", strings.Repeat("\U0001F600", 500))
	a.Push()
	if a.rejectionFor("item", "X") != "" || a.outboxLen() != 0 {
		t.Fatalf("500 astral scalars rejected: %q outbox=%d", a.rejectionFor("item", "X"), a.outboxLen())
	}
}

func TestSyncRejectsAnOverlongTitleAsInvalid(t *testing.T) {
	h, tok := convergeRig(t)
	a := newFakeClient(t, h, tok, "A", "00000000000000AA", 0)
	a.CreateItem("X", strings.Repeat("a", 501))
	a.Push()
	if a.rejectionFor("item", "X") != "invalid" {
		t.Fatalf("501-rune title: reason = %q, want invalid", a.rejectionFor("item", "X"))
	}
	if a.outboxLen() != 1 {
		t.Fatalf("outbox = %d after a rejected push, want 1 -- the entry must be kept", a.outboxLen())
	}
	a.Push() // deterministic: rejected identically forever
	if a.rejectionFor("item", "X") != "invalid" || a.outboxLen() != 1 {
		t.Fatalf("second push: reason=%q outbox=%d, want invalid/1", a.rejectionFor("item", "X"), a.outboxLen())
	}
}

func TestSyncRejectsABomPaddedTitleAtFiveHundred(t *testing.T) {
	h, tok := convergeRig(t)
	a := newFakeClient(t, h, tok, "A", "00000000000000AA", 0)
	a.CreateItem("X", strings.Repeat("a", 500)+"\uFEFF")
	a.Push()
	if a.rejectionFor("item", "X") != "invalid" {
		t.Fatalf("500a+BOM: reason = %q, want invalid -- the server does NOT strip U+FEFF", a.rejectionFor("item", "X"))
	}
}

// A1: the failing case retargeted into two. The server strips U+0085 in the
// required check BELOW the bound; AT the bound the storable-length gate bites
// first (SQLite length() counts the untrimmed 501 characters).

func TestSyncRejectsANextLinePaddedTitleAtFiveHundredAsInvalid(t *testing.T) {
	h, tok := convergeRig(t)
	a := newFakeClient(t, h, tok, "A", "00000000000000AA", 0)
	a.CreateItem("X", strings.Repeat("a", 500)+"\u0085")
	a.Push() // Push t.Fatal's on a non-200 -- so this also asserts "not a 500"
	if a.rejectionFor("item", "X") != "invalid" {
		t.Fatalf("500a+NEL at the bound: reason = %q, want invalid", a.rejectionFor("item", "X"))
	}
	if a.outboxLen() != 1 {
		t.Fatalf("outbox = %d, want 1 -- the rejected entry is kept", a.outboxLen())
	}
}

func TestSyncAcceptsANextLinePaddedTitleBelowTheBoundary(t *testing.T) {
	h, tok := convergeRig(t)
	a := newFakeClient(t, h, tok, "A", "00000000000000AA", 0)
	a.CreateItem("X", "Buy milk\u0085")
	a.Push()
	if a.rejectionFor("item", "X") != "" || a.outboxLen() != 0 {
		t.Fatalf("Buy milk+NEL: reason=%q outbox=%d -- the required check strips U+0085", a.rejectionFor("item", "X"), a.outboxLen())
	}
	// The server must NOT silently trim on store: the fed-back title is
	// byte-identical to what was pushed, U+0085 included (11.3's rejected option).
	if got := serverState(t, h, tok)["item|X"]["title"]; got != "Buy milk\u0085" {
		t.Fatalf("feed title = %q, want the pushed value byte-identical (no silent trim on store)", got)
	}
}

func TestSyncRejectsANextLineOnlyTitleAsInvalid(t *testing.T) {
	h, tok := convergeRig(t)
	a := newFakeClient(t, h, tok, "A", "00000000000000AA", 0)
	a.CreateItem("X", "\u0085")
	a.Push()
	if a.rejectionFor("item", "X") != "invalid" {
		t.Fatalf("lone NEL title: reason = %q, want invalid", a.rejectionFor("item", "X"))
	}
}

func TestSyncAcceptsABomOnlyTitle(t *testing.T) {
	h, tok := convergeRig(t)
	a := newFakeClient(t, h, tok, "A", "00000000000000AA", 0)
	a.CreateItem("X", "\uFEFF")
	a.Push()
	if a.rejectionFor("item", "X") != "" || a.outboxLen() != 0 {
		t.Fatalf("lone BOM title: reason=%q outbox=%d -- the client must not be stricter", a.rejectionFor("item", "X"), a.outboxLen())
	}
}

func TestSyncRejectsAnOverlongDelegatedTo(t *testing.T) {
	h, tok := convergeRig(t)
	a := newFakeClient(t, h, tok, "A", "00000000000000AA", 0)
	a.createItemWithDelegatedTo("X", strings.Repeat("d", 200)+"\uFEFF")
	a.Push()
	if a.rejectionFor("item", "X") != "invalid" {
		t.Fatalf("200d+BOM delegated_to: reason = %q, want invalid", a.rejectionFor("item", "X"))
	}
	a.forcePush("item", "X", func(row map[string]any) { row["delegated_to"] = strings.Repeat("d", 200) })
	if a.rejectionFor("item", "X") != "" || a.outboxLen() != 0 {
		t.Fatalf("200d delegated_to: reason=%q outbox=%d, want applied", a.rejectionFor("item", "X"), a.outboxLen())
	}
}

func TestSyncRejectsAnOverlongContextName(t *testing.T) {
	h, tok := convergeRig(t)
	a := newFakeClient(t, h, tok, "A", "00000000000000AA", 0)
	a.CreateContext("C", strings.Repeat("c", 100)+"\uFEFF")
	a.Push()
	if a.rejectionFor("context", "C") != "invalid" {
		t.Fatalf("100c+BOM name: reason = %q, want invalid", a.rejectionFor("context", "C"))
	}
	a.forcePush("context", "C", func(row map[string]any) { row["name"] = strings.Repeat("c", 100) })
	if a.rejectionFor("context", "C") != "" || a.outboxLen() != 0 {
		t.Fatalf("100c name: reason=%q outbox=%d, want applied", a.rejectionFor("context", "C"), a.outboxLen())
	}
}

func TestSyncRejectsATombstoneForAnInvalidRow(t *testing.T) {
	h, tok := convergeRig(t)
	a := newFakeClient(t, h, tok, "A", "00000000000000AA", 0)
	b := newFakeClient(t, h, tok, "B", "00000000000000BB", 0)

	a.CreateItem("X", strings.Repeat("a", 501))
	a.Push()
	if a.rejectionFor("item", "X") != "invalid" {
		t.Fatalf("create: reason = %q, want invalid", a.rejectionFor("item", "X"))
	}
	a.advanceWall(time.Minute)
	a.DeleteItem("X")
	a.Push()
	if a.rejectionFor("item", "X") != "invalid" {
		t.Fatalf("tombstone: reason = %q, want invalid -- validateChange runs before deleted_at", a.rejectionFor("item", "X"))
	}
	if a.outboxLen() == 0 {
		t.Fatal("A's outbox emptied -- the lost tombstone was silently dropped")
	}
	b.Sync()
	if b.get("item", "X") != nil {
		t.Fatalf("B has a row for the invalid id: %v -- never applied, live or tombstoned", b.get("item", "X"))
	}
}

func TestRepairingTheTitleUnblocksTheTombstone(t *testing.T) {
	h, tok := convergeRig(t)
	a := newFakeClient(t, h, tok, "A", "00000000000000AA", 0)
	b := newFakeClient(t, h, tok, "B", "00000000000000BB", 0)

	a.CreateItem("X", strings.Repeat("a", 501))
	a.Push()
	a.advanceWall(time.Minute)
	a.DeleteItem("X")
	a.Push()

	// The documented recovery: edit the title to something valid, then delete.
	a.advanceWall(time.Minute)
	a.forcePush("item", "X", func(row map[string]any) {
		row["title"] = "ok"
		row["deleted_at"] = nil
	})
	if a.rejectionFor("item", "X") != "" {
		t.Fatalf("repair push: reason = %q, want applied", a.rejectionFor("item", "X"))
	}
	a.advanceWall(time.Minute)
	a.DeleteItem("X")
	a.Push()
	if a.rejectionFor("item", "X") != "" || a.outboxLen() != 0 {
		t.Fatalf("delete-after-repair: reason=%q outbox=%d, want applied/0", a.rejectionFor("item", "X"), a.outboxLen())
	}
	b.Sync()
	if b.get("item", "X") == nil || b.get("item", "X")["deleted_at"] == nil {
		t.Fatalf("B's mirror does not hold X tombstoned: %v", b.get("item", "X"))
	}
}

func TestConvergeTwoDevicesEditTheSameTitleWithDifferentWhitespace(t *testing.T) {
	h, tok := convergeRig(t)
	a := newFakeClient(t, h, tok, "A", "00000000000000AA", 0)
	b := newFakeClient(t, h, tok, "B", "00000000000000BB", 0)

	a.CreateItem("X", "orig")
	a.CreateItem("Y", "peer")
	a.Sync()
	b.Sync()
	ySeq := serverState(t, h, tok)["item|Y"]["server_seq"]

	a.GoOffline()
	b.GoOffline()
	b.EditItemTitle("X", "Report\uFEFF") // earlier HLC, also a server-valid title
	a.advanceWall(time.Minute)
	a.EditItemTitle("X", "Report") // later HLC, the canonicalised value
	a.GoOnline()
	b.GoOnline()
	reconcile(a, b)

	srv := serverState(t, h, tok)
	if srv["item|X"]["title"] != "Report" {
		t.Fatalf("server X title = %q, want %q (the later, canonical write)", srv["item|X"]["title"], "Report")
	}
	if a.get("item", "X")["title"] != "Report" || b.get("item", "X")["title"] != "Report" {
		t.Fatalf("clients disagree: A=%q B=%q", a.get("item", "X")["title"], b.get("item", "X")["title"])
	}
	assertMirrorsAgree(t, h, tok, a, b)
	if a.outboxLen() != 0 || b.outboxLen() != 0 {
		t.Fatalf("outboxes not empty: A=%d B=%d", a.outboxLen(), b.outboxLen())
	}
	if fmt.Sprint(srv["item|Y"]["server_seq"]) != fmt.Sprint(ySeq) {
		t.Fatalf("Y was re-stamped %v -> %v -- canonicalisation disturbed an untouched row", ySeq, srv["item|Y"]["server_seq"])
	}
}

func TestSyncRejectsAPlainTrailingSpaceTitleAtFiveHundred(t *testing.T) {
	h, tok := convergeRig(t)
	a := newFakeClient(t, h, tok, "A", "00000000000000AA", 0)
	a.CreateItem("X", strings.Repeat("a", 500)+"\u0020") // plain ASCII space -- no exotic Unicode
	a.Push()
	if a.rejectionFor("item", "X") != "invalid" {
		t.Fatalf("500a+SPACE: reason = %q, want invalid (was a whole-batch 500 before A1)", a.rejectionFor("item", "X"))
	}
}

func TestAnUnstorableRowDoesNotWedgeTheWholeBatch(t *testing.T) {
	h, tok := convergeRig(t)
	a := newFakeClient(t, h, tok, "A", "00000000000000AA", 0)
	b := newFakeClient(t, h, tok, "B", "00000000000000BB", 0)

	a.CreateItem("A1", "one")
	a.CreateItem("B1", strings.Repeat("a", 500)+"\u0020") // unstorable
	a.CreateItem("C1", "three")
	a.Push() // one push, three rows -- Push t.Fatal's on a 500

	if a.rejectionFor("item", "B1") != "invalid" {
		t.Fatalf("B1 reason = %q, want invalid", a.rejectionFor("item", "B1"))
	}
	if a.rejectionFor("item", "A1") != "" || a.rejectionFor("item", "C1") != "" {
		t.Fatalf("A1/C1 rejected: %q / %q -- the bad row rolled back the whole transaction",
			a.rejectionFor("item", "A1"), a.rejectionFor("item", "C1"))
	}
	if a.outboxLen() != 1 {
		t.Fatalf("A outbox = %d after the push, want exactly 1 (B1 only)", a.outboxLen())
	}
	if _, held := a.outbox["item|B1"]; !held {
		t.Fatal("the entry A's outbox holds is not B1")
	}
	b.Sync()
	if b.get("item", "A1") == nil || b.get("item", "C1") == nil {
		t.Fatalf("B's feed is missing an applied row: A1=%v C1=%v", b.get("item", "A1"), b.get("item", "C1"))
	}
	if b.get("item", "B1") != nil {
		t.Fatalf("B received the unstorable row: %v", b.get("item", "B1"))
	}
}

func TestSyncRejectsANulOnlyTitleAsInvalid(t *testing.T) {
	h, tok := convergeRig(t)
	a := newFakeClient(t, h, tok, "A", "00000000000000AA", 0)
	a.CreateItem("X", "\u0000")
	a.Push() // before A1 this was a whole-batch 500: length() sees 0, TrimSpace does not
	if a.rejectionFor("item", "X") != "invalid" {
		t.Fatalf("lone NUL title: reason = %q, want invalid", a.rejectionFor("item", "X"))
	}
}

func TestSyncRejectsATitleWhoseNulHidesItsLength(t *testing.T) {
	h, tok := convergeRig(t)
	a := newFakeClient(t, h, tok, "A", "00000000000000AA", 0)
	a.CreateItem("X", "a\u0000"+strings.Repeat("b", 600))
	a.Push()
	if a.rejectionFor("item", "X") != "invalid" {
		t.Fatalf("NUL-hidden 602: reason = %q, want invalid -- length() sees 1, the rune count sees 602", a.rejectionFor("item", "X"))
	}
}

// ===========================================================================
// M11 — editItem convergence (§7.3). The client change is test-only: the
// harness gains UnlinkContext (editItem's remove step, unlike the pre-M11
// unlinkContext, tombstones EVERY live link for the pair, not just the
// first). Adds go through the existing CreateLink; text edits go through the
// existing EditItemTitle / SetItemFields; a plain completion goes through the
// existing setItemStatus. Every case here asserts assertMirrorsAgree and both
// outboxes empty — nothing is left permanently stuck. Several of these cases
// are deliberate same-row LWW races (an unlink versus an earlier restore, a
// retag versus a delete, a title edit versus a completion): the loser
// legitimately receives a transient "stale" rejection as part of ordinary
// resolution, so — unlike the M7/M8 blocks in this file — a rejection is not
// asserted away here; only that it never leaves anything unresolved.
// ===========================================================================

// UnlinkContext tombstones EVERY live link for the (item, context) pair, each
// at its own fresh HLC, and enqueues each.
func (c *fakeClient) UnlinkContext(itemID, contextID string) {
	var linkIDs []string
	for k, r := range c.mirror {
		if strings.HasPrefix(k, "item_context|") && r["item_id"] == itemID &&
			r["context_id"] == contextID && r["deleted_at"] == nil {
			linkIDs = append(linkIDs, r["id"].(string))
		}
	}
	sort.Strings(linkIDs)
	for _, lid := range linkIDs {
		c.touch("item_context", lid, func(r map[string]any, ts string) { r["deleted_at"] = ts })
	}
}

// liveContextIDsFor returns the sorted context ids an item has a live link to,
// read from a mirror snapshot (server state or a client's own mirror).
func liveContextIDsFor(m map[string]map[string]any, itemID string) []string {
	var out []string
	for k, r := range m {
		if strings.HasPrefix(k, "item_context|") && r["item_id"] == itemID && r["deleted_at"] == nil {
			out = append(out, r["context_id"].(string))
		}
	}
	sort.Strings(out)
	return out
}

func assertOutboxesEmpty(t *testing.T, clients ...*fakeClient) {
	t.Helper()
	for _, c := range clients {
		if c.outboxLen() != 0 {
			t.Fatalf("%s outbox not empty: %d", c.name, c.outboxLen())
		}
	}
}

func TestConvergeTwoDevicesRetagTheSameItemOffline(t *testing.T) {
	h, tok := convergeRig(t)
	a := newFakeClient(t, h, tok, "A", "00000000000000AA", 0)
	b := newFakeClient(t, h, tok, "B", "00000000000000BB", 0)

	a.CreateItem("X", "X")
	a.CreateContext("home", "@home")
	a.CreateContext("errands", "@errands")
	a.CreateContext("phone", "@phone")
	a.CreateLink("LH", "X", "home")
	a.Sync()
	b.Sync()

	a.GoOffline()
	b.GoOffline()
	a.UnlinkContext("X", "home")
	a.CreateLink("LA", "X", "errands")
	b.UnlinkContext("X", "home")
	b.CreateLink("LB", "X", "phone")
	a.GoOnline()
	b.GoOnline()
	reconcile(a, b)

	srv := serverState(t, h, tok)
	if srv["item_context|LH"]["deleted_at"] == nil {
		t.Fatalf("LH not tombstoned: %v", srv["item_context|LH"])
	}
	for _, id := range []string{"LA", "LB"} {
		if srv["item_context|"+id] == nil || srv["item_context|"+id]["deleted_at"] != nil {
			t.Fatalf("%s not live: %v", id, srv["item_context|"+id])
		}
	}
	want := "[errands phone]"
	for name, m := range map[string]map[string]map[string]any{"server": srv, "A": a.mirror, "B": b.mirror} {
		if got := fmt.Sprint(liveContextIDsFor(m, "X")); got != want {
			t.Fatalf("%s live contexts on X = %s, want %s", name, got, want)
		}
	}
	assertMirrorsAgree(t, h, tok, a, b)
	assertOutboxesEmpty(t, a, b)
}

func TestConvergeTwoDevicesMakeTheSameRetagOffline(t *testing.T) {
	h, tok := convergeRig(t)
	a := newFakeClient(t, h, tok, "A", "00000000000000AA", 0)
	b := newFakeClient(t, h, tok, "B", "00000000000000BB", 0)

	a.CreateItem("X", "X")
	a.CreateContext("home", "@home")
	a.CreateContext("errands", "@errands")
	a.CreateLink("LH", "X", "home")
	a.Sync()
	b.Sync()

	a.GoOffline()
	b.GoOffline()
	a.UnlinkContext("X", "home")
	a.CreateLink("LA", "X", "errands")
	b.UnlinkContext("X", "home")
	b.CreateLink("LB", "X", "errands")
	a.GoOnline()
	b.GoOnline()
	reconcile(a, b)

	srv := serverState(t, h, tok)
	minID, otherID := "LA", "LB"
	if "LB" < "LA" {
		minID, otherID = "LB", "LA"
	}
	if srv["item_context|"+minID] == nil || srv["item_context|"+minID]["deleted_at"] != nil {
		t.Fatalf("%s should be the live survivor (lower id wins): %v", minID, srv["item_context|"+minID])
	}
	if srv["item_context|"+otherID]["deleted_at"] == nil {
		t.Fatalf("%s should be tombstoned", otherID)
	}
	if srv["item_context|LH"]["deleted_at"] == nil {
		t.Fatal("LH not tombstoned")
	}
	for name, m := range map[string]map[string]map[string]any{"server": srv, "A": a.mirror, "B": b.mirror} {
		got := liveContextIDsFor(m, "X")
		if len(got) != 1 || got[0] != "errands" {
			t.Fatalf("%s live contexts on X = %v, want [errands]", name, got)
		}
	}
	assertMirrorsAgree(t, h, tok, a, b)
	assertOutboxesEmpty(t, a, b)
}

func TestConvergeUnlinkBeatsAnEarlierRestoreOfTheSameLink(t *testing.T) {
	h, tok := convergeRig(t)
	a := newFakeClient(t, h, tok, "A", "00000000000000AA", 0)
	b := newFakeClient(t, h, tok, "B", "00000000000000BB", 0)

	a.CreateItem("X", "X")
	a.CreateContext("home", "@home")
	a.CreateLink("LH", "X", "home")
	a.Sync()
	b.Sync()

	a.GoOffline()
	b.GoOffline()
	b.DeleteItem("X") // tombstones X and, in the cascade, LH
	b.RestoreItem("X")
	b.touch("item_context", "LH", func(r map[string]any, _ string) { r["deleted_at"] = nil })
	a.advanceWall(time.Minute)
	a.UnlinkContext("X", "home")
	a.GoOnline()
	b.GoOnline()
	reconcile(a, b)

	srv := serverState(t, h, tok)
	if srv["item|X"]["deleted_at"] != nil {
		t.Fatalf("X should be live: %v", srv["item|X"])
	}
	if srv["item_context|LH"]["deleted_at"] == nil {
		t.Fatal("LH should be tombstoned — A's unlink is later")
	}
	assertMirrorsAgree(t, h, tok, a, b)
	assertOutboxesEmpty(t, a, b)
}

func TestConvergeRestoreBeatsAnEarlierUnlinkOfTheSameLink(t *testing.T) {
	h, tok := convergeRig(t)
	a := newFakeClient(t, h, tok, "A", "00000000000000AA", 0)
	b := newFakeClient(t, h, tok, "B", "00000000000000BB", 0)

	a.CreateItem("X", "X")
	a.CreateContext("home", "@home")
	a.CreateLink("LH", "X", "home")
	a.Sync()
	b.Sync()

	a.GoOffline()
	b.GoOffline()
	a.UnlinkContext("X", "home")
	b.advanceWall(time.Minute)
	b.DeleteItem("X")
	b.RestoreItem("X")
	b.touch("item_context", "LH", func(r map[string]any, _ string) { r["deleted_at"] = nil })
	a.GoOnline()
	b.GoOnline()
	reconcile(a, b)

	srv := serverState(t, h, tok)
	if srv["item|X"]["deleted_at"] != nil {
		t.Fatalf("X should be live: %v", srv["item|X"])
	}
	if srv["item_context|LH"]["deleted_at"] != nil {
		t.Fatal("LH should be live — B's restore is later (mandatory lost-tombstone pair)")
	}
	assertMirrorsAgree(t, h, tok, a, b)
	assertOutboxesEmpty(t, a, b)
}

func TestConvergeRetagVersusDeleteItem(t *testing.T) {
	run := func(t *testing.T, aFirst bool) {
		h, tok := convergeRig(t)
		a := newFakeClient(t, h, tok, "A", "00000000000000AA", 0)
		b := newFakeClient(t, h, tok, "B", "00000000000000BB", 0)

		a.CreateItem("X", "X")
		a.CreateContext("home", "@home")
		a.CreateContext("phone", "@phone")
		a.CreateLink("LH", "X", "home")
		a.Sync()
		b.Sync()

		a.GoOffline()
		b.GoOffline()
		a.UnlinkContext("X", "home")
		a.CreateLink("LP", "X", "phone")
		b.DeleteItem("X")
		a.GoOnline()
		b.GoOnline()

		order := []*fakeClient{a, b}
		if !aFirst {
			order = []*fakeClient{b, a}
		}
		for i := 0; i < 3; i++ {
			for _, c := range order {
				c.Sync()
			}
		}

		srv := serverState(t, h, tok)
		if srv["item|X"]["deleted_at"] == nil {
			t.Fatalf("X should be tombstoned: %v", srv["item|X"])
		}
		if srv["item_context|LH"]["deleted_at"] == nil {
			t.Fatal("LH should be tombstoned")
		}
		if srv["item_context|LP"] == nil || srv["item_context|LP"]["deleted_at"] != nil {
			t.Fatalf("LP should be live: %v", srv["item_context|LP"])
		}
		if srv["item_context|LP"]["item_id"] != "X" {
			t.Fatalf("LP.item_id = %v, want X", srv["item_context|LP"]["item_id"])
		}
		assertMirrorsAgree(t, h, tok, a, b)
		assertOutboxesEmpty(t, a, b)
	}
	t.Run("A first", func(t *testing.T) { run(t, true) })
	t.Run("B first", func(t *testing.T) { run(t, false) })
}

func TestConvergeRetagOntoAContextDeletedElsewhere(t *testing.T) {
	t.Run("subtest 1: the link survives against its tombstoned parent", func(t *testing.T) {
		h, tok := convergeRig(t)
		a := newFakeClient(t, h, tok, "A", "00000000000000AA", 0)
		b := newFakeClient(t, h, tok, "B", "00000000000000BB", 0)

		a.CreateItem("X", "X")
		a.CreateContext("CP", "@phone")
		a.Sync()
		b.Sync()

		a.GoOffline()
		b.GoOffline()
		a.CreateLink("LP", "X", "CP")
		b.touch("context", "CP", func(r map[string]any, ts string) { r["deleted_at"] = ts })
		a.GoOnline()
		b.GoOnline()
		reconcile(a, b)

		srv := serverState(t, h, tok)
		if srv["context|CP"]["deleted_at"] == nil {
			t.Fatal("CP should be tombstoned")
		}
		if srv["item_context|LP"] == nil || srv["item_context|LP"]["deleted_at"] != nil {
			t.Fatalf("LP should be live: %v", srv["item_context|LP"])
		}
		if srv["item_context|LP"]["context_id"] != "CP" {
			t.Fatalf("LP.context_id = %v, want CP", srv["item_context|LP"]["context_id"])
		}
		assertMirrorsAgree(t, h, tok, a, b)
		assertOutboxesEmpty(t, a, b)
	})

	t.Run("subtest 2: a same-name recreate redirects the link", func(t *testing.T) {
		h, tok := convergeRig(t)
		a := newFakeClient(t, h, tok, "A", "00000000000000AA", 0)
		b := newFakeClient(t, h, tok, "B", "00000000000000BB", 0)

		a.CreateItem("X", "X")
		a.CreateContext("CP", "@phone")
		a.Sync()
		b.Sync()

		a.GoOffline()
		b.GoOffline()
		a.CreateLink("LP", "X", "CP")
		b.touch("context", "CP", func(r map[string]any, ts string) { r["deleted_at"] = ts })
		b.CreateContext("CP2", "@phone")
		b.GoOnline()
		b.Sync() // CP's tombstone and CP2's creation resolve on the server FIRST
		a.GoOnline()
		reconcile(a, b)

		srv := serverState(t, h, tok)
		if srv["item_context|LP"]["context_id"] != "CP2" {
			t.Fatalf("LP.context_id = %v, want CP2 (the liveNameWinnerFor redirect)", srv["item_context|LP"]["context_id"])
		}
		for name, m := range map[string]map[string]map[string]any{"A": a.mirror, "B": b.mirror} {
			if m["item_context|LP"]["context_id"] != "CP2" {
				t.Fatalf("%s did not adopt the redirect: %v", name, m["item_context|LP"])
			}
		}
		assertMirrorsAgree(t, h, tok, a, b)
		assertOutboxesEmpty(t, a, b)
	})
}

func TestConvergeRetagAndTitleEditBothSurvive(t *testing.T) {
	h, tok := convergeRig(t)
	a := newFakeClient(t, h, tok, "A", "00000000000000AA", 0)
	b := newFakeClient(t, h, tok, "B", "00000000000000BB", 0)

	a.CreateItem("X", "orig")
	a.CreateContext("home", "@home")
	a.CreateContext("phone", "@phone")
	a.CreateLink("LH", "X", "home")
	a.Sync()
	b.Sync()

	a.GoOffline()
	b.GoOffline()
	a.UnlinkContext("X", "home")
	a.CreateLink("LP", "X", "phone")
	b.EditItemTitle("X", "renamed")
	bHLC := b.get("item", "X")["updated_at"]
	a.GoOnline()
	b.GoOnline()
	reconcile(a, b)

	srv := serverState(t, h, tok)
	if srv["item|X"]["title"] != "renamed" {
		t.Fatalf("title = %v, want renamed", srv["item|X"]["title"])
	}
	if srv["item|X"]["updated_at"] != bHLC {
		t.Fatalf("item updated_at = %v, want B's HLC %v — A pushed no item row", srv["item|X"]["updated_at"], bHLC)
	}
	if srv["item_context|LH"]["deleted_at"] == nil {
		t.Fatal("LH should be tombstoned")
	}
	if srv["item_context|LP"] == nil || srv["item_context|LP"]["deleted_at"] != nil {
		t.Fatalf("LP should be live: %v", srv["item_context|LP"])
	}
	assertMirrorsAgree(t, h, tok, a, b)
	assertOutboxesEmpty(t, a, b)
}

func TestConvergeContextOnlyEditNeverReopensACompletion(t *testing.T) {
	h, tok := convergeRig(t)
	a := newFakeClient(t, h, tok, "A", "00000000000000AA", 0)
	b := newFakeClient(t, h, tok, "B", "00000000000000BB", 0)

	a.CreateItem("X", "X")
	a.setItemStatus("X", "next_action")
	a.CreateContext("home", "@home")
	a.CreateContext("phone", "@phone")
	a.CreateLink("LH", "X", "home")
	a.Sync()
	b.Sync()

	a.GoOffline()
	b.GoOffline()
	b.setItemStatus("X", "done")
	bCompletedAt := b.get("item", "X")["completed_at"]
	a.advanceWall(time.Minute)
	a.UnlinkContext("X", "home")
	a.CreateLink("LP", "X", "phone")
	a.GoOnline()
	b.GoOnline()
	reconcile(a, b)

	srv := serverState(t, h, tok)
	if srv["item|X"]["status"] != "done" {
		t.Fatalf("status = %v, want done — A wrote no item row", srv["item|X"]["status"])
	}
	if srv["item|X"]["completed_at"] != bCompletedAt {
		t.Fatalf("completed_at = %v, want B's %v", srv["item|X"]["completed_at"], bCompletedAt)
	}
	if srv["item_context|LH"]["deleted_at"] == nil {
		t.Fatal("LH should be tombstoned")
	}
	if srv["item_context|LP"] == nil || srv["item_context|LP"]["deleted_at"] != nil {
		t.Fatalf("LP should be live: %v", srv["item_context|LP"])
	}
	assertMirrorsAgree(t, h, tok, a, b)
	assertOutboxesEmpty(t, a, b)
}

func TestConvergeTitleEditBeatsAnEarlierCompletion(t *testing.T) {
	h, tok := convergeRig(t)
	a := newFakeClient(t, h, tok, "A", "00000000000000AA", 0)
	b := newFakeClient(t, h, tok, "B", "00000000000000BB", 0)

	a.CreateItem("X", "orig")
	a.setItemStatus("X", "next_action")
	a.Sync()
	b.Sync()

	a.GoOffline()
	b.GoOffline()
	b.setItemStatus("X", "done")
	a.advanceWall(time.Minute)
	a.EditItemTitle("X", "new")
	a.GoOnline()
	b.GoOnline()
	reconcile(a, b)

	srv := serverState(t, h, tok)
	if srv["item|X"]["status"] != "next_action" {
		t.Fatalf("status = %v, want next_action (whole-row LWW, A's write is later)", srv["item|X"]["status"])
	}
	if srv["item|X"]["completed_at"] != nil {
		t.Fatalf("completed_at = %v, want nil", srv["item|X"]["completed_at"])
	}
	if srv["item|X"]["title"] != "new" {
		t.Fatalf("title = %v, want new", srv["item|X"]["title"])
	}
	assertMirrorsAgree(t, h, tok, a, b)
	assertOutboxesEmpty(t, a, b)
}

func TestConvergeCompletionBeatsAnEarlierTitleEdit(t *testing.T) {
	h, tok := convergeRig(t)
	a := newFakeClient(t, h, tok, "A", "00000000000000AA", 0)
	b := newFakeClient(t, h, tok, "B", "00000000000000BB", 0)

	a.CreateItem("X", "orig")
	a.setItemStatus("X", "next_action")
	a.Sync()
	b.Sync()

	a.GoOffline()
	b.GoOffline()
	a.EditItemTitle("X", "new")
	b.advanceWall(time.Minute)
	b.setItemStatus("X", "done")
	a.GoOnline()
	b.GoOnline()
	reconcile(a, b)

	srv := serverState(t, h, tok)
	if srv["item|X"]["status"] != "done" {
		t.Fatalf("status = %v, want done (whole-row LWW, B's write is later)", srv["item|X"]["status"])
	}
	if srv["item|X"]["title"] != "orig" {
		t.Fatalf("title = %v, want orig — A's edit lost to the later completion", srv["item|X"]["title"])
	}
	assertMirrorsAgree(t, h, tok, a, b)
	assertOutboxesEmpty(t, a, b)
}

// ===========================================================================
// M13: three shapes the Engage row menu makes reachable in one tap. No Go
// production file, no wire field and no tombstone path changes — these pin
// that the existing LWW/tombstone rules already cover them.
// ===========================================================================

// TestConvergeParkARepeatWhileTheOtherDeviceCompletesIt — A parks (someday) a
// weekly instance while B completes it and mints its successor, both offline,
// in each HLC order. Whichever write is later wins the source row whole (LWW);
// the minted successor is a SEPARATE row that neither write ever touches, so
// it stays live on both regardless of who wins. When A's park wins, the
// series ends up with two open (not done/trash) instances — the source
// (someday, still open) and the successor (next_action) — the duplicate state
// the amber ↻ marker already flags. No tombstone anywhere either way.
func TestConvergeParkARepeatWhileTheOtherDeviceCompletesIt(t *testing.T) {
	for _, bWinsRace := range []bool{false, true} {
		h, tok := convergeRig(t)
		a := newFakeClient(t, h, tok, "A", "00000000000000AA", 0)
		b := newFakeClient(t, h, tok, "B", "00000000000000BB", 0)

		a.createRecurringInstance("I", "water plants", "S",
			"FREQ=WEEKLY;INTERVAL=1;BYDAY=MO", "2026-03-02T14:00", nil)
		a.Sync()
		b.Sync()

		a.GoOffline()
		b.GoOffline()
		var minted string
		if bWinsRace {
			a.setItemStatus("I", "someday")
			b.advanceWall(time.Minute) // B's write is later
			minted = b.completeInstance("I", "2026-03-02")
		} else {
			minted = b.completeInstance("I", "2026-03-02")
			a.advanceWall(time.Minute) // A's write is later
			a.setItemStatus("I", "someday")
		}
		if minted == "" {
			t.Fatalf("bWinsRace=%v: expected a minted successor", bWinsRace)
		}
		a.GoOnline()
		b.GoOnline()
		reconcile(a, b)

		srv := serverState(t, h, tok)
		wantStatus := "done"
		if !bWinsRace {
			wantStatus = "someday"
		}
		if srv["item|I"]["status"] != wantStatus {
			t.Fatalf("bWinsRace=%v: I status = %v, want %v (last writer wins)", bWinsRace, srv["item|I"]["status"], wantStatus)
		}

		succ := srv["item|"+minted]
		if succ == nil || succ["deleted_at"] != nil {
			t.Fatalf("bWinsRace=%v: successor %s missing/tombstoned: %v", bWinsRace, minted, succ)
		}
		if succ["status"] != "next_action" {
			t.Fatalf("bWinsRace=%v: successor status = %v, want next_action — never touched by A's write", bWinsRace, succ["status"])
		}

		for k, r := range srv {
			if r["deleted_at"] != nil {
				t.Fatalf("bWinsRace=%v: unexpected tombstone on %s", bWinsRace, k)
			}
		}

		open := 0
		for k, r := range srv {
			if !strings.HasPrefix(k, "item|") || r["series_id"] != seriesUUID("S") {
				continue
			}
			if st := fmt.Sprint(r["status"]); st != "done" && st != "trash" {
				open++
			}
		}
		wantOpen := 1
		if !bWinsRace {
			wantOpen = 2 // the source (someday, still open) plus the successor
		}
		if open != wantOpen {
			t.Fatalf("bWinsRace=%v: open instances = %d, want %d", bWinsRace, open, wantOpen)
		}
		assertMirrorsAgree(t, h, tok, a, b)
		assertOutboxesEmpty(t, a, b)
	}
}

// TestConvergeParkOnOneDeviceRetagOnTheOther — A parks item X (someday); B
// adds a context to X, a context-only edit that writes no item row. The two
// writes touch different entities (the item row versus a new item_context
// row) so neither can clobber the other: both converge on X someday AND
// carrying B's new link.
func TestConvergeParkOnOneDeviceRetagOnTheOther(t *testing.T) {
	h, tok := convergeRig(t)
	a := newFakeClient(t, h, tok, "A", "00000000000000AA", 0)
	b := newFakeClient(t, h, tok, "B", "00000000000000BB", 0)

	a.CreateItem("X", "X")
	a.setItemStatus("X", "next_action")
	a.CreateContext("home", "@home")
	a.Sync()
	b.Sync()

	a.GoOffline()
	b.GoOffline()
	a.setItemStatus("X", "someday")
	b.CreateLink("LH", "X", "home")
	a.GoOnline()
	b.GoOnline()
	reconcile(a, b)

	srv := serverState(t, h, tok)
	if srv["item|X"]["status"] != "someday" {
		t.Fatalf("status = %v, want someday", srv["item|X"]["status"])
	}
	if srv["item_context|LH"] == nil || srv["item_context|LH"]["deleted_at"] != nil {
		t.Fatalf("LH should be live: %v", srv["item_context|LH"])
	}
	assertMirrorsAgree(t, h, tok, a, b)
	assertOutboxesEmpty(t, a, b)
}

// TestConvergeUnparkAndDelegateTheSameTask — A un-parks X to next_action; B
// delegates X (waiting_for + delegated_to: "Sam"), concurrent and offline.
// Both writes touch the SAME item row, so this is ordinary whole-row LWW —
// documented here so nobody expects a field-level merge. Whichever write is
// later wins the whole row: B's write wins with waiting_for + Sam; A's write
// wins with next_action and delegated_to at A's row's (untouched, "") value.
func TestConvergeUnparkAndDelegateTheSameTask(t *testing.T) {
	for _, bWins := range []bool{false, true} {
		h, tok := convergeRig(t)
		a := newFakeClient(t, h, tok, "A", "00000000000000AA", 0)
		b := newFakeClient(t, h, tok, "B", "00000000000000BB", 0)

		a.CreateItem("X", "X")
		a.setItemStatus("X", "someday")
		a.Sync()
		b.Sync()

		a.GoOffline()
		b.GoOffline()
		if bWins {
			a.setItemStatus("X", "next_action")
			b.advanceWall(time.Minute) // B's write is later
			b.SetItemFields("X", delegateFields("Sam"))
		} else {
			b.SetItemFields("X", delegateFields("Sam"))
			a.advanceWall(time.Minute) // A's write is later
			a.setItemStatus("X", "next_action")
		}
		a.GoOnline()
		b.GoOnline()
		reconcile(a, b)

		srv := serverState(t, h, tok)
		if bWins {
			if srv["item|X"]["status"] != "waiting_for" || srv["item|X"]["delegated_to"] != "Sam" {
				t.Fatalf("bWins: X = %v, want waiting_for + Sam", srv["item|X"])
			}
		} else {
			if srv["item|X"]["status"] != "next_action" {
				t.Fatalf("!bWins: status = %v, want next_action", srv["item|X"]["status"])
			}
			if srv["item|X"]["delegated_to"] != "" {
				t.Fatalf("!bWins: delegated_to = %v, want \"\" (A's row's value — the whole row is LWW)", srv["item|X"]["delegated_to"])
			}
		}
		assertMirrorsAgree(t, h, tok, a, b)
		assertOutboxesEmpty(t, a, b)
	}
}

// ===========================================================================
// M15: three test-only cases pinning that a task created directly — never
// having held `inbox` — round-trips and converges on the same LWW/tombstone
// rules every other row already uses. No Go production file changes.
// ===========================================================================

// TestConvergeDirectlyCreatedTasksRoundTripAtEveryEngageStatus — A creates
// three items that were NEVER `inbox`: a next_action (with a context link), a
// waiting_for with a who, and a someday. `store.Apply` shape-validates only —
// there is no cross-field check tying an item's FIRST status to `inbox` — so
// all three round-trip verbatim.
func TestConvergeDirectlyCreatedTasksRoundTripAtEveryEngageStatus(t *testing.T) {
	h, tok := convergeRig(t)
	a := newFakeClient(t, h, tok, "A", "00000000000000AA", 0)
	b := newFakeClient(t, h, tok, "B", "00000000000000BB", 0)

	a.CreateContext("home", "@home")
	a.create("item", map[string]any{
		"id": "N", "title": "next", "note": "", "status": "next_action",
		"project_id": nil, "completed_at": nil,
	})
	a.CreateLink("LN", "N", "home")
	a.create("item", map[string]any{
		"id": "W", "title": "waiting", "note": "", "status": "waiting_for",
		"project_id": nil, "completed_at": nil, "delegated_to": "Sam",
	})
	a.create("item", map[string]any{
		"id": "S", "title": "someday", "note": "", "status": "someday",
		"project_id": nil, "completed_at": nil,
	})
	a.Sync()
	b.Sync()

	for _, id := range []string{"N", "W", "S"} {
		if r := a.rejectionFor("item", id); r != "" {
			t.Fatalf("%s rejected: %q", id, r)
		}
	}

	srv := serverState(t, h, tok)
	want := map[string]string{"N": "next_action", "W": "waiting_for", "S": "someday"}
	for id, wantStatus := range want {
		row := srv["item|"+id]
		if row == nil {
			t.Fatalf("%s missing from server", id)
		}
		if row["status"] != wantStatus {
			t.Fatalf("%s status = %v, want %v", id, row["status"], wantStatus)
		}
		if row["created_at"] != row["updated_at"] {
			t.Fatalf("%s created_at != updated_at: %v vs %v", id, row["created_at"], row["updated_at"])
		}
	}
	if srv["item|W"]["delegated_to"] != "Sam" {
		t.Fatalf("W delegated_to = %v, want Sam", srv["item|W"]["delegated_to"])
	}
	if srv["item_context|LN"] == nil || srv["item_context|LN"]["deleted_at"] != nil {
		t.Fatalf("LN not live: %v", srv["item_context|LN"])
	}
	assertMirrorsAgree(t, h, tok, a, b)
	assertOutboxesEmpty(t, a, b)
}

// TestConvergeTwoDevicesAddTheSameTitleOfflineKeepsBothRows — A and B each
// create a task titled "Call Bob" offline, with distinct client-minted
// UUIDv7 ids. There is no server-side dedupe by title, so both rows land and
// stay live — the milestone deliberately does not warn about or merge them
// (E17).
func TestConvergeTwoDevicesAddTheSameTitleOfflineKeepsBothRows(t *testing.T) {
	h, tok := convergeRig(t)
	a := newFakeClient(t, h, tok, "A", "00000000000000AA", 0)
	b := newFakeClient(t, h, tok, "B", "00000000000000BB", 0)
	a.Sync()
	b.Sync()

	a.GoOffline()
	b.GoOffline()
	idA := ids.NewID()
	idB := ids.NewID()
	if idA == idB {
		t.Fatal("ids collided")
	}
	a.create("item", map[string]any{
		"id": idA, "title": "Call Bob", "note": "", "status": "next_action",
		"project_id": nil, "completed_at": nil,
	})
	b.create("item", map[string]any{
		"id": idB, "title": "Call Bob", "note": "", "status": "next_action",
		"project_id": nil, "completed_at": nil,
	})
	a.GoOnline()
	b.GoOnline()
	reconcile(a, b)

	if r := a.rejectionFor("item", idA); r != "" {
		t.Fatalf("A's row rejected: %q", r)
	}
	if r := b.rejectionFor("item", idB); r != "" {
		t.Fatalf("B's row rejected: %q", r)
	}

	srv := serverState(t, h, tok)
	for _, id := range []string{idA, idB} {
		row := srv["item|"+id]
		if row == nil || row["deleted_at"] != nil {
			t.Fatalf("%s missing or tombstoned: %v", id, row)
		}
		if row["title"] != "Call Bob" {
			t.Fatalf("%s title = %v, want Call Bob", id, row["title"])
		}
	}
	assertMirrorsAgree(t, h, tok, a, b)
	assertOutboxesEmpty(t, a, b)
}

// TestConvergeAddWithAContextAnotherDeviceJustDeleted — A creates a task
// linked to @home; concurrently and offline, B deletes @home (never having
// heard of A's new link, so its cascade cannot touch it). Both sync: @home is
// tombstoned, A's link is still LIVE, and the item is unchanged — the
// documented dangling-link state (E21), which `checkParents` accepts because
// a tombstoned parent still satisfies the FK.
func TestConvergeAddWithAContextAnotherDeviceJustDeleted(t *testing.T) {
	h, tok := convergeRig(t)
	a := newFakeClient(t, h, tok, "A", "00000000000000AA", 0)
	b := newFakeClient(t, h, tok, "B", "00000000000000BB", 0)

	a.CreateContext("home", "@home")
	a.Sync()
	b.Sync()

	a.GoOffline()
	b.GoOffline()
	itemID := ids.NewID()
	a.create("item", map[string]any{
		"id": itemID, "title": "water plants", "note": "", "status": "next_action",
		"project_id": nil, "completed_at": nil,
	})
	linkID := ids.NewID()
	a.CreateLink(linkID, itemID, "home")
	b.deleteContext("home")
	a.GoOnline()
	b.GoOnline()
	reconcile(a, b)

	srv := serverState(t, h, tok)
	if srv["context|home"]["deleted_at"] == nil {
		t.Fatalf("home not tombstoned: %v", srv["context|home"])
	}
	link := srv["item_context|"+linkID]
	if link == nil || link["deleted_at"] != nil {
		t.Fatalf("link not live: %v", link)
	}
	item := srv["item|"+itemID]
	if item == nil || item["deleted_at"] != nil {
		t.Fatalf("item missing or tombstoned: %v", item)
	}
	if item["title"] != "water plants" {
		t.Fatalf("item title = %v, want water plants", item["title"])
	}
	assertMirrorsAgree(t, h, tok, a, b)
	assertOutboxesEmpty(t, a, b)
}
