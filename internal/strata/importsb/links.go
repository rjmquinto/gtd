package importsb

import (
	"strings"

	"gitea.internal.joshquinto.com/josh/gtd/internal/strata/export"
)

// rewriteLinks turns SilverBullet link syntax into Strata's, which has no
// aliases, headers, positions or anchors:
//   - [[Page]] stays;
//   - [[Page#Header]], [[Page@pos]] and [[Page$anchor]] become [[Page]];
//   - [[Page|alias]] becomes [[Page]] when the two have one title key, else
//     "alias ([[Page]])";
//   - a target ending in "/YYYY-MM-DD" becomes [[YYYY-MM-DD]], that day's
//     daily note, as the page itself is imported;
//   - a reference to a place in the same page ([[#Header]]) has no Strata
//     target and becomes its text;
//   - #tag and #[[tag]] stay, but a tag naming a "…/YYYY-MM-DD" page names
//     that day's daily note (#[[Journal/2026-12-16]] → #2026-12-16).
//
// Links inside code (a fence on its own lines, indented code, a code span)
// and embeds (![[…]]) are left as typed.
func rewriteLinks(text string) string {
	toks := export.ParseLinks(text)
	if len(toks) == 0 {
		return text
	}
	code := codeSpans(text)
	var b strings.Builder
	at := 0
	for _, t := range toks {
		if inCode(code, t.Start, t.End) || (t.Start > 0 && text[t.Start-1] == '!') {
			continue // code, or an embed (![[…]]), which stays as written
		}
		var repl string
		if t.Kind == export.TokLink {
			repl = rewriteLink(t.Raw[2 : len(t.Raw)-2])
		} else if d, ok := dailyTarget(t.Title); ok {
			repl = tagFor(d)
		} else {
			continue
		}
		if repl == t.Raw {
			continue
		}
		b.WriteString(text[at:t.Start])
		b.WriteString(repl)
		at = t.End
	}
	b.WriteString(text[at:])
	return b.String()
}

// rewriteLink rewrites the inside of one [[…]].
func rewriteLink(inner string) string {
	target, alias, hasAlias := strings.Cut(inner, "|")
	changed := hasAlias
	if i := strings.IndexAny(target, "#@$"); i >= 0 {
		target, changed = target[:i], true
	}
	target = export.NormalizeTitle(target)
	if d, ok := dailyTarget(target); ok {
		target, changed = d, true
	}
	if !changed {
		return "[[" + inner + "]]"
	}
	if target == "" {
		if hasAlias && strings.TrimSpace(alias) != "" {
			return alias
		}
		return strings.TrimLeft(inner, "#@$")
	}
	if !export.ValidTitle(target) {
		return "[[" + inner + "]]"
	}
	if !hasAlias || strings.TrimSpace(alias) == "" || export.TitleKey(alias) == export.TitleKey(target) {
		return "[[" + target + "]]"
	}
	return alias + " ([[" + target + "]])"
}

// dailyTarget maps a title ending in "/YYYY-MM-DD" (a real date) to the
// date: the page is imported as that day's daily note.
func dailyTarget(title string) (string, bool) {
	i := strings.LastIndex(title, "/")
	if i < 0 {
		return "", false
	}
	d := strings.TrimSpace(title[i+1:])
	return d, export.IsISODate(d)
}

// tagFor writes a tag for title: "#title" when it is a bare tag, else
// "#[[title]]".
func tagFor(title string) string {
	if export.BareTag(title) {
		return "#" + title
	}
	return "#[[" + title + "]]"
}

// lineFences returns the byte ranges of code fences on their own lines,
// indented at most three columns from the block's own column (an item's
// text is dedented to its content column): an opening run of three or more
// backticks (with no backtick after it) or tildes, to the closing line, a
// run of at least as many of the same character and nothing else, or to
// the end.
func lineFences(text string) [][2]int {
	var out [][2]int
	start, n := -1, 0
	var char byte
	for at := 0; at < len(text); {
		end := strings.IndexByte(text[at:], '\n')
		if end < 0 {
			end = len(text)
		} else {
			end += at
		}
		ind, i := indentOf(text[at:end])
		line := text[at:end][i:]
		switch {
		case ind > 3:
			// Indented four or more from the block's own column (a block's
			// text is dedented to it): not a fence line.
		case start < 0 && len(line) >= 3 && (line[0] == '`' || line[0] == '~'):
			run := len(line) - len(strings.TrimLeft(line, line[:1]))
			if run >= 3 && (line[0] == '~' || !strings.Contains(line[run:], "`")) {
				start, n, char = at, run, line[0]
			}
		case start >= 0 && len(line) > 0 && line[0] == char:
			run := len(line) - len(strings.TrimLeft(line, line[:1]))
			if run >= n && strings.TrimSpace(line[run:]) == "" {
				out = append(out, [2]int{start, end})
				start = -1
			}
		}
		at = end + 1
	}
	if start >= 0 {
		out = append(out, [2]int{start, len(text)})
	}
	return out
}

// indentedCode returns the byte ranges of indented code in a block's text:
// a line indented four or more columns that opens the text or follows a
// blank line, through every following line that is blank or as indented
// (trailing blank lines left out). Inside a list item that is code the
// item holds, written four past its content column.
func indentedCode(text string) [][2]int {
	var out [][2]int
	start, last := -1, -1
	prevBlank := true // the text's first line may open it
	for at := 0; at <= len(text); {
		end := strings.IndexByte(text[at:], '\n')
		if end < 0 {
			end = len(text)
		} else {
			end += at
		}
		line := text[at:end]
		ind, _ := indentOf(line)
		switch {
		case blank(line):
		case ind >= 4 && (start >= 0 || prevBlank):
			if start < 0 {
				start = at
			}
			last = end
		default:
			if start >= 0 {
				out = append(out, [2]int{start, last})
				start = -1
			}
		}
		prevBlank = blank(line)
		at = end + 1
	}
	if start >= 0 {
		out = append(out, [2]int{start, last})
	}
	return out
}

// codeSpans returns the byte ranges of code: lineFences and indentedCode,
// and inline code outside them, a run of n backticks up to the next run of exactly n (an
// unmatched run is plain text).
func codeSpans(text string) [][2]int {
	fences := append(lineFences(text), indentedCode(text)...)
	fenceAt := func(i int) int { // the end of the fence holding i, or -1
		for _, f := range fences {
			if i >= f[0] && i < f[1] {
				return f[1]
			}
		}
		return -1
	}
	out := append([][2]int(nil), fences...)
	run := func(i int) int {
		j := i
		for j < len(text) && text[j] == '`' {
			j++
		}
		return j - i
	}
	for i := 0; i < len(text); {
		if e := fenceAt(i); e >= 0 {
			i = e
			continue
		}
		if text[i] != '`' {
			i++
			continue
		}
		n := run(i)
		end := -1
		for j := i + n; j < len(text) && fenceAt(j) < 0; {
			if text[j] != '`' {
				j++
				continue
			}
			m := run(j)
			if m == n {
				end = j + m
				break
			}
			j += m
		}
		if end < 0 {
			i += n
			continue
		}
		out = append(out, [2]int{i, end})
		i = end
	}
	return out
}

func inCode(code [][2]int, start, end int) bool {
	for _, c := range code {
		if start < c[1] && end > c[0] {
			return true
		}
	}
	return false
}

// rewriteTree applies rewriteLinks to every block but fenced code.
func rewriteTree(ns []*Node) {
	for _, n := range ns {
		if !n.Code {
			n.Text = rewriteLinks(n.Text)
		}
		rewriteTree(n.Children)
	}
}
