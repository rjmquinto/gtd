package domain

import (
	"errors"
	"strings"
	"testing"
	"unicode"
	"unicode/utf8"
)

// goSpaceRunes is the exact code-point set of Go's unicode.IsSpace -- 25 members.
// Transcribed identically into web/src/domain/validate.ts's GO_SPACE. Written as
// rune escapes, never as literal whitespace characters in the source (E19).
// U+FEFF is deliberately absent (not White_Space in Unicode); U+0085 is present
// (ECMAScript's trim() omits it). Those two disagreements are the whole M9.
var goSpaceRunes = []rune{
	'\u0009', '\u000A', '\u000B', '\u000C', '\u000D', '\u0020', '\u0085', '\u00A0',
	'\u1680', '\u2000', '\u2001', '\u2002', '\u2003', '\u2004', '\u2005', '\u2006',
	'\u2007', '\u2008', '\u2009', '\u200A', '\u2028', '\u2029', '\u202F', '\u205F',
	'\u3000',
}

func TestGoSpaceSetIsExactlyUnicodeIsSpace(t *testing.T) {
	want := map[rune]bool{}
	for _, r := range goSpaceRunes {
		want[r] = true
	}
	if len(want) != 25 {
		t.Fatalf("goSpaceRunes has %d distinct members, want 25", len(want))
	}
	for r := rune(0); r <= 0x10FFFF; r++ {
		if unicode.IsSpace(r) != want[r] {
			t.Fatalf("unicode.IsSpace(%U) = %v, want %v -- the TypeScript port GO_SPACE would drift",
				r, unicode.IsSpace(r), want[r])
		}
	}
}

func TestTrimSpaceStripsNextLineButNotBom(t *testing.T) {
	if got := strings.TrimSpace("abc\u0085"); utf8.RuneCountInString(got) != 3 {
		t.Fatalf("TrimSpace(abc+NEL) = %q (%d runes), want 3", got, utf8.RuneCountInString(got))
	}
	if got := strings.TrimSpace("abc\uFEFF"); utf8.RuneCountInString(got) != 4 {
		t.Fatalf("TrimSpace(abc+BOM) = %q (%d runes), want 4", got, utf8.RuneCountInString(got))
	}
}

func TestRuneCountAgreesOnAstralScalars(t *testing.T) {
	if n := utf8.RuneCountInString(strings.Repeat("\U0001F600", 3)); n != 3 {
		t.Fatalf("RuneCountInString(emoji x3) = %d, want 3", n)
	}
	if n := utf8.RuneCountInString(strings.Repeat("\U0001F600", 500)); n != 500 {
		t.Fatalf("RuneCountInString(emoji x500) = %d, want 500", n)
	}
}

func TestValidateItemDetailStillAllowsEmptyDelegatedTo(t *testing.T) {
	if err := ValidateItemDetail("", 1.0); err != nil {
		t.Fatalf("ValidateItemDetail(empty, 1.0) = %v, want nil", err)
	}
}

// --- the shared fixture -------------------------------------------------
//
// textFixture is transcribed IDENTICALLY into web/src/domain/validate.test.ts.
// Change a row on both sides or on neither. Every exotic code point is a
// backslash-u escape, never a pasted character (E19).
//
// refusedBy: which server gate refuses a non-accept row -- "domain"
// (domain.Validate*, trims before counting) or "storage" (the SQLite length()
// CHECK, which sees the raw value NUL-truncated). "-" for accept rows.

type textField string

const (
	fieldTitle     textField = "title"
	fieldContext   textField = "context"
	fieldDelegated textField = "delegated"
	fieldNote      textField = "note"
	fieldProjNote  textField = "projectNote" // M20
)

type textCase struct {
	name      string
	field     textField
	raw       string
	accept    bool
	stored    string
	refusedBy string
}

var goSpaceAll = string(goSpaceRunes)

