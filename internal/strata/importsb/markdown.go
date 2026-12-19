package importsb

// A small line-based Markdown reader: just enough structure to turn a
// SilverBullet page into an outline (see the package doc for the mapping).
// It is not a CommonMark parser and needs none: whatever it does not
// recognize stays in a block's text as typed.

import (
	"regexp"
	"strings"
	"unicode/utf8"

	"gitea.internal.joshquinto.com/josh/gtd/internal/strata/export"
)

// Node is one block of a parsed page.
type Node struct {
	Text     string
	Code     bool // a fenced code block: its links are left alone
	Children []*Node
}

// tabStop is CommonMark's: a tab advances to the next multiple of four.
const tabStop = 4

// indentOf returns the columns of a line's leading spaces and tabs and
// the byte offset where they end.
func indentOf(l string) (cols, end int) {
	for end < len(l) {
		switch l[end] {
		case ' ':
			cols++
		case '\t':
			cols = (cols/tabStop + 1) * tabStop
		default:
			return cols, end
		}
		end++
	}
	return cols, end
}

// dedent removes up to n columns of leading whitespace. A tab that spans
// column n leaves its remainder as spaces.
func dedent(l string, n int) string {
	col := 0
	for i := 0; i < len(l); i++ {
		if col >= n {
			return l[i:]
		}
		switch l[i] {
		case ' ':
			col++
		case '\t':
			next := (col/tabStop + 1) * tabStop
			if next > n {
				return strings.Repeat(" ", next-n) + l[i+1:]
			}
			col = next
		default:
			return l[i:]
		}
	}
	return ""
}

func blank(l string) bool { return strings.TrimLeft(l, " \t") == "" }

// listItem is a list item's line: the marker's indent, the column its
// content starts at, and its first line of text.
type listItem struct {
	indent, content int
	text            string
}

var orderedMarker = regexp.MustCompile(`^[0-9]{1,9}[.)]`)

// parseItem reads a bullet ("-", "*", "+") or ordered ("1.", "1)") list
// item. The marker is followed by a space, a tab or the end of the line;
// the content column is after one to four columns of whitespace (one when
// the item is empty or five or more follow, as CommonMark has it).
func parseItem(l string) (listItem, bool) {
	indent, at := indentOf(l)
	rest := l[at:]
	if isThematicBreak(rest) {
		return listItem{}, false
	}
	var mlen int
	switch {
	case rest != "" && strings.ContainsRune("-*+", rune(rest[0])):
		mlen = 1
	default:
		m := orderedMarker.FindString(rest)
		if m == "" {
			return listItem{}, false
		}
		mlen = len(m)
	}
	after := rest[mlen:]
	if after != "" && after[0] != ' ' && after[0] != '\t' {
		return listItem{}, false
	}
	col := indent + mlen
	ws, wend := 0, 0
	for wend < len(after) && (after[wend] == ' ' || after[wend] == '\t') {
		if after[wend] == ' ' {
			ws++
		} else {
			ws = ((col+ws)/tabStop+1)*tabStop - col
		}
		wend++
	}
	text := after[wend:]
	switch {
	case text == "":
		return listItem{indent, col + 1, ""}, true
	case ws >= 5:
		// Indented code inside the item: the content column is one past the
		// marker and the rest of the whitespace is the text's.
		return listItem{indent, col + 1, dedent(after, 1)}, true
	}
	return listItem{indent, col + ws, text}, true
}

// isThematicBreak: three or more of one of "-", "*", "_", spaces and tabs
// between ("---", "* * *").
func isThematicBreak(s string) bool {
	s = strings.TrimRight(s, " \t")
	if s == "" || !strings.ContainsRune("-*_", rune(s[0])) {
		return false
	}
	n := 0
	for _, r := range s {
		switch {
		case r == rune(s[0]):
			n++
		case r == ' ' || r == '\t':
		default:
			return false
		}
	}
	return n >= 3
}

var (
	atxHeading    = regexp.MustCompile(`^ {0,3}(#{1,6})[ \t]+(.*)$`)
	closingHashes = regexp.MustCompile(`(?:^|[ \t]+)#+$`)
)

