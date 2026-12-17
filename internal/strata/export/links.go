package export

// The export rewrites links whose target page is written under another name
// (see rewriteLinks). To find them it must read links exactly as the client
// does: this file is a Go copy of web/strata/src/domain/links.ts parseLinks,
// normalizeTitle, titleKey and pageIdFor. testdata/links_fixture.json is
// asserted by both sides.

import (
	"crypto/sha256"
	"encoding/hex"
	"regexp"
	"strings"
	"time"
	"unicode"
	"unicode/utf8"

	"gitea.internal.joshquinto.com/josh/gtd/internal/strata/store"
)

const maxTitleRunes = 500 // web/strata/src/domain/validate.ts MAX_TITLE_RUNES

// jsSpace is JavaScript's \s (and String.prototype.trim's whitespace).
func jsSpace(r rune) bool {
	switch r {
	case '\t', '\n', '\v', '\f', '\r', ' ', 0xA0, 0x1680, 0x2028, 0x2029, 0x202F, 0x205F, 0x3000, 0xFEFF:
		return true
	}
	return r >= 0x2000 && r <= 0x200A
}

// normalizeTitle trims and collapses JavaScript whitespace.
func normalizeTitle(t string) string {
	return strings.Join(strings.FieldsFunc(t, jsSpace), " ")
}

// jsLower is String.prototype.toLowerCase for the cases where Go's
// strings.ToLower differs: "İ" lowers to "i̇", and a final "Σ" (after a
// letter, not before one) to "ς".
func jsLower(s string) string {
	rs := []rune(s)
	var b strings.Builder
	for i, r := range rs {
		switch {
		case r == 'İ':
			b.WriteString("i̇")
		case r == 'Σ' && i > 0 && unicode.IsLetter(rs[i-1]) && (i+1 == len(rs) || !unicode.IsLetter(rs[i+1])):
			b.WriteRune('ς')
		default:
			b.WriteRune(unicode.ToLower(r))
		}
	}
	return b.String()
}

// titleKey is how titles match: normalized, lowercased.
func titleKey(t string) string { return jsLower(normalizeTitle(t)) }

func validTitle(t string) bool {
	n := utf8.RuneCountInString(normalizeTitle(t))
	return n >= 1 && n <= maxTitleRunes
}

var isoDate = regexp.MustCompile(`^\d{4}-\d{2}-\d{2}$`)

func isISODate(s string) bool {
	if !isoDate.MatchString(s) {
		return false
	}
	_, err := time.Parse("2006-01-02", s)
	return err == nil
}

// pageIDFor is the client's deterministic page id for a title.
func pageIDFor(title string) string {
	n := normalizeTitle(title)
	if isISODate(n) {
		return "daily-" + n
	}
	sum := sha256.Sum256([]byte(titleKey(n)))
	return "t-" + hex.EncodeToString(sum[:])[:32]
}

type tokenKind int

const (
	tokLink tokenKind = iota + 1 // [[Title]]
	tokTag                       // #tag or #[[Multi word]]
)

// token is one link or tag; Start and End are byte offsets into the text.
type token struct {
	Kind       tokenKind
	Title      string
	Raw        string
	Start, End int
}

var tagWord = regexp.MustCompile(`^[\p{L}\p{N}_\-/]+`)

func tagBefore(r rune) bool { return jsSpace(r) || r == '(' || r == '[' || r == '{' }

// parseLinks returns the links and tags in text, as the client's parseLinks
// does: [[…]] with a valid title and no newline or "[[" inside; "#[[…]]"
// likewise; "#word" (letters, digits, _ - /) at the start or after
// whitespace or an opening bracket. Malformed syntax stays text.
func parseLinks(text string) []token {
	var out []token
	prev := rune(-1) // the character before i, or -1 at the start
	for i := 0; i < len(text); {
		if strings.HasPrefix(text[i:], "[[") {
			if close := strings.Index(text[i+2:], "]]"); close != -1 {
				inner := text[i+2 : i+2+close]
				if !strings.Contains(inner, "\n") && !strings.Contains(inner, "[[") && validTitle(inner) {
					end := i + 2 + close + 2
					out = append(out, token{tokLink, normalizeTitle(inner), text[i:end], i, end})
					prev, _ = utf8.DecodeLastRuneInString(text[:end])
					i = end
					continue
				}
			}
		} else if text[i] == '#' && (prev == -1 || tagBefore(prev)) {
			if strings.HasPrefix(text[i+1:], "[[") {
				if close := strings.Index(text[i+3:], "]]"); close != -1 {
					inner := text[i+3 : i+3+close]
					if !strings.Contains(inner, "\n") && !strings.Contains(inner, "[[") && validTitle(inner) {
						end := i + 3 + close + 2
						out = append(out, token{tokTag, normalizeTitle(inner), text[i:end], i, end})
						prev, _ = utf8.DecodeLastRuneInString(text[:end])
						i = end
						continue
					}
				}
			} else if m := tagWord.FindString(text[i+1:]); m != "" && validTitle(m) {
				end := i + 1 + len(m)
				out = append(out, token{tokTag, m, text[i:end], i, end})
				prev, _ = utf8.DecodeLastRuneInString(text[:end])
				i = end
				continue
			}
		}
		r, size := utf8.DecodeRuneInString(text[i:])
		prev = r
		i += size
	}
	return out
}

// linkRewriter returns the rewrite Build applies to every block's text. A
// link or tag is resolved to a live page as the client's pageForTitle does:
// the live page at pageIDFor(title), else the oldest live page (pages are in
// (created_at, id) order) whose title has the same key. When that page's
// exported name — its path without ".md" — is not what the link says, the
// link is rewritten so SilverBullet opens the file:
//   - [[old]] → [[Name|old]] (the text shown stays the same);
//   - #[[old]] and #old → #[[Name]] (a tag carries no alias).
//
// A link to a page with the same name, or to no live page, is left as typed.
// The export's names become the titles on import (M36), which must not undo
// this.
func linkRewriter(live []store.Page, names map[string]string) func(string) string {
	byID := map[string]bool{}
	byKey := map[string]string{} // title key → oldest live page id
	for _, p := range live {
		byID[p.ID] = true
		if k := titleKey(p.Title); byKey[k] == "" {
			byKey[k] = p.ID
		}
	}
	resolve := func(title string) (string, bool) {
		if id := pageIDFor(title); byID[id] {
			return names[id], true
		}
		id, ok := byKey[titleKey(title)]
		return names[id], ok
	}
	return func(text string) string {
		toks := parseLinks(text)
		if len(toks) == 0 {
			return text
		}
		var b strings.Builder
		at := 0
		for _, t := range toks {
			name, ok := resolve(t.Title)
			if !ok {
				continue
			}
			var shown, repl string
			switch {
			case t.Kind == tokLink:
				shown = t.Raw[2 : len(t.Raw)-2]
				repl = "[[" + name + "|" + shown + "]]"
			case strings.HasPrefix(t.Raw, "#[["):
				shown = t.Raw[3 : len(t.Raw)-2]
				repl = "#[[" + name + "]]"
			default:
				shown = t.Raw[1:]
				repl = "#[[" + name + "]]"
			}
			if shown == name {
				continue
			}
			b.WriteString(text[at:t.Start])
			b.WriteString(repl)
			at = t.End
		}
		b.WriteString(text[at:])
		return b.String()
	}
}
