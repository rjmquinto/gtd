package importsb

import (
	"fmt"
	"math/rand"
	"regexp"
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
		// Tags (M39) import exactly as typed, a "…/YYYY-MM-DD" one too.
		{"#[[Journal/2026-12-16]] #Journal/2026-12-16 #[[A/2026-02-30]]", "#[[Journal/2026-12-16]] #Journal/2026-12-16 #[[A/2026-02-30]]"},
		{"[[Journal/2026-12-16]] #[[Journal/2026-12-16]]", "[[2026-12-16]] #[[Journal/2026-12-16]]"},
		{"`#Journal/2026-12-16`", "`#Journal/2026-12-16`"},
	}
	for _, c := range cases {
		if got := rewriteLinks(c.in); got != c.want {
			t.Errorf("rewriteLinks(%q) = %q, want %q", c.in, got, c.want)
		}
	}
	check(t, "frontmatter daily tag", "---\ntags: [Journal/2026-12-16, a b]\n---\n", "#Journal/2026-12-16 #[[a b]]\n")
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

// Review round 2.

func TestFencesAndTextOfAParentItemAfterItsChildren(t *testing.T) {
	src := "- a\n  - b\n\n  ```bash\n  echo [[X|y]]\n  - not an item\n  ```\n\n# Next\n- c [[P#h]]\n"
	ns, _ := parsePage("P.md", src)
	want := "a\n  b\n  ```bash⏎echo [[X|y]]⏎- not an item⏎```\nNext\n  c [[P]]\n"
	if got := dump(ns); got != want {
		t.Errorf("after a blank:\n%s\nwant\n%s", got, want)
	}
	check(t, "no blank", "- a\n  - b\n  ```\n  x\n  ```\n  - c\n", "a\n  b\n  ```⏎x⏎```\n  c\n")
	check(t, "parent text after a child", "- a\n  - b\n  more of a\n  and more\n\n  again\n  - c\n", "a\n  b⏎more of a⏎and more\n  again\n  c\n")
	check(t, "lazy goes to the deepest", "- a\n  - b\nlazy\n", "a\n  b⏎lazy\n")
}

func TestABlockStartLeftOfAnItemEndsIt(t *testing.T) {
	check(t, "break", "- a\n---\n", "a\n---\n")
	check(t, "quote", "- a\n> q\n", "a\n> q\n")
	check(t, "table", "- a\n| t |\n", "a\n| t |\n")
	check(t, "quote at the column stays", "- a\n  > q\n", "a⏎> q\n")
}

func TestIndentedCodeIsCode(t *testing.T) {
	src := "text\n\n    if [[ -f $x ]]; then\n\n      echo [[A|b]]\n    fi\n\nafter [[A|b]]\n"
	ns, _ := parsePage("P.md", src)
	want := "text\n[code]    if [[ -f $x ]]; then⏎⏎      echo [[A|b]]⏎    fi\nafter b ([[A]])\n"
	if got := dump(ns); got != want {
		t.Errorf("got\n%s\nwant\n%s", got, want)
	}
	check(t, "a lazy paragraph line is not code", "text\n    more\n", "text⏎    more\n")
}

func TestQuotedTagsKeepTheirCommas(t *testing.T) {
	check(t, "quoted", "---\ntags: [\"a, b\", 'c, d', e]\n---\n", "#[[a, b]] #[[c, d]] #e\n")
	check(t, "bare quoted", "---\ntags: \"a, b\"\n---\n", "#[[a, b]]\n")
}