// parseHeading reads an ATX heading: one to six "#" then a space or tab
// (so "#tag", and "#" alone, are not one). The text drops an optional
// closing "#" run.
func parseHeading(l string) (level int, text string, ok bool) {
	m := atxHeading.FindStringSubmatch(l)
	if m == nil {
		return 0, "", false
	}
	text = closingHashes.ReplaceAllString(strings.TrimRight(m[2], " \t"), "")
	return len(m[1]), strings.TrimRight(text, " \t"), true
}

// fence is an opening code fence: its character and length.
type fence struct {
	char byte
	n    int
}

func parseFence(l string) (fence, bool) {
	indent, at := indentOf(l)
	if indent > 3 {
		return fence{}, false
	}
	rest := l[at:]
	if len(rest) < 3 || (rest[0] != '`' && rest[0] != '~') {
		return fence{}, false
	}
	n := len(rest) - len(strings.TrimLeft(rest, rest[:1]))
	if n < 3 || (rest[0] == '`' && strings.Contains(rest[n:], "`")) {
		return fence{}, false
	}
	return fence{rest[0], n}, true
}

func (f fence) closedBy(l string) bool {
	indent, at := indentOf(l)
	if indent > 3 {
		return false
	}
	rest := strings.TrimRight(l[at:], " \t")
	return len(rest) >= f.n && strings.Trim(rest, string(f.char)) == ""
}

// openItem is a list item (or a paragraph inside one) still taking lines.
type openItem struct {
	node *Node
	// nest is the column a line must reach to belong to this item: its
	// content column. dedentTo is how much is removed from its lines.
	nest, dedentTo int
	raw            []string
	para           bool // a paragraph inside an item: kept as typed, not unescaped
	kids           bool
}

type head struct {
	level int
	node  *Node
}

type parser struct {
	root  Node
	heads []head
	list  []*openItem
	items []*openItem // every item, to finish their text at the end
	para  *Node       // the paragraph taking lines outside any list
	// pending holds blank lines inside a list, until the next line says
	// whether they belong to an item's text.
	pending []string
}

// container is where top-level content goes: the deepest open heading.
func (p *parser) container() *Node {
	if n := len(p.heads); n > 0 {
		return p.heads[n-1].node
	}
	return &p.root
}

func (p *parser) add(parent, n *Node) {
	parent.Children = append(parent.Children, n)
}

func (p *parser) closeList() {
	p.list = nil
	p.pending = nil
}

// startItem places a list item by its indent: under the deepest open item
// whose content column it reaches, else under the current heading.
func (p *parser) startItem(it listItem) {
	p.para = nil
	p.pending = nil
	for len(p.list) > 0 && it.indent < p.list[len(p.list)-1].nest {
		p.list = p.list[:len(p.list)-1]
	}
	n := &Node{}
	if k := len(p.list); k > 0 {
		parent := p.list[k-1]
		parent.kids = true
		p.add(parent.node, n)
	} else {
		p.add(p.container(), n)
	}
	o := &openItem{node: n, nest: it.content, dedentTo: it.content, raw: []string{it.text}}
	p.list = append(p.list, o)
	p.items = append(p.items, o)
}

// listLine handles a non-blank, non-item line while a list is open. It
// returns false when the line ends the list and must be read as top-level.
func (p *parser) listLine(l string) bool {
	indent, _ := indentOf(l)
	top := p.list[len(p.list)-1]
	if len(p.pending) == 0 {
		// Directly after the item's text: a continuation, at its column or
		// lazily to the left of it, unless it starts a heading or a fence
		// left of the content column.
		if indent < top.nest {
			if _, _, ok := parseHeading(l); ok {
				return false
			}
			if _, ok := parseFence(l); ok {
				return false
			}
		}
		top.raw = append(top.raw, dedent(l, min(indent, top.dedentTo)))
		return true
	}
	// After blank lines: the deepest item whose content column the line
	// reaches takes it.
	for len(p.list) > 0 && indent < p.list[len(p.list)-1].nest {
		p.list = p.list[:len(p.list)-1]
	}
	if len(p.list) == 0 {
		p.pending = nil
		return false
	}
	e := p.list[len(p.list)-1]
	if !e.kids && !e.para {
		for _, b := range p.pending {
			e.raw = append(e.raw, dedent(b, e.dedentTo))
		}
		e.raw = append(e.raw, dedent(l, e.dedentTo))
		p.pending = nil
		return true
	}
	// The item already has children (or is a paragraph): the text after
	// the blank line is a new paragraph block under it.
	host := e
	if e.para {
		p.list = p.list[:len(p.list)-1]
		host = p.list[len(p.list)-1]
	}
	host.kids = true
	n := &Node{}
	p.add(host.node, n)
	o := &openItem{node: n, nest: host.nest + 1, dedentTo: host.nest, raw: []string{dedent(l, host.nest)}, para: true}
	p.list = append(p.list, o)
	p.items = append(p.items, o)
	p.pending = nil
	return true
}

