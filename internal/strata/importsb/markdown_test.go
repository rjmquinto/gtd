package importsb

import (
	"strings"
	"testing"
	"unicode/utf8"

	"gitea.internal.joshquinto.com/josh/gtd/internal/strata/store"
)

// dump draws a tree one block a line: two spaces a level, the text with
// "\n" written as ⏎, and "[code]" for a fenced block.
func dump(ns []*Node) string {
	var b strings.Builder
	var walk func([]*Node, int)
	walk = func(ns []*Node, d int) {
		for _, n := range ns {
			b.WriteString(strings.Repeat("  ", d))
			if n.Code {
				b.WriteString("[code]")
			}
			b.WriteString(strings.ReplaceAll(n.Text, "\n", "⏎"))
			b.WriteString("\n")
			walk(n.Children, d+1)
		}
	}
	walk(ns, 0)
	return b.String()
}

func check(t *testing.T, name, src, want string) {
	t.Helper()
	got := dump(Parse(src))
	want = strings.TrimPrefix(want, "\n")
	if got != want {
		t.Errorf("%s:\n--- got\n%s--- want\n%s", name, got, want)
	}
}

func TestHeadingsNestIncludingSkippedLevels(t *testing.T) {
	check(t, "nest", `# One
intro
### Three
deep
## Two
mid
# Again
#tag is not a heading
#
`, `
One
  intro
  Three
    deep
  Two
    mid
Again
  #tag is not a heading⏎#
`)
	check(t, "closing hashes and indent", "  ## Title ##\ntext\n## C#\n", `
Title
  text
C#
`)
}

func TestListsNestUnderHeadingsAndKeepTaskItemsAsTyped(t *testing.T) {
	check(t, "lists", `# Tasks
- [ ] buy milk
  - [x] done sub
    1. ordered deep
- plain
* star
  + plus child

after the list
## Sub
1) first
2) second
`, `
Tasks
  [ ] buy milk
    [x] done sub
      ordered deep
  plain
  star
    plus child
  after the list
  Sub
    first
    second
`)
	check(t, "four-space and tab indents", "- a\n    - b\n\t- c\n- d\n", `
a
  b
  c
d
`)
}

func TestListItemContinuationLines(t *testing.T) {
	check(t, "continuation", `- first
  second line
lazy line

  after a blank
- next

  - child

  para in next
`, `
first⏎second line⏎lazy line⏎⏎after a blank
next
  child
  para in next
`)
	check(t, "loose list drops the blank", "- a\n\n- b\n", "a\nb\n")
	check(t, "empty item", "-\n  - child\n", "\n\n  child\n")
	check(t, "heading ends a list", "- a\n# H\n- b\n", "a\nH\n  b\n")
}

func TestFrontmatterIsTheFirstBlockWithTags(t *testing.T) {
	check(t, "inline list", `---
status: next
tags: [gtd, "project x", "#ref"]
captured: 2026-12-16
---
# Body
`, `
status: next⏎#gtd #[[project x]] #ref⏎captured: 2026-12-16
Body
`)
	check(t, "yaml list", "---\ntags:\n  - a\n  - b/c\n---\ntext\n", "#a #b/c\ntext\n")
	check(t, "single tag", "---\ntags: solo\n---\n", "#solo\n")
	check(t, "empty frontmatter left out", "---\n---\ntext\n", "text\n")
	check(t, "no closing fence is text", "---\nnot: fm\n", "---⏎not: fm\n")
}

func TestFencedCodeIsOneBlockAndItsLinksStay(t *testing.T) {
	src := "intro [[A|b]]\n```js\n- not an item\n\n[[Page|alias]] # not a heading\n```\n~~~\nx\n~~~~\nafter"
	nodes := Parse(src)
	rewriteTree(nodes)
	got := dump(nodes)
	want := "intro b ([[A]])\n[code]```js⏎- not an item⏎⏎[[Page|alias]] # not a heading⏎```\n[code]~~~⏎x⏎~~~~\nafter\n"
	if got != want {
		t.Errorf("got\n%s\nwant\n%s", got, want)
	}
	check(t, "unclosed fence runs to the end", "```\na\n\nb", "[code]```⏎a⏎⏎b\n")
}

