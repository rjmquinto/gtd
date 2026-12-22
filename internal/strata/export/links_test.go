package export

import (
	"encoding/json"
	"os"
	"path/filepath"
	"testing"

	"gitea.internal.joshquinto.com/josh/gtd/internal/strata/store"
)

func TestLinksMatchTheClientFixture(t *testing.T) {
	raw, err := os.ReadFile(filepath.Join("testdata", "links_fixture.json"))
	if err != nil {
		t.Fatal(err)
	}
	var fx struct {
		Parse []struct {
			Text   string `json:"text"`
			Tokens []struct {
				Type, Title, Raw string
			} `json:"tokens"`
		} `json:"parse"`
		Keys []struct{ Title, Key, ID string } `json:"keys"`
	}
	if err := json.Unmarshal(raw, &fx); err != nil {
		t.Fatal(err)
	}
	if len(fx.Parse) < 10 || len(fx.Keys) < 5 {
		t.Fatal("fixture too small")
	}
	for _, c := range fx.Parse {
		got := ParseLinks(c.Text)
		if len(got) != len(c.Tokens) {
			t.Errorf("%q: %d tokens, want %d (%+v)", c.Text, len(got), len(c.Tokens), got)
			continue
		}
		for i, w := range c.Tokens {
			ty := map[TokenKind]string{TokLink: "link", TokTag: "tag"}[got[i].Kind]
			if ty != w.Type || got[i].Title != w.Title || got[i].Raw != w.Raw || c.Text[got[i].Start:got[i].End] != w.Raw {
				t.Errorf("%q token %d: %+v, want %+v", c.Text, i, got[i], w)
			}
		}
	}
	for _, k := range fx.Keys {
		if TitleKey(k.Title) != k.Key || PageIDFor(k.Title) != k.ID {
			t.Errorf("%q: key %q id %q, want %q %q", k.Title, TitleKey(k.Title), PageIDFor(k.Title), k.Key, k.ID)
		}
	}
}

func TestLinksToRenamedFilesAreRewritten(t *testing.T) {
	page := func(title string, created int) store.Page { return pg(PageIDFor(title), title, created) }
	pages := []store.Page{
		page("Meeting: Q1", 0),     // file "Meeting Q1"
		page("Deep Learning", 1),   // same name
		page("CON", 2),             // "CON_"
		page("Notes", 3),           // "Notes"
		page("2026-12-16", 5),      // daily
		page("Projects/Strata", 6), // folders: name "Projects/Strata"
		page("C# tips", 7),         // "C tips"
		// Notes's key at another id (a page renamed into it): its file is
		// "notes (2)", and links still open the page at their own id.
		pg("t-other", "notes", 8),
	}
	text := "see [[Meeting: Q1]], [[meeting:   q1]] and #[[Meeting: Q1]]\n" +
		"[[Deep Learning]] [[deep learning]] #CON #[[con]] [[CON]]\n" +
		"[[Notes]] [[notes]] [[2026-12-16]] [[Projects/Strata]] #Projects/Strata\n" +
		"[[C# tips]] [[Nowhere]] #nowhere - [[Meeting: Q1]]"
	blocks := []store.Block{blk("b", PageIDFor("Deep Learning"), nil, "a0", text)}
	var body string
	for _, f := range Build(pages, blocks) {
		if f.Path == "Deep Learning.md" {
			body = string(f.Body)
		}
	}
	// Tags (M39) are no links to pages: they stay exactly as typed.
	want := "- see [[Meeting Q1|Meeting: Q1]], [[Meeting Q1|meeting:   q1]] and #[[Meeting: Q1]]\n" +
		"  [[Deep Learning]] [[Deep Learning|deep learning]] #CON #[[con]] [[CON_|CON]]\n" +
		"  [[Notes]] [[Notes|notes]] [[2026-12-16]] [[Projects/Strata]] #Projects/Strata\n" +
		"  [[C tips|C# tips]] [[Nowhere]] #nowhere - [[Meeting Q1|Meeting: Q1]]\n"
	if body != want {
		t.Fatalf("body:\n%s\nwant\n%s", body, want)
	}
	// Rewriting comes before escaping: a line that starts with a marker is
	// still escaped, and its link still rewritten.
	got := string(render("p", []store.Block{blk("x", "p", nil, "a0", "a\n- [[Meeting: Q1]]")},
		linkRewriter(pages[:1], map[string]string{pages[0].ID: "Meeting Q1"})))
	if got != "- a\n  \\- [[Meeting Q1|Meeting: Q1]]\n" {
		t.Errorf("escaped rewrite: %q", got)
	}
	// Only a key match (no page at the link's id): the oldest such page.
	renamed := []store.Page{pg("t-x", "Old Name", 0), pg("t-y", "old name", 1)}
	if got := linkRewriter(renamed, map[string]string{"t-x": "Old Name", "t-y": "old name (2)"})("[[OLD NAME]]"); got != "[[Old Name|OLD NAME]]" {
		t.Errorf("key match: %q", got)
	}
}