// Parse reads a page's Markdown into blocks: frontmatter, headings (which
// nest what follows them), list items (nested by indent, their text
// unescaped as the export escaped it), fenced code, and paragraphs (any
// other run of non-blank lines, as typed). Links are not rewritten here.
func Parse(src string) []*Node {
	src = strings.TrimPrefix(src, "\uFEFF")
	src = strings.ReplaceAll(strings.ReplaceAll(src, "\r\n", "\n"), "\r", "\n")
	lines := strings.Split(src, "\n")
	if len(lines) > 0 && lines[len(lines)-1] == "" {
		lines = lines[:len(lines)-1]
	}
	p := &parser{}
	i := 0
	if fm, n, ok := frontmatter(lines); ok {
		if fm != "" {
			p.add(&p.root, &Node{Text: fm})
		}
		i = n
	}
	for ; i < len(lines); i++ {
		l := lines[i]
		if blank(l) {
			p.para = nil
			if len(p.list) > 0 {
				p.pending = append(p.pending, l)
			}
			continue
		}
		if it, ok := parseItem(l); ok && (len(p.list) > 0 || it.indent < 4) {
			p.startItem(it)
			continue
		}
		if len(p.list) > 0 {
			if p.listLine(l) {
				continue
			}
			p.closeList()
		}
		if f, ok := parseFence(l); ok {
			p.para = nil
			j := i + 1
			for j < len(lines) && !f.closedBy(lines[j]) {
				j++
			}
			end := min(j, len(lines)-1)
			p.add(p.container(), &Node{Text: strings.Join(lines[i:end+1], "\n"), Code: true})
			i = end
			continue
		}
		if level, text, ok := parseHeading(l); ok {
			p.para = nil
			for len(p.heads) > 0 && p.heads[len(p.heads)-1].level >= level {
				p.heads = p.heads[:len(p.heads)-1]
			}
			n := &Node{Text: text}
			p.add(p.container(), n)
			p.heads = append(p.heads, head{level, n})
			continue
		}
		if p.para != nil {
			p.para.Text += "\n" + l
			continue
		}
		p.para = &Node{Text: l}
		p.add(p.container(), p.para)
	}
	for _, o := range p.items {
		o.node.Text = itemText(o)
	}
	return p.root.Children
}

// itemText joins an item's lines, dropping trailing blank ones, and undoes
// the export's escaping: UnescapeFirstLine on the first line, UnescapeLine
// on the rest. A paragraph inside an item is kept as typed.
func itemText(o *openItem) string {
	raw := o.raw
	for len(raw) > 1 && blank(raw[len(raw)-1]) {
		raw = raw[:len(raw)-1]
	}
	out := make([]string, len(raw))
	for i, l := range raw {
		switch {
		case o.para:
			out[i] = l
		case i == 0:
			out[i] = export.UnescapeFirstLine(l)
		default:
			out[i] = export.UnescapeLine(l)
		}
	}
	return strings.Join(out, "\n")
}