func TestParagraphsTablesAndQuotesAreBlocks(t *testing.T) {
	check(t, "blocks", `A paragraph
over two lines

| a | b |
|---|---|
| 1 | 2 |

> a quote
> more

<div>html</div>
Setext
===
`, `
A paragraph⏎over two lines
| a | b |⏎|---|---|⏎| 1 | 2 |
> a quote⏎> more
<div>html</div>⏎Setext⏎===
`)
}

func TestAnOversizedBlockIsSplit(t *testing.T) {
	para := strings.Repeat("x", 12000)
	src := "- " + para + "\n\n  " + para + "\n\n  " + strings.Repeat("y", 25000) + "\n  - child\n"
	ns, splits := parsePage("Big.md", src)
	if len(splits) != 1 || splits[0].Path != "Big.md" {
		t.Fatalf("splits = %+v", splits)
	}
	if len(ns) != splits[0].Pieces || len(ns) != 4 {
		t.Fatalf("%d top blocks, want 4 (12000, 12000, 20000, 5000 runes)", len(ns))
	}
	total := 0
	for i, n := range ns {
		c := utf8.RuneCountInString(n.Text)
		if c > store.MaxTextRunes {
			t.Errorf("piece %d has %d runes", i, c)
		}
		total += c
		if (len(n.Children) > 0) != (i == len(ns)-1) {
			t.Errorf("piece %d children = %d; the child goes under the last piece", i, len(n.Children))
		}
	}
	if total != 12000*2+25000 {
		t.Errorf("total %d runes", total)
	}
	if got := splitText("a\nb", 1); strings.Join(got, "|") != "a|b" {
		t.Errorf("split at line ends: %q", got)
	}
}

func TestLinkRewrites(t *testing.T) {
	cases := []struct{ in, want string }{
		{"[[Page]]", "[[Page]]"},
		{"[[Page|alias]]", "alias ([[Page]])"},
		{"[[Page|page]]", "[[Page]]"},
		{"[[Page#Header]]", "[[Page]]"},
		{"[[Page@123]]", "[[Page]]"},
		{"[[Page$anchor]]", "[[Page]]"},
		{"[[Page#Header|alias]]", "alias ([[Page]])"},
		{"[[Page#Header|Page]]", "[[Page]]"},
		{"[[Journal/2026-12-16]]", "[[2026-12-16]]"},
		{"[[Journal/2026-12-16|Tuesday]]", "Tuesday ([[2026-12-16]])"},
		{"[[Journal/2026-02-30]]", "[[Journal/2026-02-30]]"},
		{"[[#Local header]]", "Local header"},
		{"#tag and #[[multi word]] stay", "#tag and #[[multi word]] stay"},
		{"see `[[Page|alias]]` and [[B|c]]", "see `[[Page|alias]]` and c ([[B]])"},
		{"``a ` [[X|y]] ``", "``a ` [[X|y]] ``"},
		{"`unclosed [[X|y]]", "`unclosed y ([[X]])"},
		{"two [[a|b]] [[c#d]]", "two b ([[a]]) [[c]]"},
	}
	for _, c := range cases {
		if got := rewriteLinks(c.in); got != c.want {
			t.Errorf("rewriteLinks(%q) = %q, want %q", c.in, got, c.want)
		}
	}
}

func TestDedentAndIndent(t *testing.T) {
	if got := dedent("\tx", 2); got != "  x" {
		t.Errorf("dedent tab = %q", got)
	}
	if got := dedent("    x", 2); got != "  x" {
		t.Errorf("dedent spaces = %q", got)
	}
	if c, _ := indentOf("  \tx"); c != 4 {
		t.Errorf("indentOf = %d", c)
	}
}
