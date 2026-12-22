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
	Code     bool // a fenced or indented code block: its links are left alone
	Heading  int  // an ATX heading's level, 0 for any other block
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
	// interrupts: the item may interrupt a paragraph: a bullet, or (as
	// CommonMark has it) a non-empty ordered item numbered 1. Any other
	// ordered line read while text is open is that text ("1984. Then").
	// An empty bullet "-" still interrupts: it is the export's empty block.
	interrupts bool
	marker     byte // "-", "*" or "+", or an ordered item's "." or ")"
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
	one := true // a bullet, or an ordered item numbered 1
	var marker byte
	switch {
	case rest != "" && strings.ContainsRune("-*+", rune(rest[0])):
		mlen, marker = 1, rest[0]
	default:
		m := orderedMarker.FindString(rest)
		if m == "" {
			return listItem{}, false
		}
		mlen, marker = len(m), m[len(m)-1]
		one = strings.TrimLeft(m[:len(m)-1], "0") == "1"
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
		return listItem{indent, col + 1, "", mlen == 1, marker}, true
	case ws >= 5:
		// Indented code inside the item: the content column is one past the
		// marker and the rest of the whitespace is the text's.
		return listItem{indent, col + 1, dedent(after, 1), one, marker}, true
	}
	return listItem{indent, col + ws, text, one, marker}, true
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

// closesAt reports a closing fence for f at exactly column col: the
// column the opening fence had inside its list item.
func (f fence) closesAt(l string, col int) bool {
	indent, at := indentOf(l)
	if indent != col {
		return false
	}
	rest := strings.TrimRight(l[at:], " \t")
	return len(rest) >= f.n && strings.Trim(rest, string(f.char)) == ""
}

func (f fence) closedBy(l string) bool {
	indent, at := indentOf(l)
	if indent > 3 {
		return false
	}
	rest := strings.TrimRight(l[at:], " \t")
	return len(rest) >= f.n && strings.Trim(rest, string(f.char)) == ""
}

// textBlock is a block taking lines inside a list: an item's own block,
// or a paragraph inside an item (kept as typed, not unescaped).
type textBlock struct {
	node *Node
	raw  []string
	para bool
}

// openItem is a list item still open: a container holding every line that
// reaches its content column (nest).
type openItem struct {
	nest   int
	marker byte // listItem.marker
	self   *textBlock
	// cur is where the item's own text goes now: self until it has a child,
	// then a paragraph block under it; nil once a child item or a blank line
	// has closed that paragraph.
	cur  *textBlock
	kids bool
}

// empty reports an item with no text yet ("-" alone): it takes no lazy
// lines, and its empty first line gives way to the first text that
// follows. (The export writes an empty first line with more after it as
// "&#10;", never as "-" alone.)
func (o *openItem) empty() bool {
	return o.cur == o.self && !o.kids && len(o.self.raw) == 1 && o.self.raw[0] == ""
}

type head struct {
	level int
	node  *Node
}

// itemFence is a code fence open in an item's own text.
type itemFence struct {
	fence
	col   int // the fence's column; it closes only at the same column
	owner *openItem
}

type parser struct {
	lines  []string
	root   Node
	heads  []head
	list   []*openItem  // the open items, outermost first; nests increase
	blocks []*textBlock // every list block, to finish their text at the end
	para   *Node        // the paragraph taking lines outside any list
	// pending holds blank lines inside a list, until the next line says
	// whether they belong to an item's text.
	pending []string
	fence   *itemFence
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
	p.fence = nil
}

// openFence opens an item fence when text, just added to owner's own text
// from line i with the fence at column col, opens one that closes at the
// same column before the first line left of owner's content column. The
// export writes a block's lines at or right of its content column, a
// child's deeper, and escapes every item-like line of a block, so in an
// export a fence found this way holds only its own block's text, and an
// unclosed one never swallows the children after it.
func (p *parser) openFence(i int, owner *openItem, col int, text string) {
	f, ok := parseFence(text)
	if !ok {
		return
	}
	for _, l := range p.lines[i+1:] {
		if blank(l) {
			continue
		}
		if indent, _ := indentOf(l); indent < owner.nest {
			return
		}
		if f.closesAt(l, col) {
			p.fence = &itemFence{f, col, owner}
			return
		}
	}
}