var textFixture = []textCase{
	{"plainTitle", fieldTitle, "Buy milk", true, "Buy milk", "-"},
	{"titleAsciiEdges", fieldTitle, "  Buy milk\t\n", true, "Buy milk", "-"},
	{"titleNbspEdges", fieldTitle, "\u00A0Buy milk\u00A0", true, "Buy milk", "-"},
	{"titleIdeographicSpaceEdges", fieldTitle, "\u3000Buy milk\u3000", true, "Buy milk", "-"},
	{"titleLineSeparatorEdge", fieldTitle, "Buy milk\u2028", true, "Buy milk", "-"},
	{"titleNextLineEdgeIsTrimmed", fieldTitle, "Buy milk\u0085", true, "Buy milk", "-"},
	{"titleBomEdgeIsNotTrimmed", fieldTitle, "Buy milk\uFEFF", true, "Buy milk\uFEFF", "-"},
	{"titleZeroWidthSpaceEdgeIsNotTrimmed", fieldTitle, "Buy milk\u200B", true, "Buy milk\u200B", "-"},
	{"titleMongolianVowelSepEdgeIsNotTrimmed", fieldTitle, "Buy milk\u180E", true, "Buy milk\u180E", "-"},
	{"titleInteriorWhitespaceIsUntouched", fieldTitle, "Buy\n\n  milk", true, "Buy\n\n  milk", "-"},
	{"blankTitleSpacesOnly", fieldTitle, "   ", false, "", "domain"},
	{"blankTitleEveryGoSpaceCodePoint", fieldTitle, goSpaceAll, false, "", "domain"},
	{"blankTitleNextLineOnly", fieldTitle, "\u0085", false, "", "domain"},
	{"bomOnlyTitleIsNotBlank", fieldTitle, "\uFEFF", true, "\uFEFF", "-"},
	{"titleAt500Ascii", fieldTitle, strings.Repeat("a", 500), true, strings.Repeat("a", 500), "-"},
	{"titleAt501Ascii", fieldTitle, strings.Repeat("a", 501), false, "", "domain"},
	{"titleAt500Astral", fieldTitle, strings.Repeat("\U0001F600", 500), true, strings.Repeat("\U0001F600", 500), "-"},
	{"titleAt501Astral", fieldTitle, strings.Repeat("\U0001F600", 501), false, "", "domain"},
	{"titleAt500PlusBomIsTooLong", fieldTitle, strings.Repeat("a", 500) + "\uFEFF", false, "", "domain"},
	{"titleAt500PlusNextLineFits", fieldTitle, strings.Repeat("a", 500) + "\u0085", true, strings.Repeat("a", 500), "-"},
	{"titleAt500WithAsciiPaddingFits", fieldTitle, "\u0020" + strings.Repeat("a", 500) + "\u0020", true, strings.Repeat("a", 500), "-"},
	{"contextNameAt100", fieldContext, strings.Repeat("c", 100), true, strings.Repeat("c", 100), "-"},
	{"contextNameAt101", fieldContext, strings.Repeat("c", 101), false, "", "domain"},
	{"contextNameAt100PlusBom", fieldContext, strings.Repeat("c", 100) + "\uFEFF", false, "", "domain"},
	{"contextNameNextLineOnlyIsBlank", fieldContext, "\u0085", false, "", "domain"},
	{"delegatedEmptyIsAllowed", fieldDelegated, "", true, "", "-"},
	{"delegatedBlankBecomesEmpty", fieldDelegated, "   ", true, "", "-"},
	{"delegatedTrailingSpaceIsStoredTrimmed", fieldDelegated, "Alex ", true, "Alex", "-"},
	{"delegatedAt200", fieldDelegated, strings.Repeat("d", 200), true, strings.Repeat("d", 200), "-"},
	{"delegatedAt201", fieldDelegated, strings.Repeat("d", 201), false, "", "domain"},
	{"delegatedAt200PlusBom", fieldDelegated, strings.Repeat("d", 200) + "\uFEFF", false, "", "domain"},
	{"delegatedAt200PlusNextLine", fieldDelegated, strings.Repeat("d", 200) + "\u0085", true, strings.Repeat("d", 200), "-"},
	{"noteIsNotTrimmed", fieldNote, "  hi  ", true, "  hi  ", "-"},
	{"noteAt100000", fieldNote, strings.Repeat("n", 100000), true, strings.Repeat("n", 100000), "-"},
	{"noteAt100001", fieldNote, strings.Repeat("n", 100001), false, "", "domain"},
	{"noteEmptyIsAllowed", fieldNote, "", true, "", "-"},
	{"titleWithALeadingNulIsStripped", fieldTitle, "\u0000Buy milk", true, "Buy milk", "-"},
	{"nulOnlyTitleIsBlank", fieldTitle, "\u0000", false, "", "storage"},
	{"titleAt500PlusNulFits", fieldTitle, strings.Repeat("a", 500) + "\u0000", true, strings.Repeat("a", 500), "-"},
	{"contextNameWithAnInteriorNulIsStripped", fieldContext, "ho\u0000me", true, "home", "-"},
	{"projectNoteIsNotTrimmed", fieldProjNote, "  plan  ", true, "  plan  ", "-"},
	{"projectNoteAt100000", fieldProjNote, strings.Repeat("p", 100000), true, strings.Repeat("p", 100000), "-"},
	{"projectNoteAt100001", fieldProjNote, strings.Repeat("p", 100001), false, "", "domain"},
}

func validateField(f textField, v string) error {
	switch f {
	case fieldTitle:
		return ValidateItem(v, "")
	case fieldContext:
		return ValidateContext(v)
	case fieldDelegated:
		return ValidateItemDetail(v, 1.0)
	case fieldNote:
		return ValidateItem("ok", v)
	case fieldProjNote:
		return ValidateProject("ok", "", v)
	}
	panic("unknown field " + string(f))
}

func TestTextFixtureServerAgrees(t *testing.T) {
	if len(textFixture) != 43 {
		t.Fatalf("textFixture has %d rows, want 43", len(textFixture))
	}
	for _, tc := range textFixture {
		tc := tc
		t.Run(tc.name, func(t *testing.T) {
			if tc.accept {
				if err := validateField(tc.field, tc.stored); err != nil {
					t.Fatalf("accept row: Validate(stored=%q) = %v, want nil", tc.stored, err)
				}
				return
			}
			err := validateField(tc.field, tc.raw)
			switch tc.refusedBy {
			case "domain":
				if err == nil || !errors.Is(err, ErrValidation) {
					t.Fatalf("domain-refused row: Validate(raw) = %v, want an error wrapping ErrValidation", err)
				}
			case "storage":
				// The domain layer PASSES this row -- it is the SQLite length()
				// CHECK (../store) that refuses it. Asserting nil here documents
				// the gap between the two gates. Pinned end-to-end by
				// TestSyncRejectsANulOnlyTitleAsInvalid.
				if err != nil {
					t.Fatalf("storage-refused row: Validate(raw) = %v, want nil (the storage gate, not the domain gate, refuses it)", err)
				}
			default:
				t.Fatalf("non-accept row has refusedBy=%q, want domain or storage", tc.refusedBy)
			}
		})
	}
}
