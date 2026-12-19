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
//   - #tag and #[[tag]] stay.
//
// Links inside a code span (`…`, any run of backticks, which also covers a
// fenced block inside a list item) are left as typed.
func rewriteLinks(text string) string {
	toks := export.ParseLinks(text)
	if len(toks) == 0 {
		return text
	}
	code := codeSpans(text)
	var b strings.Builder
	at := 0
	for _, t := range toks {
		if t.Kind != export.TokLink || inCode(code, t.Start, t.End) {
			continue
		}
		repl := rewriteLink(t.Raw[2 : len(t.Raw)-2])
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

// codeSpans returns the byte ranges of inline code: a run of n backticks
// up to the next run of exactly n. An unmatched run is plain text.
func codeSpans(text string) [][2]int {
	var out [][2]int
	run := func(i int) int {
		j := i
		for j < len(text) && text[j] == '`' {
			j++
		}
		return j - i
	}
	for i := 0; i < len(text); {
		if text[i] != '`' {
			i++
			continue
		}
		n := run(i)
		end := -1
		for j := i + n; j < len(text); {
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
