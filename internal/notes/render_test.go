package notes

import (
	"strings"
	"testing"
	"time"
)

var day = time.Date(2026, 11, 20, 9, 30, 0, 0, time.UTC)

func TestRenderWritesFrontmatterAndNoteVerbatim(t *testing.T) {
	got := string(Render(Page{
		ID: "0190-abc", Title: "Patent US 9,999,999", Note: "Claims 1-3 look close.\n\nhttps://patents.google.com/patent/US9999999",
		Captured: day, ProjectTitle: "Prior-art search",
	}))
	want := "---\n" +
		"gtd_id: \"0190-abc\"\n" +
		"title: \"Patent US 9,999,999\"\n" +
		"captured: 2026-11-20\n" +
		"project: \"Prior-art search\"\n" +
		"tags: [inbox]\n" +
		"---\n" +
		"Claims 1-3 look close.\n\nhttps://patents.google.com/patent/US9999999\n"
	if got != want {
		t.Fatalf("Render:\n%s\nwant:\n%s", got, want)
	}
}

func TestRenderKeepsAnEmptyNoteEmpty(t *testing.T) {
	got := string(Render(Page{ID: "x", Title: "t", Captured: day}))
	if !strings.HasSuffix(got, "tags: [inbox]\n---\n") {
		t.Fatalf("empty note should end at the frontmatter, got %q", got)
	}
}

func TestRenderQuotesTitlesWithColonsAndQuotes(t *testing.T) {
	got := string(Render(Page{ID: "x", Title: "Re: \"deep\" nets\nline two\\", Captured: day, ProjectTitle: "a: b"}))
	for _, want := range []string{
		`title: "Re: \"deep\" nets\nline two\\"` + "\n",
		`project: "a: b"` + "\n",
	} {
		if !strings.Contains(got, want) {
			t.Errorf("missing %q in\n%s", want, got)
		}
	}
	// The frontmatter is still exactly two fences: no raw newline escaped the quotes.
	if n := strings.Count(got, "\n---\n"); n != 1 || !strings.HasPrefix(got, "---\n") {
		t.Fatalf("frontmatter fences broken:\n%s", got)
	}
}

func TestRenderOmitsProjectWhenNone(t *testing.T) {
	if strings.Contains(string(Render(Page{ID: "x", Title: "t", Captured: day})), "project:") {
		t.Fatal("project key rendered for a reference with no project")
	}
}

func TestSafeTitleStripsPathAndWikiCharacters(t *testing.T) {
	cases := map[string]string{
		`a/b\c:d*e?f"g<h>i|j#k^l[m]n{o}p`: "abcdefghijklmnop",
		"  ..hidden  file\t\nname  ":      "hidden file name",
		"tab\x00null\x1bctl":              "tabnullctl",
		"zero​width":                      "zerowidth",
		"Über café 特許":                    "Über café 特許",
		"../../etc/passwd":                "etcpasswd",
	}
	for in, want := range cases {
		if got := SafeTitle(in); got != want {
			t.Errorf("SafeTitle(%q) = %q, want %q", in, got, want)
		}
	}
}

func TestSafeTitleCutsOnARuneBoundary(t *testing.T) {
	got := SafeTitle(strings.Repeat("特", 200))
	if got != strings.Repeat("特", maxNameRunes) {
		t.Fatalf("got %d runes", len([]rune(got)))
	}
}

func TestSafeTitleFallsBackToUntitled(t *testing.T) {
	for _, in := range []string{"", "   ", "///", "...", "#[]"} {
		if got := SafeTitle(in); got != "Untitled" {
			t.Errorf("SafeTitle(%q) = %q, want Untitled", in, got)
		}
	}
}
