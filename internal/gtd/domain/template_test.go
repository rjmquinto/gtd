package domain

import (
	"errors"
	"fmt"
	"strings"
	"testing"
)

// --- the shared fixture (M23, the seventh port pair) ---------------------
//
// templateFixture is transcribed IDENTICALLY into
// web/src/domain/validate.test.ts. Change a row on both sides or on neither.
// `actions` is the raw JSON text as it crosses the wire. Every row is one the
// two sides must agree on; the client is legitimately STRICTER than this on
// shapes no fixture row exercises (e.g. it accepts only the 36-character UUID
// form, while uuid.Parse also takes braces and a urn: prefix).

const ctxA = "0190a1b2-c3d4-7e5f-8a9b-0c1d2e3f4a5b"

type templateCase struct {
	name    string
	tname   string
	actions string
	accept  bool
}

var templateFixture = []templateCase{
	{"emptyList", "Work reimbursement", `[]`, true},
	{"emptyText", "Work reimbursement", ``, true},
	{"nullText", "Work reimbursement", `null`, true},
	{"blankName", " \t ", `[]`, false},
	{"nameAtBound", strings.Repeat("n", 500), `[]`, true},
	{"nameOverBound", strings.Repeat("n", 501), `[]`, false},
	{"fullNext", "T", `[{"title":"Scan receipts","status":"next_action","delegated_to":"","context_ids":["` + ctxA + `"]}]`, true},
	{"waitingWithWho", "T", `[{"title":"Wait for transaction interface","status":"waiting_for","delegated_to":"Finance","context_ids":[]}]`, true},
	{"minimalAction", "T", `[{"title":"File in system","status":"next_action"}]`, true},
	{"nullOptionals", "T", `[{"title":"a","status":"next_action","delegated_to":null,"context_ids":null}]`, true},
	{"unknownKeyIgnored", "T", `[{"title":"a","status":"next_action","defer":"2026-01-01"}]`, true},
	{"someday", "T", `[{"title":"a","status":"someday"}]`, false},
	{"missingStatus", "T", `[{"title":"a"}]`, false},
	{"blankTitle", "T", `[{"title":"  ","status":"next_action"}]`, false},
	{"missingTitle", "T", `[{"status":"next_action"}]`, false},
	{"numberTitle", "T", `[{"title":5,"status":"next_action"}]`, false},
	{"notAnArray", "T", `{}`, false},
	{"nullElement", "T", `[null]`, false},
	{"arrayElement", "T", `[[]]`, false},
	{"malformedJSON", "T", `[{`, false},
	{"badContextID", "T", `[{"title":"a","status":"next_action","context_ids":["home"]}]`, false},
	{"nullContextID", "T", `[{"title":"a","status":"next_action","context_ids":[null]}]`, false},
	{"whoAtBound", "T", `[{"title":"a","status":"waiting_for","delegated_to":"` + strings.Repeat("w", 200) + `"}]`, true},
	{"whoOverBound", "T", `[{"title":"a","status":"waiting_for","delegated_to":"` + strings.Repeat("w", 201) + `"}]`, false},
}

func TestTemplateFixtureServerAgrees(t *testing.T) {
	if len(templateFixture) != 24 {
		t.Fatalf("templateFixture has %d rows, want 24", len(templateFixture))
	}
	for _, tc := range templateFixture {
		tc := tc
		t.Run(tc.name, func(t *testing.T) {
			err := ValidateProjectTemplate(tc.tname, "", "", tc.actions)
			if tc.accept && err != nil {
				t.Fatalf("accept row: %v", err)
			}
			if !tc.accept && (err == nil || !errors.Is(err, ErrValidation)) {
				t.Fatalf("reject row: err = %v, want an error wrapping ErrValidation", err)
			}
		})
	}
}

// actionsJSON builds n minimal actions, each with k context ids.
func actionsJSON(n, k int) string {
	ids := make([]string, k)
	for i := range ids {
		ids[i] = `"` + ctxA + `"`
	}
	one := `{"title":"a","status":"next_action","context_ids":[` + strings.Join(ids, ",") + `]}`
	parts := make([]string, n)
	for i := range parts {
		parts[i] = one
	}
	return "[" + strings.Join(parts, ",") + "]"
}

// The two count bounds, asserted the same way on the TypeScript side.
func TestTemplateCountBounds(t *testing.T) {
	cases := []struct {
		n, k   int
		accept bool
	}{
		{MaxTemplateActions, 0, true},
		{MaxTemplateActions + 1, 0, false},
		{1, MaxTemplateActionCtxs, true},
		{1, MaxTemplateActionCtxs + 1, false},
	}
	for _, c := range cases {
		t.Run(fmt.Sprintf("%dx%d", c.n, c.k), func(t *testing.T) {
			err := ValidateProjectTemplate("T", "", "", actionsJSON(c.n, c.k))
			if c.accept != (err == nil) {
				t.Fatalf("n=%d k=%d: err = %v, want accept=%v", c.n, c.k, err, c.accept)
			}
		})
	}
	if MaxTemplateActions != 50 || MaxTemplateActionCtxs != 20 {
		t.Fatalf("bounds changed (%d, %d): change web/src/domain/validate.ts too",
			MaxTemplateActions, MaxTemplateActionCtxs)
	}
}

func TestParseTemplateActionsKeepsOrder(t *testing.T) {
	got, err := ParseTemplateActions(`[{"title":"one","status":"next_action"},{"title":"two","status":"waiting_for","delegated_to":"Ana"}]`)
	if err != nil {
		t.Fatal(err)
	}
	if len(got) != 2 || got[0].Title != "one" || got[1].Title != "two" || got[1].DelegatedTo != "Ana" {
		t.Fatalf("parsed = %+v", got)
	}
}

func TestValidateProjectTemplateBoundsOutcomeAndNote(t *testing.T) {
	long := strings.Repeat("x", maxTextLen+1)
	if err := ValidateProjectTemplate("T", long, "", "[]"); err == nil {
		t.Fatal("over-long outcome accepted")
	}
	if err := ValidateProjectTemplate("T", "", long, "[]"); err == nil {
		t.Fatal("over-long note accepted")
	}
}