// fenceLine takes line l into the fence's item while one is open. It
// returns false when l is left of that item: the fence ends with it.
func (p *parser) fenceLine(l string) bool {
	o := p.fence.owner
	indent, _ := indentOf(l)
	if !blank(l) && indent < o.nest {
		p.fence = nil
		return false
	}
	for _, b := range p.pending {
		o.cur.raw = append(o.cur.raw, dedent(b, o.nest))
	}
	p.pending = nil
	o.cur.raw = append(o.cur.raw, dedent(l, o.nest))
	if !blank(l) && p.fence.closesAt(l, p.fence.col) {
		p.fence = nil
	}
	return true
}

// interrupting reports whether item line it would interrupt open text
// (with no blank line between) rather than continue a list as the next
// sibling of an item with the same marker: then only an item that may
// interrupt a paragraph (listItem.interrupts) starts.
func (p *parser) interrupting(it listItem) bool {
	if len(p.list) == 0 {
		return p.para != nil
	}
	if len(p.pending) > 0 {
		return false
	}
	// The item it would follow: the shallowest one whose content column it
	// does not reach.
	for _, o := range p.list {
		if it.indent < o.nest {
			return o.marker != it.marker
		}
	}
	return true
}

// startItem places a list item: under the deepest open item whose content
// column its marker reaches, else under the current heading.
func (p *parser) startItem(i int, it listItem) {
	p.para = nil
	p.pending = nil
	for len(p.list) > 0 && it.indent < p.list[len(p.list)-1].nest {
		p.list = p.list[:len(p.list)-1]
	}
	self := &textBlock{node: &Node{}, raw: []string{it.text}}
	if k := len(p.list); k > 0 {
		parent := p.list[k-1]
		parent.kids, parent.cur = true, nil
		p.add(parent.self.node, self.node)
	} else {
		p.add(p.container(), self.node)
	}
	o := &openItem{nest: it.content, marker: it.marker, self: self, cur: self}
	p.list = append(p.list, o)
	p.blocks = append(p.blocks, self)
	p.openFence(i, o, it.content, it.text)
}

// lazy reports a line that can continue a paragraph left of its item's
// content column: anything that does not start a block of its own.
func lazy(l string) bool {
	_, at := indentOf(l)
	rest := l[at:]
	if _, _, ok := parseHeading(l); ok {
		return false
	}
	if _, ok := parseFence(l); ok {
		return false
	}
	return !isThematicBreak(rest) && !strings.HasPrefix(rest, ">") && !strings.HasPrefix(rest, "|")
}

// ownText adds line l (line i, at column indent) to item o's own text:
// to its block while it has no children (blank lines between included),
// else to the paragraph under it that is still open, else to a new one.
func (p *parser) ownText(i int, o *openItem, l string, indent int) {
	switch {
	case o.empty():
		o.self.raw = nil
	case o.cur == o.self && !o.kids:
		for _, b := range p.pending {
			o.self.raw = append(o.self.raw, dedent(b, o.nest))
		}
	case o.cur != nil && len(p.pending) == 0:
	default:
		para := &textBlock{node: &Node{}, para: true}
		p.add(o.self.node, para.node)
		p.blocks = append(p.blocks, para)
		o.kids, o.cur = true, para
	}
	p.pending = nil
	o.cur.raw = append(o.cur.raw, dedent(l, o.nest))
	p.openFence(i, o, indent, dedent(l, indent))
}

// listLine handles a non-blank, non-item line while a list is open: it is
// the own text of the deepest open item whose content column it reaches
// (the deeper items close), or, straight after text with no blank line
// and not starting a block, a lazy continuation of the deepest item's
// text. It returns false when it ends the list and is read as top-level.
func (p *parser) listLine(i int, l string) bool {
	indent, _ := indentOf(l)
	k := len(p.list) - 1
	for k >= 0 && indent < p.list[k].nest {
		k--
	}
	top := p.list[len(p.list)-1]
	if k < len(p.list)-1 && len(p.pending) == 0 && top.cur != nil && !top.empty() && lazy(l) {
		top.cur.raw = append(top.cur.raw, dedent(l, indent))
		return true
	}
	if k < 0 {
		return false
	}
	p.list = p.list[:k+1]
	p.ownText(i, p.list[k], l, indent)
	return true
}