// frontmatter reads a leading "---" … "---" block. It returns the block's
// text (every line as typed, except tags, which become "#a #b"; "" when
// nothing is left) and the index of the first line after it.
func frontmatter(lines []string) (string, int, bool) {
	if len(lines) == 0 || strings.TrimRight(lines[0], " \t") != "---" {
		return "", 0, false
	}
	end := -1
	for i := 1; i < len(lines); i++ {
		if t := strings.TrimRight(lines[i], " \t"); t == "---" || t == "..." {
			end = i
			break
		}
	}
	if end < 0 {
		return "", 0, false
	}
	var out []string
	body := lines[1:end]
	for i := 0; i < len(body); i++ {
		l := body[i]
		key, val, ok := strings.Cut(l, ":")
		if !ok || strings.TrimSpace(key) != "tags" || strings.HasPrefix(l, " ") || strings.HasPrefix(l, "\t") {
			out = append(out, l)
			continue
		}
		var names []string
		if v := strings.TrimSpace(val); v != "" {
			names = splitTags(v)
		} else {
			// A YAML block list: "tags:" then "  - a" lines.
			for i+1 < len(body) {
				t := strings.TrimSpace(body[i+1])
				item, ok := strings.CutPrefix(t, "- ")
				if !ok && t != "-" {
					break
				}
				names = append(names, splitTags(item)...)
				i++
			}
		}
		if tl := tagLine(names); tl != "" {
			out = append(out, tl)
		}
	}
	for len(out) > 0 && blank(out[len(out)-1]) {
		out = out[:len(out)-1]
	}
	for len(out) > 0 && blank(out[0]) {
		out = out[1:]
	}
	return strings.Join(out, "\n"), end + 1, true
}

// splitTags reads a tags value: "[a, b]", "a, b" or "a", each name
// unquoted and without a leading "#".
func splitTags(v string) []string {
	v = strings.TrimSpace(v)
	if strings.HasPrefix(v, "[") && strings.HasSuffix(v, "]") {
		v = v[1 : len(v)-1]
	}
	var out []string
	for _, t := range strings.Split(v, ",") {
		t = strings.TrimSpace(t)
		if len(t) >= 2 && (t[0] == '"' || t[0] == '\'') && t[len(t)-1] == t[0] {
			t = t[1 : len(t)-1]
		}
		t = strings.TrimSpace(strings.TrimPrefix(t, "#"))
		if t != "" {
			out = append(out, t)
		}
	}
	return out
}

// tagLine writes tags as Strata reads them: "#a" when the name is a bare
// tag, else "#[[a b]]". A name that cannot be written either way (it holds
// "]]", "[[" or is too long) is kept as plain text.
func tagLine(names []string) string {
	var parts []string
	for _, n := range names {
		switch {
		case export.BareTag(n):
			parts = append(parts, "#"+n)
		case !strings.Contains(n, "]]") && !strings.Contains(n, "[[") && !strings.HasSuffix(n, "]") && export.ValidTitle(n):
			parts = append(parts, "#[["+n+"]]")
		default:
			parts = append(parts, n)
		}
	}
	return strings.Join(parts, " ")
}

// splitText cuts a text over max runes into pieces of at most max: at blank
// lines first, then at line ends, then (one line that long) anywhere on a
// rune boundary.
func splitText(text string, max int) []string {
	if utf8.RuneCountInString(text) <= max {
		return []string{text}
	}
	var out []string
	for _, piece := range pack(strings.Split(text, "\n\n"), "\n\n", max) {
		if utf8.RuneCountInString(piece) <= max {
			out = append(out, piece)
			continue
		}
		for _, line := range pack(strings.Split(piece, "\n"), "\n", max) {
			for utf8.RuneCountInString(line) > max {
				rs := []rune(line)
				out = append(out, string(rs[:max]))
				line = string(rs[max:])
			}
			out = append(out, line)
		}
	}
	return out
}

// pack joins consecutive parts with sep while the result stays within max
// runes. A part already over max is returned alone.
func pack(parts []string, sep string, max int) []string {
	var out []string
	cur, curN := "", -1
	for _, p := range parts {
		n := utf8.RuneCountInString(p)
		if curN >= 0 && curN+utf8.RuneCountInString(sep)+n <= max {
			cur += sep + p
			curN += utf8.RuneCountInString(sep) + n
			continue
		}
		if curN >= 0 {
			out = append(out, cur)
		}
		cur, curN = p, n
	}
	if curN >= 0 {
		out = append(out, cur)
	}
	return out
}