// TestHeadingsAndFencesInGeneratedPages: for random pages mixing headings,
// paragraphs, nested lists, blank lines and fences (top-level and inside
// items), every heading line outside a fence becomes a heading block, no
// fence content becomes a heading, and no code block holds a line from
// outside a fence.
func TestHeadingsAndFencesInGeneratedPages(t *testing.T) {
	rng := rand.New(rand.NewSource(7))
	for page := 0; page < 3000; page++ {
		var lines []string
		tok := 0
		next := func() string { tok++; return fmt.Sprintf("t%d", tok) }
		var headings, outside, inside []string
		fenceOf := map[string]string{} // a fence line's token → its fence's
		fenceLines := func(col int, char string) {
			pad := strings.Repeat(" ", col)
			id := next()
			lines = append(lines, pad+char+id)
			for k := rng.Intn(4); k >= 0; k-- {
				x := next()
				inside = append(inside, x)
				fenceOf[x] = id
				switch rng.Intn(4) {
				case 0:
					lines = append(lines, pad+"- "+x)
				case 1:
					lines = append(lines, pad+"# "+x)
				case 2:
					lines = append(lines, "")
					inside = inside[:len(inside)-1]
				default:
					lines = append(lines, pad+"  1. "+x+" [[A|b]]")
				}
			}
			lines = append(lines, pad+char)
		}
		for el := rng.Intn(10) + 1; el > 0; el-- {
			if rng.Intn(3) == 0 {
				lines = append(lines, "")
			}
			switch rng.Intn(5) {
			case 0:
				x := next()
				headings, outside = append(headings, x), append(outside, x)
				lines = append(lines, strings.Repeat("#", rng.Intn(3)+1)+" "+x)
			case 1:
				x := next()
				outside = append(outside, x)
				lines = append(lines, "para "+x)
			case 2:
				fenceLines(0, []string{"```", "~~~"}[rng.Intn(2)])
			default:
				cols := []int{0} // the content columns of the open items
				for it := rng.Intn(5) + 1; it > 0; it-- {
					// cols[d] is where an item at depth d starts: the content
					// column of the last item one level up.
					depth := rng.Intn(min(len(cols), 4))
					cols = cols[:depth+1]
					x := next()
					outside = append(outside, x)
					marker := []string{"- ", "* "}[rng.Intn(2)]
					lines = append(lines, strings.Repeat(" ", cols[depth])+marker+"item "+x)
					cols = append(cols, cols[depth]+len(marker))
					switch rng.Intn(5) {
					case 0:
						y := next()
						outside = append(outside, y)
						lines = append(lines, strings.Repeat(" ", cols[depth+1])+"more "+y)
					case 1:
						if rng.Intn(2) == 0 {
							lines = append(lines, "")
						}
						fenceLines(cols[depth+1], []string{"```", "~~~"}[rng.Intn(2)])
					case 2:
						lines = append(lines, "")
					}
				}
			}
		}
		src := strings.Join(lines, "\n") + "\n"
		ns, _ := parsePage("P.md", src)
		var all []*Node
		var walk func([]*Node)
		walk = func(ns []*Node) {
			for _, n := range ns {
				all = append(all, n)
				walk(n.Children)
			}
		}
		walk(ns)
		has := func(text, x string) bool {
			return regexp.MustCompile(`\b` + x + `\b`).MatchString(text)
		}
		for _, h := range headings {
			found := false
			for _, n := range all {
				if n.Heading > 0 && n.Text == h {
					found = true
				}
			}
			if !found {
				t.Fatalf("heading %s is not a heading block in\n%s\ngot\n%s", h, src, dump(ns))
			}
		}
		for _, n := range all {
			if n.Code {
				for _, x := range outside {
					if has(n.Text, x) {
						t.Fatalf("code block holds %s from outside a fence in\n%s\ngot\n%s", x, src, dump(ns))
					}
				}
			}
			if n.Heading > 0 {
				for _, x := range inside {
					if has(n.Text, x) {
						t.Fatalf("fence line %s became a heading in\n%s\ngot\n%s", x, src, dump(ns))
					}
				}
			}
			for _, x := range inside {
				if has(n.Text, x) && !has(n.Text, fenceOf[x]) {
					t.Fatalf("fence line %s is not in its fence's block %s in\n%s\ngot\n%s", x, fenceOf[x], src, dump(ns))
				}
				if has(n.Text, x) && strings.Contains(n.Text, x+" ([[A]])") {
					t.Fatalf("a link in a fence was rewritten (%s) in\n%s\ngot\n%s", x, src, dump(ns))
				}
			}
		}
	}
}