// Parse reads a page's Markdown into blocks: frontmatter, headings (which
// nest what follows them), list items (nested by indent, their text
// unescaped as the export escaped it), fenced and indented code, and
// paragraphs (any other run of non-blank lines, as typed). Links are not
// rewritten here.
func Parse(src string) []*Node {
	src = strings.TrimPrefix(src, "\uFEFF")
	src = strings.ReplaceAll(strings.ReplaceAll(src, "\r\n", "\n"), "\r", "\n")
	lines := strings.Split(src, "\n")
	if len(lines) > 0 && lines[len(lines)-1] == "" {
		lines = lines[:len(lines)-1]
	}
	p := &parser{lines: lines}
	i := 0
	if fm, n, ok := frontmatter(lines); ok {
		if fm != "" {
			p.add(&p.root, &Node{Text: fm})
		}
		i = n
	}
	for ; i < len(lines); i++ {
		l := lines[i]
		if p.fence != nil {
			if p.fenceLine(l) {
				continue
			}
		}
		if blank(l) {
			p.para = nil
			if len(p.list) > 0 {
				p.pending = append(p.pending, l)
			}
			continue
		}
		if it, ok := parseItem(l); ok && (len(p.list) > 0 || it.indent < 4) && (it.interrupts || !p.interrupting(it)) {
			p.startItem(i, it)
			continue
		}
		if len(p.list) > 0 {
			if p.listLine(i, l) {
				continue
			}
			p.closeList()
		}
		if indent, _ := indentOf(l); indent >= 4 && p.para == nil {
			// Indented code: up to the next line left of column 4 that is
			// not blank, trailing blank lines dropped.
			j := i + 1
			for j < len(lines) {
				if ind, _ := indentOf(lines[j]); !blank(lines[j]) && ind < 4 {
					break
				}
				j++
			}
			for j > i+1 && blank(lines[j-1]) {
				j--
			}
			p.add(p.container(), &Node{Text: strings.Join(lines[i:j], "\n"), Code: true})
			i = j - 1
			continue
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
			n := &Node{Text: text, Heading: level}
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
	for _, b := range p.blocks {
		b.node.Text = blockText(b)
	}
	return p.root.Children
}

// blockText joins a list block's lines, dropping trailing blank ones, and
// undoes the export's escaping: UnescapeFirstLine on the first line,
// UnescapeLine on the rest. A paragraph inside an item is kept as typed.
func blockText(o *textBlock) string {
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

// splitTags reads a tags value: "[a, b]", "a, b" or "a", split at commas
// outside quotes, each name unquoted and without a leading "#".
func splitTags(v string) []string {
	v = strings.TrimSpace(v)
	if strings.HasPrefix(v, "[") && strings.HasSuffix(v, "]") {
		v = v[1 : len(v)-1]
	}
	var parts []string
	var quote rune
	start := 0
	for i, r := range v {
		switch {
		case quote != 0:
			if r == quote {
				quote = 0
			}
		case r == '"' || r == '\'':
			quote = r
		case r == ',':
			parts = append(parts, v[start:i])
			start = i + 1
		}
	}
	parts = append(parts, v[start:])
	var out []string
	for _, t := range parts {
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
// "]]", "[[" or is too long) is kept as plain text. A "…/YYYY-MM-DD" name
// keeps its name (M39: a tag is no page, so it names no daily note).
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
// rune boundary. A piece of only whitespace is dropped, never a block.
func splitText(text string, max int) (out []string) {
	if utf8.RuneCountInString(text) <= max {
		return []string{text}
	}
	defer func() {
		kept := out[:0]
		for _, piece := range out {
			if strings.TrimSpace(piece) != "" {
				kept = append(kept, piece)
			}
		}
		out = kept
	}()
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
