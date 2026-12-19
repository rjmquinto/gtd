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

// Review round 1.

func TestAFenceInsideAListItemHoldsItsItemLines(t *testing.T) {
	src := "- config:\n  ```yaml\n  - a\n  - b: [[X|y]]\n  ```\n# Next\n- task [[Page|alias]]\n"
	ns, _ := parsePage("P.md", src)
	want := "config:⏎```yaml⏎- a⏎- b: [[X|y]]⏎```\nNext\n  task alias ([[Page]])\n"
	if got := dump(ns); got != want {
		t.Errorf("backtick fence:\n%s\nwant\n%s", got, want)
	}
	src = "- note\n\n  ~~~\n  * x [[X|y]]\n\n  1. z\n  ~~~\n- next\n"
	ns, _ = parsePage("P.md", src)
	want = "note⏎⏎~~~⏎* x [[X|y]]⏎⏎1. z⏎~~~\nnext\n"
	if got := dump(ns); got != want {
		t.Errorf("tilde fence after a blank:\n%s\nwant\n%s", got, want)
	}
	// A fence that does not close at its own column inside the item is not
	// one: the lines after it stay items (the export's children).
	check(t, "unclosed", "- ```js\n  - child\n    ```\n- sibling\n", "```js\n  child⏎```\nsibling\n")
	check(t, "nested item fence", "- a\n  - ```\n    - in\n    ```\n  - b\n", "a\n  ```⏎- in⏎```\n  b\n")
}

func TestOnlyAnItemNumberedOneInterruptsText(t *testing.T) {
	check(t, "paragraph", "I was born in\n1984. Then stuff\n2) happened\n", "I was born in⏎1984. Then stuff⏎2) happened\n")
	check(t, "one interrupts", "Steps:\n1. first\n2. second\n", "Steps:\nfirst\nsecond\n")
	check(t, "empty one does not", "Steps:\n1.\n", "Steps:⏎1.\n")
	check(t, "in an item", "- I was born in\n  1984. Then stuff\n- next\n", "I was born in⏎1984. Then stuff\nnext\n")
	check(t, "lazy in an item", "- born in\n1984. Then\n", "born in⏎1984. Then\n")
	check(t, "nested one", "- a\n  1. nested\n  2. sibling\n", "a\n  nested\n  sibling\n")
	check(t, "siblings continue", "3. c\n4. d\n", "c\nd\n")
	check(t, "after a blank", "text\n\n7. seven\n", "text\nseven\n")
}

func TestTildeFencesAndTagsInLinkRewrites(t *testing.T) {
	cases := []struct{ in, want string }{
		{"x\n~~~\n[[A|b]]\n~~~\n[[C|d]]", "x\n~~~\n[[A|b]]\n~~~\nd ([[C]])"},
		{"  ~~~~\n  [[A|b]]\n  ~~~\n  ~~~~\n[[C|d]]", "  ~~~~\n  [[A|b]]\n  ~~~\n  ~~~~\nd ([[C]])"},
		{"~~~\n`\n~~~\n[[C|d]] `x`", "~~~\n`\n~~~\nd ([[C]]) `x`"},
		{"#[[Journal/2026-12-16]] #Journal/2026-12-16 #[[A/2026-02-30]]", "#2026-12-16 #2026-12-16 #[[A/2026-02-30]]"},
		{"`#Journal/2026-12-16`", "`#Journal/2026-12-16`"},
	}
	for _, c := range cases {
		if got := rewriteLinks(c.in); got != c.want {
			t.Errorf("rewriteLinks(%q) = %q, want %q", c.in, got, c.want)
		}
	}
	check(t, "frontmatter daily tag", "---\ntags: [Journal/2026-12-16, a b]\n---\n", "#2026-12-16 #[[a b]]\n")
}

func TestASplitMakesNoEmptyBlock(t *testing.T) {
	text := strings.Repeat("x", store.MaxTextRunes) + "\n\n\n\n \n\n" + "y"
	for i, p := range splitText(text, store.MaxTextRunes) {
		if strings.TrimSpace(p) == "" {
			t.Errorf("piece %d is blank", i)
		}
	}
	if got := splitText(text, store.MaxTextRunes); len(got) != 2 {
		t.Errorf("%d pieces, want 2", len(got))
	}
}
