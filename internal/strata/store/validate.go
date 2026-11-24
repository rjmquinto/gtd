package store

import (
	"regexp"
	"strings"
	"time"
	"unicode/utf8"

	"gitea.internal.joshquinto.com/josh/gtd/internal/platform/hlc"
)

// Bounds. The TypeScript port (web/strata/src/domain/validate.ts) asserts the
// same table (validate_fixture.json).
const (
	MaxIDLen      = 64
	MaxTitleRunes = 500
	MaxTextRunes  = 20000
	MaxSortKeyLen = 64
	DailyPrefix   = "daily-"
)

var (
	sortKeyRe = regexp.MustCompile(`^[0-9A-Za-z]+$`)
	isoDateRe = regexp.MustCompile(`^\d{4}-\d{2}-\d{2}$`)
)

func validID(id string) bool {
	return id != "" && len(id) <= MaxIDLen && !strings.ContainsRune(id, 0)
}

func validHLC(s string) bool {
	_, err := hlc.ParseHLC(s)
	return err == nil
}

func validDeletedAt(p *string) bool { return p == nil || validHLC(*p) }

// isISODate reports a real calendar date in YYYY-MM-DD form.
func isISODate(s string) bool {
	if !isoDateRe.MatchString(s) {
		return false
	}
	_, err := time.Parse("2006-01-02", s)
	return err == nil
}

// ValidatePage returns "" for a storable page, else why not.
func ValidatePage(p Page) string {
	switch {
	case !validID(p.ID):
		return "id: 1-64 bytes, no NUL"
	case utf8.RuneCountInString(p.Title) < 1 || utf8.RuneCountInString(p.Title) > MaxTitleRunes:
		return "title: 1-500 characters"
	case strings.ContainsRune(p.Title, 0) || !utf8.ValidString(p.Title):
		return "title: invalid text"
	case !validHLC(p.CreatedAt) || !validHLC(p.UpdatedAt) || !validDeletedAt(p.DeletedAt):
		return "created_at/updated_at/deleted_at: not an HLC"
	}
	if strings.HasPrefix(p.ID, DailyPrefix) {
		day := strings.TrimPrefix(p.ID, DailyPrefix)
		if !isISODate(day) {
			return "daily page: id must be daily-YYYY-MM-DD"
		}
		if p.Title != day {
			return "daily page: title must equal its date"
		}
	}
	return ""
}

// ValidateBlock returns "" for a storable block, else why not.
func ValidateBlock(b Block) string {
	switch {
	case !validID(b.ID):
		return "id: 1-64 bytes, no NUL"
	case !validID(b.PageID):
		return "page_id: 1-64 bytes, no NUL"
	case b.ParentID != nil && !validID(*b.ParentID):
		return "parent_id: 1-64 bytes, no NUL"
	case b.ParentID != nil && *b.ParentID == b.ID:
		return "parent_id: a block cannot be its own parent"
	case len(b.SortKey) < 1 || len(b.SortKey) > MaxSortKeyLen || !sortKeyRe.MatchString(b.SortKey):
		return "sort_key: 1-64 base-62 characters"
	case utf8.RuneCountInString(b.Text) > MaxTextRunes:
		return "text: at most 20000 characters"
	case strings.ContainsRune(b.Text, 0) || !utf8.ValidString(b.Text):
		return "text: invalid text"
	case b.Collapsed != 0 && b.Collapsed != 1:
		return "collapsed: 0 or 1"
	case !validHLC(b.CreatedAt) || !validHLC(b.UpdatedAt) || !validDeletedAt(b.DeletedAt):
		return "created_at/updated_at/deleted_at: not an HLC"
	}
	return ""
}