func TestBacktickFencesAreFoundByLines(t *testing.T) {
	cases := []struct{ in, want string }{
		// The fence's backtick count differs from any inline run inside it.
		{"```\n`` [[A|b]]\n```\n[[C|d]]", "```\n`` [[A|b]]\n```\nd ([[C]])"},
		{"  ````sh\n  [[A|b]] ```\n  ````\n[[C|d]]", "  ````sh\n  [[A|b]] ```\n  ````\nd ([[C]])"},
		{"```\nunclosed [[A|b]]", "```\nunclosed [[A|b]]"},
		{"``` x ` y\n[[A|b]]", "``` x ` y\nb ([[A]])"},
	}
	for _, c := range cases {
		if got := rewriteLinks(c.in); got != c.want {
			t.Errorf("rewriteLinks(%q) = %q, want %q", c.in, got, c.want)
		}
	}
}

// Review round 3.

func TestAWhitespaceBlockOverTheBoundKeepsItsChildren(t *testing.T) {
	var splits []int
	ns := boundTree([]*Node{{Text: strings.Repeat(" 　\n", store.MaxTextRunes), Children: []*Node{{Text: "child"}}}},
		func(n int) { splits = append(splits, n) })
	if got := dump(ns); got != "\n  child\n" || len(splits) != 1 {
		t.Errorf("got %q, splits %v", got, splits)
	}
}

func TestAnEmptyItemFollowedByText(t *testing.T) {
	check(t, "text at the column", "-\n  text\n", "text\n")
	check(t, "after a blank", "-\n\n  text\n", "text\n")
	check(t, "not lazy", "-\nplain text\n", "\n\nplain text\n")
	check(t, "child", "-\n  - child\n", "\n\n  child\n")
	check(t, "the export's blank first line", "- &#10;\n  text\n", "⏎text\n")
}

func TestIndentedCodeInAnItemKeepsItsLinks(t *testing.T) {
	src := "- a [[A|b]]\n\n      if [[ -f $x ]]; then\n\n        echo\n      fi\n  after [[C|d]]\n"
	ns, _ := parsePage("P.md", src)
	want := "a b ([[A]])⏎⏎    if [[ -f $x ]]; then⏎⏎      echo⏎    fi⏎after d ([[C]])\n"
	if got := dump(ns); got != want {
		t.Errorf("own text:\n%s\nwant\n%s", got, want)
	}
	// Four past the nested item's column: code in b.
	src = "- a\n  - b\n\n        [[ -n $y ]]\n"
	ns, _ = parsePage("P.md", src)
	if got := dump(ns); got != "a\n  b⏎⏎    [[ -n $y ]]\n" {
		t.Errorf("code in the nested item:\n%s", got)
	}
	// Four past the parent's column, after its child: a paragraph under it.
	src = "- a\n  - b\n\n  x\n\n      [[ -n $y ]]\n"
	ns, _ = parsePage("P.md", src)
	if got := dump(ns); got != "a\n  b\n  x\n      [[ -n $y ]]\n" {
		t.Errorf("a paragraph under the item:\n%s", got)
	}
	if got := rewriteLinks("x\n    [[A|b]]"); got != "x\n    b ([[A]])" {
		t.Errorf("an indented continuation is not code: %q", got)
	}
}

// Review round 4.

func TestEmbedsAndIndentedFenceLines(t *testing.T) {
	cases := []struct{ in, want string }{
		{"![[diagram.png|400]] ![[Page#Head]] [[A|b]]", "![[diagram.png|400]] ![[Page#Head]] b ([[A]])"},
		{"para\n    ```\n[[A|b]]", "para\n    ```\nb ([[A]])"},
		{"   ```\n[[A|b]]\n   ```\n[[C|d]]", "   ```\n[[A|b]]\n   ```\nd ([[C]])"},
	}
	for _, c := range cases {
		if got := rewriteLinks(c.in); got != c.want {
			t.Errorf("rewriteLinks(%q) = %q, want %q", c.in, got, c.want)
		}
	}
}
