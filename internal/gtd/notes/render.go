// Package notes hands GTD reference items off (M26): each live reference
// becomes one Markdown page in the inbox folder (GTD_NOTES_INBOX; since M37
// Strata's drop folder on the handoff volume, which stratad imports from,
// before that SilverBullet's inbox/), and only once that page is durably
// on disk is the item tombstoned in GTD. See DOX.md for the invariants.
package notes

import (
	"strconv"
	"strings"
	"time"
	"unicode"
	"unicode/utf8"
)

// Page is what one reference renders from.
type Page struct {
	ID           string
	Title        string
	Note         string
	Captured     time.Time
	ProjectTitle string // "" when the reference has no live project
}

// Render returns the page bytes: YAML frontmatter, then the note verbatim.
// The page's name is its file name (the title); the body carries no heading.
// Every free-text value in the frontmatter is a double-quoted YAML scalar, so
// a title with a colon, a quote or a newline cannot break it.
func Render(p Page) []byte {
	var b strings.Builder
	b.WriteString("---\n")
	b.WriteString("gtd_id: " + yamlQuote(p.ID) + "\n")
	b.WriteString("title: " + yamlQuote(p.Title) + "\n")
	b.WriteString("captured: " + p.Captured.Format("2006-01-02") + "\n")
	if p.ProjectTitle != "" {
		b.WriteString("project: " + yamlQuote(p.ProjectTitle) + "\n")
	}
	b.WriteString("tags: [inbox]\n")
	b.WriteString("---\n")
	b.WriteString(p.Note)
	if p.Note != "" && !strings.HasSuffix(p.Note, "\n") {
		b.WriteString("\n")
	}
	return []byte(b.String())
}

// yamlQuote renders s as a double-quoted YAML scalar. strconv.Quote's escapes
// (\", \\, \n, \t, \xNN, \uNNNN, \UNNNNNNNN) are all valid inside YAML double
// quotes, and it leaves printable non-ASCII text as is.
func yamlQuote(s string) string {
	return strconv.Quote(s)
}

// maxNameRunes caps the title part of a file name.
const maxNameRunes = 80

// unsafeName holds the characters dropped from a file name: path separators
// and characters that are invalid on common filesystems or that SilverBullet
// reads as link, tag or attribute syntax in a page name.
const unsafeName = `/\:*?"<>|#^[]{}`

// SafeTitle turns an item title into the title part of a file name: control
// characters and unsafeName dropped, whitespace collapsed to single spaces,
// leading dots and spaces trimmed, at most maxNameRunes runes (cut on a rune
// boundary), and "Untitled" when nothing is left.
func SafeTitle(title string) string {
	var b strings.Builder
	space := false
	for _, r := range title {
		switch {
		case r == utf8.RuneError:
			continue
		case unicode.IsSpace(r):
			space = true
			continue
		case unicode.IsControl(r), unicode.Is(unicode.Cf, r), strings.ContainsRune(unsafeName, r):
			continue
		}
		if space && b.Len() > 0 {
			b.WriteByte(' ')
		}
		space = false
		b.WriteRune(r)
	}
	s := strings.TrimLeft(b.String(), ". ")
	if utf8.RuneCountInString(s) > maxNameRunes {
		rs := []rune(s)
		s = string(rs[:maxNameRunes])
	}
	s = strings.TrimRight(s, ". ")
	if s == "" {
		return "Untitled"
	}
	return s
}
