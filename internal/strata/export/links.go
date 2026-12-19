package export

// The export rewrites links whose target page is written under another name
// (see linkRewriter). To find them it must read links exactly as the client
// does: this file is a Go copy of web/strata/src/domain/links.ts parseLinks,
// normalizeTitle, titleKey and pageIdFor (ParseLinks, NormalizeTitle,
// TitleKey, PageIDFor). testdata/links_fixture.json is asserted by both
// sides. They are exported for the SilverBullet import (../importsb), which
// reads titles and links the same way.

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

// NormalizeTitle trims and collapses JavaScript whitespace.
func NormalizeTitle(t string) string {
	return strings.Join(strings.FieldsFunc(t, jsSpace), " ")
}

// jsLower is String.prototype.toLowerCase for the cases where Go's
// strings.ToLower differs: "İ" lowers to "i̇", and "Σ" to "ς" under Unicode's
// Final_Sigma rule — after a cased letter (case-ignorable characters
// between allowed) and not before one (likewise).
func jsLower(s string) string {
	rs := []rune(s)
	var b strings.Builder
	for i, r := range rs {
		switch {
		case r == 'İ':
			b.WriteString("i\u0307")
		case r == 'Σ' && finalSigma(rs, i):
			b.WriteRune('ς')
		default:
			b.WriteRune(unicode.ToLower(r))
		}
	}
	return b.String()
}

// cased is Unicode's Cased property.
func cased(r rune) bool {
	return unicode.IsUpper(r) || unicode.IsLower(r) || unicode.IsTitle(r) ||
		unicode.Is(unicode.Other_Lowercase, r) || unicode.Is(unicode.Other_Uppercase, r)
}

// caseIgnorable is Unicode's Case_Ignorable property: marks, format
// characters, modifier letters and symbols, and the word-internal
// punctuation of Word_Break MidLetter, MidNumLet and Single_Quote.
func caseIgnorable(r rune) bool {
	switch r {
	case '\'', '.', ':', 0x00B7, 0x0387, 0x055F, 0x05F4, 0x2018, 0x2019, 0x2024, 0x2027,
		0xFE13, 0xFE52, 0xFE55, 0xFF07, 0xFF0E, 0xFF1A:
		return true
	}
	return unicode.In(r, unicode.Mn, unicode.Me, unicode.Cf, unicode.Lm, unicode.Sk)
}

// finalSigma follows V8 (ICU), which skips case-ignorable characters before
// testing for a cased one: "ʰΣ" (a modifier letter, both cased and
// case-ignorable) lowers to "ʰσ".
func finalSigma(rs []rune, i int) bool {
	j := i - 1
	for j >= 0 && caseIgnorable(rs[j]) {
		j--
	}
	if j < 0 || !cased(rs[j]) {
		return false
	}
	k := i + 1
	for k < len(rs) && caseIgnorable(rs[k]) {
		k++
	}
	return k == len(rs) || !cased(rs[k])
}

// TitleKey is how titles match: normalized, lowercased.
func TitleKey(t string) string { return jsLower(NormalizeTitle(t)) }

// ValidTitle reports a title of 1–500 runes once normalized.
func ValidTitle(t string) bool {
	n := utf8.RuneCountInString(NormalizeTitle(t))
	return n >= 1 && n <= maxTitleRunes
}

var isoDate = regexp.MustCompile(`^\d{4}-\d{2}-\d{2}$`)

// IsISODate is the client's: a real date in YYYY-MM-DD. JavaScript's
// Date.UTC reads years 0–99 as 1900–1999, so the client rejects them.
func IsISODate(s string) bool {
	if !isoDate.MatchString(s) || s < "0100" {
		return false
	}
	_, err := time.Parse("2006-01-02", s)
	return err == nil
}

// PageIDFor is the client's deterministic page id for a title.
func PageIDFor(title string) string {
	n := NormalizeTitle(title)
	if IsISODate(n) {
		return "daily-" + n
	}
	sum := sha256.Sum256([]byte(TitleKey(n)))
	return "t-" + hex.EncodeToString(sum[:])[:32]
}

// TokenKind tells a link from a tag.
type TokenKind int

const (
	TokLink TokenKind = iota + 1 // [[Title]]
	TokTag                       // #tag or #[[Multi word]]
)

// Token is one link or tag; Start and End are byte offsets into the text.
type Token struct {
	Kind       TokenKind
	Title      string
	Raw        string
	Start, End int
}

var tagWord = regexp.MustCompile(`^[\p{L}\p{N}_\-/]+`)

// BareTag reports whether name can be written as "#name": it is all tag
// characters (letters, digits, _ - /) and a valid title. Any other name needs
// "#[[name]]".
func BareTag(name string) bool {
	return tagWord.FindString(name) == name && ValidTitle(name)
}

func tagBefore(r rune) bool { return jsSpace(r) || r == '(' || r == '[' || r == '{' }

// ParseLinks returns the links and tags in text, as the client's parseLinks
// does: [[…]] with a valid title and no newline or "[[" inside; "#[[…]]"
// likewise; "#word" (letters, digits, _ - /) at the start or after
// whitespace or an opening bracket. Malformed syntax stays text.
func ParseLinks(text string) []Token {
	var out []Token
	prev := rune(-1) // the character before i, or -1 at the start
	for i := 0; i < len(text); {
		if strings.HasPrefix(text[i:], "[[") {
			if close := strings.Index(text[i+2:], "]]"); close != -1 {
				inner := text[i+2 : i+2+close]
				if !strings.Contains(inner, "\n") && !strings.Contains(inner, "[[") && ValidTitle(inner) {
					end := i + 2 + close + 2
					out = append(out, Token{TokLink, NormalizeTitle(inner), text[i:end], i, end})
					prev, _ = utf8.DecodeLastRuneInString(text[:end])
					i = end
					continue
				}
			}
		} else if text[i] == '#' && (prev == -1 || tagBefore(prev)) {
			if strings.HasPrefix(text[i+1:], "[[") {
				if close := strings.Index(text[i+3:], "]]"); close != -1 {
					inner := text[i+3 : i+3+close]
					if !strings.Contains(inner, "\n") && !strings.Contains(inner, "[[") && ValidTitle(inner) {
						end := i + 3 + close + 2
						out = append(out, Token{TokTag, NormalizeTitle(inner), text[i:end], i, end})
						prev, _ = utf8.DecodeLastRuneInString(text[:end])
						i = end
						continue
					}
				}
			} else if m := tagWord.FindString(text[i+1:]); m != "" && ValidTitle(m) {
				end := i + 1 + len(m)
				out = append(out, Token{TokTag, m, text[i:end], i, end})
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
// the live page at PageIDFor(title), else the oldest live page (pages are in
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
		if k := TitleKey(p.Title); byKey[k] == "" {
			byKey[k] = p.ID
		}
	}
	resolve := func(title string) (string, bool) {
		if id := PageIDFor(title); byID[id] {
			return names[id], true
		}
		id, ok := byKey[TitleKey(title)]
		return names[id], ok
	}
	return func(text string) string {
		toks := ParseLinks(text)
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
			case t.Kind == TokLink:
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
