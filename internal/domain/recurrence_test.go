package domain

import (
	"errors"
	"go/parser"
	"go/token"
	"reflect"
	"strings"
	"testing"
)

// --- helpers ---------------------------------------------------------------

func mustParseRule(t *testing.T, s string) Rule {
	t.Helper()
	r, err := ParseRule(s)
	if err != nil {
		t.Fatalf("ParseRule(%q) unexpected error: %v", s, err)
	}
	return r
}

func nextOcc(t *testing.T, rule, from, today string) string {
	t.Helper()
	r := mustParseRule(t, rule)
	got, err := NextOccurrence(r, DateTime(from), Date(today))
	if err != nil {
		t.Fatalf("NextOccurrence(%q, %q, %q): %v", rule, from, today, err)
	}
	return string(got)
}

func assertNext(t *testing.T, rule, from, today, want string) {
	t.Helper()
	if got := nextOcc(t, rule, from, today); got != want {
		t.Errorf("NextOccurrence(%q, %q, %q) = %q, want %q", rule, from, today, got, want)
	}
}

// mode1Case is one calendar-anchored fixture row (§3.2.5).
type mode1Case struct{ rule, from, today, want string }

var mode1Fixture = []mode1Case{
	{"FREQ=DAILY;INTERVAL=1", "2026-03-09T00:00", "2026-03-09", "2026-03-10T00:00"},
	{"FREQ=DAILY;INTERVAL=1", "2026-03-09T00:00", "2026-04-01", "2026-04-01T00:00"},
	{"FREQ=DAILY;INTERVAL=7", "2026-03-09T00:00", "2026-04-01", "2026-04-06T00:00"},
	{"FREQ=WEEKLY;INTERVAL=1;BYDAY=TU", "2026-03-03T14:00", "2026-03-03", "2026-03-10T14:00"},
	{"FREQ=WEEKLY;INTERVAL=1;BYDAY=TU", "2026-03-03T14:00", "2026-03-24", "2026-03-24T14:00"},
	{"FREQ=WEEKLY;INTERVAL=1;BYDAY=MO,WE,FR", "2026-03-02T00:00", "2026-03-02", "2026-03-04T00:00"},
	{"FREQ=WEEKLY;INTERVAL=1;BYDAY=MO,WE,FR", "2026-03-06T00:00", "2026-03-06", "2026-03-09T00:00"},
	{"FREQ=WEEKLY;INTERVAL=2;BYDAY=MO,WE,FR", "2026-03-06T00:00", "2026-03-06", "2026-03-16T00:00"},
	{"FREQ=WEEKLY;INTERVAL=2;BYDAY=MO,WE,FR", "2026-03-02T00:00", "2026-03-02", "2026-03-04T00:00"},
	{"FREQ=WEEKLY;INTERVAL=1;BYDAY=MO", "2026-03-04T00:00", "2026-03-04", "2026-03-09T00:00"},
	{"FREQ=MONTHLY;INTERVAL=1;BYMONTHDAY=1", "2026-03-01T00:00", "2026-03-01", "2026-04-01T00:00"},
	{"FREQ=MONTHLY;INTERVAL=1;BYMONTHDAY=-1", "2026-01-31T00:00", "2026-02-01", "2026-02-28T00:00"},
	{"FREQ=MONTHLY;INTERVAL=1;BYMONTHDAY=-1", "2026-02-28T00:00", "2026-03-01", "2026-03-31T00:00"},
	{"FREQ=MONTHLY;INTERVAL=1;BYMONTHDAY=-1", "2026-01-31T00:00", "2026-04-15", "2026-04-30T00:00"},
	{"FREQ=MONTHLY;INTERVAL=1;BYMONTHDAY=31", "2026-01-31T09:30", "2026-02-01", "2026-02-28T09:30"},
	{"FREQ=MONTHLY;INTERVAL=1;BYMONTHDAY=31", "2024-01-31T09:30", "2024-02-01", "2024-02-29T09:30"},
	{"FREQ=MONTHLY;INTERVAL=1;BYMONTHDAY=31", "2026-02-28T09:30", "2026-03-01", "2026-03-31T09:30"},
	{"FREQ=MONTHLY;INTERVAL=1;BYMONTHDAY=31", "2026-01-31T09:30", "2026-03-15", "2026-03-31T09:30"},
	{"FREQ=MONTHLY;INTERVAL=1;BYDAY=2TU", "2026-03-10T00:00", "2026-03-10", "2026-04-14T00:00"},
	{"FREQ=MONTHLY;INTERVAL=1;BYDAY=2TU", "2026-03-10T00:00", "2026-06-01", "2026-06-09T00:00"},
	{"FREQ=MONTHLY;INTERVAL=1;BYDAY=-1FR", "2026-03-27T00:00", "2026-03-28", "2026-04-24T00:00"},
	{"FREQ=MONTHLY;INTERVAL=1;BYDAY=-1FR", "2026-06-26T00:00", "2026-06-27", "2026-07-31T00:00"},
	{"FREQ=MONTHLY;INTERVAL=2;BYMONTHDAY=15", "2026-11-15T00:00", "2026-11-15", "2027-01-15T00:00"},
	// OFF-lattice anchor, `from` AFTER its month's lattice point (20th vs 15th):
	// k=0's candidate (2026-03-15) fails the `cand > from` guard, so both k=0 and
	// k=1 land on 2026-04-15. Exercises the guard.
	{"FREQ=MONTHLY;INTERVAL=1;BYMONTHDAY=15", "2026-03-20T09:00", "2026-03-01", "2026-04-15T09:00"},
	// OFF-lattice anchor, `from` BEFORE its month's lattice point (5th vs 15th):
	// k=0's candidate (2026-03-15) passes `cand > from` and is >= today, so k=0
	// returns 2026-03-15 while a k=1 search would skip to 2026-04-15. This row is
	// the one that actually distinguishes the k=0+guard form from k=1 — a k=1
	// port would fail here and nowhere else.
	{"FREQ=MONTHLY;INTERVAL=1;BYMONTHDAY=15", "2026-03-05T09:00", "2026-03-01", "2026-03-15T09:00"},
	{"FREQ=YEARLY;INTERVAL=2;BYMONTH=10;BYMONTHDAY=14", "2026-10-14T00:00", "2026-10-14", "2028-10-14T00:00"},
	{"FREQ=YEARLY;INTERVAL=1;BYMONTH=2;BYMONTHDAY=29", "2024-02-29T00:00", "2025-01-01", "2025-02-28T00:00"},
	{"FREQ=YEARLY;INTERVAL=1;BYMONTH=2;BYMONTHDAY=29", "2027-02-28T00:00", "2028-01-01", "2028-02-29T00:00"},
	{"FREQ=YEARLY;INTERVAL=2;BYMONTH=2;BYMONTHDAY=29", "2024-02-29T00:00", "2025-01-01", "2026-02-28T00:00"},
	{"FREQ=DAILY;INTERVAL=1", "2026-05-01T00:00", "2026-03-09", "2026-05-02T00:00"},
}

// mode2Fixture is the completion-anchored table (§3.2.5). Same shape as
// mode1Fixture; `today` IS the completion day and `from` supplies only the time
// of day. The TS port reuses this table verbatim.
var mode2Fixture = []mode1Case{
	{"AFTER=14;UNIT=DAY", "2026-03-09T08:00", "2026-03-09", "2026-03-23T08:00"},  // on time, one step
	{"AFTER=14;UNIT=DAY", "2026-03-09T08:00", "2026-03-11", "2026-03-25T08:00"},  // 2 days late -> from the LATE completion, not 12
	{"AFTER=2;UNIT=WEEK", "2026-03-09T08:00", "2026-03-20", "2026-04-03T08:00"},  // week unit
	{"AFTER=1;UNIT=MONTH", "2026-01-15T00:00", "2026-01-31", "2026-02-28T00:00"}, // month unit clamps from the completion day
	{"AFTER=1;UNIT=MONTH", "2026-02-28T00:00", "2026-02-28", "2026-03-28T00:00"}, // ratchets, by design (contrast mode 1's preserved anchor)
	{"AFTER=3;UNIT=DAY", "2026-05-01T00:00", "2026-03-09", "2026-03-12T00:00"},   // early completion goes backwards -- correct
	{"AFTER=14;UNIT=DAY", "2026-03-09T08:00", "2026-09-01", "2026-09-15T08:00"},  // no roll-forward, no catch-up, no lattice
}

// --- grammar (9) ---------------------------------------------------------

func TestParseRuleDisambiguatesModeByFirstToken(t *testing.T) {
	if r := mustParseRule(t, "FREQ=DAILY;INTERVAL=1"); r.Mode != ModeCalendar {
		t.Errorf("FREQ= -> %q, want calendar", r.Mode)
	}
	if r := mustParseRule(t, "AFTER=14;UNIT=DAY"); r.Mode != ModeCompletion {
		t.Errorf("AFTER= -> %q, want completion", r.Mode)
	}
}

func TestParseRuleAcceptsCalendarGrammar(t *testing.T) {
	cases := map[string]Rule{
		"FREQ=MONTHLY;INTERVAL=1;BYMONTHDAY=1":              {Mode: ModeCalendar, Freq: FreqMonthly, Interval: 1, ByMonthDay: 1},
		"FREQ=MONTHLY;INTERVAL=1;BYMONTHDAY=-1":             {Mode: ModeCalendar, Freq: FreqMonthly, Interval: 1, ByMonthDay: -1},
		"FREQ=MONTHLY;INTERVAL=1;BYDAY=2TU":                 {Mode: ModeCalendar, Freq: FreqMonthly, Interval: 1, Ordinal: 2, OrdDay: Tue},
		"FREQ=MONTHLY;INTERVAL=1;BYDAY=-1FR":                {Mode: ModeCalendar, Freq: FreqMonthly, Interval: 1, Ordinal: -1, OrdDay: Fri},
		"FREQ=WEEKLY;INTERVAL=1;BYDAY=TU":                   {Mode: ModeCalendar, Freq: FreqWeekly, Interval: 1, ByDay: []Weekday{Tue}},
		"FREQ=YEARLY;INTERVAL=2;BYMONTH=10;BYMONTHDAY=14":   {Mode: ModeCalendar, Freq: FreqYearly, Interval: 2, ByMonth: 10, ByMonthDay: 14},
		"FREQ=DAILY;INTERVAL=366":                           {Mode: ModeCalendar, Freq: FreqDaily, Interval: 366},
		"FREQ=WEEKLY;INTERVAL=1;BYDAY=MO,TU,WE,TH,FR,SA,SU": {Mode: ModeCalendar, Freq: FreqWeekly, Interval: 1, ByDay: []Weekday{Mon, Tue, Wed, Thu, Fri, Sat, Sun}},
		"FREQ=MONTHLY;INTERVAL=1;BYDAY=1MO":                 {Mode: ModeCalendar, Freq: FreqMonthly, Interval: 1, Ordinal: 1, OrdDay: Mon},
		"FREQ=MONTHLY;INTERVAL=1;BYDAY=4TH":                 {Mode: ModeCalendar, Freq: FreqMonthly, Interval: 1, Ordinal: 4, OrdDay: Thu},
		"FREQ=MONTHLY;INTERVAL=1;BYDAY=-1SU":                {Mode: ModeCalendar, Freq: FreqMonthly, Interval: 1, Ordinal: -1, OrdDay: Sun},
		"FREQ=YEARLY;INTERVAL=1;BYMONTH=2;BYMONTHDAY=29":    {Mode: ModeCalendar, Freq: FreqYearly, Interval: 1, ByMonth: 2, ByMonthDay: 29},
	}
	for s, want := range cases {
		got, err := ParseRule(s)
		if err != nil {
			t.Errorf("ParseRule(%q): %v", s, err)
			continue
		}
		if !reflect.DeepEqual(got, want) {
			t.Errorf("ParseRule(%q) = %+v, want %+v", s, got, want)
		}
	}
}

func TestParseRuleRejectsNonCanonicalCalendar(t *testing.T) {
	for _, s := range []string{
		"freq=daily;interval=1",
		"INTERVAL=1;FREQ=DAILY",
		"FREQ=YEARLY;INTERVAL=1;BYMONTHDAY=1;BYMONTH=10",
		"FREQ=DAILY; INTERVAL=1",
		"FREQ=DAILY;INTERVAL=0",
		"FREQ=DAILY;INTERVAL=367",
		"FREQ=DAILY;INTERVAL=-1",
		"FREQ=DAILY;INTERVAL=01",
		"FREQ=MONTHLY;INTERVAL=1;BYMONTHDAY=+1",
		"FREQ=WEEKLY;INTERVAL=1",
		"FREQ=WEEKLY;INTERVAL=1;BYDAY=2TU",
		"FREQ=MONTHLY;INTERVAL=1;BYDAY=MO",
		"FREQ=MONTHLY;INTERVAL=1;BYDAY=2TU,3WE",
		"FREQ=MONTHLY;INTERVAL=1;BYDAY=5TU",
		"FREQ=MONTHLY;INTERVAL=1;BYDAY=2TU;BYMONTHDAY=1",
		"FREQ=MONTHLY;INTERVAL=1",
		"FREQ=DAILY;INTERVAL=1;BYDAY=MO",
		"FREQ=MONTHLY;INTERVAL=1;BYMONTHDAY=0",
		"FREQ=MONTHLY;INTERVAL=1;BYMONTHDAY=32",
		"FREQ=MONTHLY;INTERVAL=1;BYMONTHDAY=-2",
		"FREQ=YEARLY;INTERVAL=1;BYMONTH=0;BYMONTHDAY=1",
		"FREQ=YEARLY;INTERVAL=1;BYMONTH=13;BYMONTHDAY=1",
		"FREQ=MONTHLY;INTERVAL=1;BYMONTH=2;BYMONTHDAY=1",
		"FREQ=YEARLY;INTERVAL=1;BYMONTHDAY=1",
		"FREQ=YEARLY;INTERVAL=1;BYMONTH=11;BYDAY=-1TH",
		"FREQ=WEEKLY;INTERVAL=1;BYDAY=MO,MO",
		"FREQ=WEEKLY;INTERVAL=1;BYDAY=WE,MO",
		"FREQ=WEEKLY;INTERVAL=1;BYDAY=XX",
		"FREQ=HOURLY;INTERVAL=1",
		"FREQ=DAILY;INTERVAL=1;COUNT=5",
		"FREQ=DAILY;INTERVAL=1;UNTIL=20261231",
		"FREQ=DAILY;INTERVAL=1;BYSETPOS=1",
		"FREQ=DAILY;INTERVAL=1;",
		"",
	} {
		if _, err := ParseRule(s); !errors.Is(err, ErrValidation) {
			t.Errorf("ParseRule(%q) = %v, want ErrValidation", s, err)
		}
	}
}

func TestParseRuleAcceptsCompletionGrammar(t *testing.T) {
	cases := map[string]Rule{
		"AFTER=1;UNIT=DAY":   {Mode: ModeCompletion, After: 1, Unit: UnitDay},
		"AFTER=14;UNIT=DAY":  {Mode: ModeCompletion, After: 14, Unit: UnitDay},
		"AFTER=6;UNIT=WEEK":  {Mode: ModeCompletion, After: 6, Unit: UnitWeek},
		"AFTER=3;UNIT=MONTH": {Mode: ModeCompletion, After: 3, Unit: UnitMonth},
		"AFTER=366;UNIT=DAY": {Mode: ModeCompletion, After: 366, Unit: UnitDay},
	}
	for s, want := range cases {
		got, err := ParseRule(s)
		if err != nil {
			t.Errorf("ParseRule(%q): %v", s, err)
			continue
		}
		if !reflect.DeepEqual(got, want) {
			t.Errorf("ParseRule(%q) = %+v, want %+v", s, got, want)
		}
	}
}

func TestParseRuleRejectsNonCanonicalCompletion(t *testing.T) {
	for _, s := range []string{
		"AFTER=0;UNIT=DAY",
		"AFTER=367;UNIT=DAY",
		"AFTER=-1;UNIT=DAY",
		"AFTER=014;UNIT=DAY",
		"AFTER=14;UNIT=YEAR",
		"AFTER=14;UNIT=day",
		"AFTER=14",
		"UNIT=DAY;AFTER=14",
		"AFTER=14;UNIT=DAY;FROM=COMPLETION",
		"AFTER=14;UNIT=DAY;",
		"after=14;unit=day",
	} {
		if _, err := ParseRule(s); !errors.Is(err, ErrValidation) {
			t.Errorf("ParseRule(%q) = %v, want ErrValidation", s, err)
		}
	}
}

func TestParseRuleRejectsMixedGrammars(t *testing.T) {
	for _, s := range []string{
		"FREQ=DAILY;INTERVAL=1;UNIT=DAY",
		"AFTER=14;UNIT=DAY;BYDAY=MO",
		"AFTER=14;FREQ=DAILY",
		"FREQ=DAILY;AFTER=14",
	} {
		if _, err := ParseRule(s); !errors.Is(err, ErrValidation) {
			t.Errorf("ParseRule(%q) = %v, want ErrValidation", s, err)
		}
	}
}

func TestRuleStringIsCanonicalAndRoundTrips(t *testing.T) {
	for _, s := range []string{
		"FREQ=DAILY;INTERVAL=1",
		"FREQ=DAILY;INTERVAL=7",
		"FREQ=WEEKLY;INTERVAL=1;BYDAY=TU",
		"FREQ=WEEKLY;INTERVAL=2;BYDAY=MO,WE,FR",
		"FREQ=WEEKLY;INTERVAL=1;BYDAY=MO,TU,WE,TH,FR,SA,SU",
		"FREQ=MONTHLY;INTERVAL=1;BYMONTHDAY=1",
		"FREQ=MONTHLY;INTERVAL=1;BYMONTHDAY=-1",
		"FREQ=MONTHLY;INTERVAL=1;BYDAY=2TU",
		"FREQ=MONTHLY;INTERVAL=1;BYDAY=-1FR",
		"FREQ=YEARLY;INTERVAL=2;BYMONTH=10;BYMONTHDAY=14",
		"FREQ=YEARLY;INTERVAL=1;BYMONTH=2;BYMONTHDAY=29",
		"AFTER=1;UNIT=DAY",
		"AFTER=14;UNIT=DAY",
		"AFTER=6;UNIT=WEEK",
		"AFTER=3;UNIT=MONTH",
	} {
		r := mustParseRule(t, s)
		if r.String() != s {
			t.Errorf("Rule.String() = %q, want %q", r.String(), s)
		}
		if again := mustParseRule(t, r.String()); !reflect.DeepEqual(again, r) {
			t.Errorf("ParseRule(r.String()) != r for %q", s)
		}
	}
}

func TestRuleGrammarCarriesNoTime(t *testing.T) {
	for _, s := range []string{
		"FREQ=DAILY;INTERVAL=1",
		"FREQ=WEEKLY;INTERVAL=1;BYDAY=TU",
		"FREQ=MONTHLY;INTERVAL=1;BYDAY=2TU",
		"FREQ=MONTHLY;INTERVAL=1;BYMONTHDAY=-1",
		"FREQ=YEARLY;INTERVAL=2;BYMONTH=10;BYMONTHDAY=14",
		"AFTER=14;UNIT=DAY",
		"AFTER=3;UNIT=MONTH",
	} {
		out := mustParseRule(t, s).String()
		if strings.Contains(out, ":") {
			t.Errorf("%q serializes with a colon: %q", s, out)
		}
		// no HH:MM time designator: no 'T' immediately followed by a digit.
		for i := 0; i+1 < len(out); i++ {
			if out[i] == 'T' && out[i+1] >= '0' && out[i+1] <= '9' {
				t.Errorf("%q serializes with a time designator: %q", s, out)
			}
		}
	}
}

func TestDatesPackageDoesNotImportTime(t *testing.T) {
	for _, f := range []string{"dates.go", "recurrence.go"} {
		fset := token.NewFileSet()
		af, err := parser.ParseFile(fset, f, nil, parser.ImportsOnly)
		if err != nil {
			t.Fatalf("parse %s: %v", f, err)
		}
		for _, imp := range af.Imports {
			p := strings.Trim(imp.Path.Value, `"`)
			if p == "time" || p == "crypto/sha1" {
				t.Errorf("%s imports %q — forbidden (byte-identical TS port, no SHA-1)", f, p)
			}
		}
	}
}

// --- mode 1 NextOccurrence (22) -----------------------------------------

func TestNextOccurrenceDailyOnTime(t *testing.T) {
	assertNext(t, "FREQ=DAILY;INTERVAL=1", "2026-03-09T00:00", "2026-03-09", "2026-03-10T00:00")
}
func TestNextOccurrenceDailyRollsForward(t *testing.T) {
	assertNext(t, "FREQ=DAILY;INTERVAL=1", "2026-03-09T00:00", "2026-04-01", "2026-04-01T00:00")
}
func TestNextOccurrenceDailyIntervalLandsOnTheLattice(t *testing.T) {
	assertNext(t, "FREQ=DAILY;INTERVAL=7", "2026-03-09T00:00", "2026-04-01", "2026-04-06T00:00")
}
func TestNextOccurrenceWeeklyEveryTuesday(t *testing.T) {
	assertNext(t, "FREQ=WEEKLY;INTERVAL=1;BYDAY=TU", "2026-03-03T14:00", "2026-03-03", "2026-03-10T14:00")
}
func TestNextOccurrenceWeeklyCatchUpSkipsMissedDays(t *testing.T) {
	assertNext(t, "FREQ=WEEKLY;INTERVAL=1;BYDAY=TU", "2026-03-03T14:00", "2026-03-24", "2026-03-24T14:00")
}
func TestNextOccurrenceWeeklySameWeek(t *testing.T) {
	assertNext(t, "FREQ=WEEKLY;INTERVAL=1;BYDAY=MO,WE,FR", "2026-03-02T00:00", "2026-03-02", "2026-03-04T00:00")
}
func TestNextOccurrenceWeeklyRollsToNextWeek(t *testing.T) {
	assertNext(t, "FREQ=WEEKLY;INTERVAL=1;BYDAY=MO,WE,FR", "2026-03-06T00:00", "2026-03-06", "2026-03-09T00:00")
}
func TestNextOccurrenceWeeklyIntervalSkipsWholeWeeks(t *testing.T) {
	assertNext(t, "FREQ=WEEKLY;INTERVAL=2;BYDAY=MO,WE,FR", "2026-03-06T00:00", "2026-03-06", "2026-03-16T00:00")
}
func TestNextOccurrenceWeeklyIntervalKeepsIntraWeekDays(t *testing.T) {
	assertNext(t, "FREQ=WEEKLY;INTERVAL=2;BYDAY=MO,WE,FR", "2026-03-02T00:00", "2026-03-02", "2026-03-04T00:00")
}
func TestNextOccurrenceWeeklyFromANonRuleDay(t *testing.T) {
	assertNext(t, "FREQ=WEEKLY;INTERVAL=1;BYDAY=MO", "2026-03-04T00:00", "2026-03-04", "2026-03-09T00:00")
}
func TestNextOccurrenceFirstDayOfMonth(t *testing.T) {
	assertNext(t, "FREQ=MONTHLY;INTERVAL=1;BYMONTHDAY=1", "2026-03-01T00:00", "2026-03-01", "2026-04-01T00:00")
}
func TestNextOccurrenceLastDayOfMonth(t *testing.T) {
	assertNext(t, "FREQ=MONTHLY;INTERVAL=1;BYMONTHDAY=-1", "2026-01-31T00:00", "2026-02-01", "2026-02-28T00:00")
	assertNext(t, "FREQ=MONTHLY;INTERVAL=1;BYMONTHDAY=-1", "2026-02-28T00:00", "2026-03-01", "2026-03-31T00:00")
}
func TestNextOccurrenceLastDayCatchUpAcrossFebruary(t *testing.T) {
	assertNext(t, "FREQ=MONTHLY;INTERVAL=1;BYMONTHDAY=-1", "2026-01-31T00:00", "2026-04-15", "2026-04-30T00:00")
}
func TestNextOccurrenceMonthlyClampsToMonthEnd(t *testing.T) {
	assertNext(t, "FREQ=MONTHLY;INTERVAL=1;BYMONTHDAY=31", "2026-01-31T09:30", "2026-02-01", "2026-02-28T09:30")
	assertNext(t, "FREQ=MONTHLY;INTERVAL=1;BYMONTHDAY=31", "2024-01-31T09:30", "2024-02-01", "2024-02-29T09:30")
}
func TestNextOccurrenceMonthlyAnchorIsNotRewritten(t *testing.T) {
	x := nextOcc(t, "FREQ=MONTHLY;INTERVAL=1;BYMONTHDAY=31", "2026-01-31T00:00", "2026-01-31")
	if x != "2026-02-28T00:00" {
		t.Fatalf("step 1 = %q, want 2026-02-28T00:00", x)
	}
	y := nextOcc(t, "FREQ=MONTHLY;INTERVAL=1;BYMONTHDAY=31", x, DateTime(x).Date().String())
	if y != "2026-03-31T00:00" {
		t.Fatalf("step 2 = %q, want 2026-03-31T00:00 (a ratcheted anchor would give 2026-03-28)", y)
	}
	z := nextOcc(t, "FREQ=MONTHLY;INTERVAL=1;BYMONTHDAY=31", y, DateTime(y).Date().String())
	if z != "2026-04-30T00:00" {
		t.Fatalf("step 3 = %q, want 2026-04-30T00:00", z)
	}
}
func TestNextOccurrenceMonthlyCatchUpAcrossFebruaryKeepsThe31st(t *testing.T) {
	assertNext(t, "FREQ=MONTHLY;INTERVAL=1;BYMONTHDAY=31", "2026-01-31T09:30", "2026-03-15", "2026-03-31T09:30")
}
func TestNextOccurrence2ndTuesday(t *testing.T) {
	assertNext(t, "FREQ=MONTHLY;INTERVAL=1;BYDAY=2TU", "2026-03-10T00:00", "2026-03-10", "2026-04-14T00:00")
}
func TestNextOccurrence2ndTuesdayCatchUp(t *testing.T) {
	assertNext(t, "FREQ=MONTHLY;INTERVAL=1;BYDAY=2TU", "2026-03-10T00:00", "2026-06-01", "2026-06-09T00:00")
}
func TestNextOccurrenceLastFridayCrossesMonth(t *testing.T) {
	assertNext(t, "FREQ=MONTHLY;INTERVAL=1;BYDAY=-1FR", "2026-03-27T00:00", "2026-03-28", "2026-04-24T00:00")
	assertNext(t, "FREQ=MONTHLY;INTERVAL=1;BYDAY=-1FR", "2026-06-26T00:00", "2026-06-27", "2026-07-31T00:00")
}
func TestNextOccurrenceMonthlyCrossesYear(t *testing.T) {
	assertNext(t, "FREQ=MONTHLY;INTERVAL=2;BYMONTHDAY=15", "2026-11-15T00:00", "2026-11-15", "2027-01-15T00:00")
}
func TestNextOccurrenceYearlyEveryTwoYears(t *testing.T) {
	assertNext(t, "FREQ=YEARLY;INTERVAL=2;BYMONTH=10;BYMONTHDAY=14", "2026-10-14T00:00", "2026-10-14", "2028-10-14T00:00")
}
func TestNextOccurrenceYearlyEveryTwoYearsFeb29(t *testing.T) {
	assertNext(t, "FREQ=YEARLY;INTERVAL=1;BYMONTH=2;BYMONTHDAY=29", "2024-02-29T00:00", "2025-01-01", "2025-02-28T00:00")
	assertNext(t, "FREQ=YEARLY;INTERVAL=1;BYMONTH=2;BYMONTHDAY=29", "2027-02-28T00:00", "2028-01-01", "2028-02-29T00:00")
	assertNext(t, "FREQ=YEARLY;INTERVAL=2;BYMONTH=2;BYMONTHDAY=29", "2024-02-29T00:00", "2025-01-01", "2026-02-28T00:00")
}

// --- mode 1 invariants and mode 2 arithmetic (11) -----------------------

func TestNextOccurrenceCompletedEarlyStepsExactlyOnce(t *testing.T) {
	assertNext(t, "FREQ=DAILY;INTERVAL=1", "2026-05-01T00:00", "2026-03-09", "2026-05-02T00:00")
}

func TestNextOccurrenceIsStrictlyAfterFromModeOneOnly(t *testing.T) {
	for _, c := range mode1Fixture {
		got := nextOcc(t, c.rule, c.from, c.today)
		if !(got > c.from) {
			t.Errorf("mode-1 %q from %q: next %q not strictly after from", c.rule, c.from, got)
		}
	}
}

func TestNextOccurrenceIsOnOrAfterTodayModeOneOnly(t *testing.T) {
	for _, c := range mode1Fixture {
		if string(DateTime(c.from).Date()) >= c.today {
			continue
		}
		got := nextOcc(t, c.rule, c.from, c.today)
		if string(DateTime(got).Date()) < c.today {
			t.Errorf("mode-1 %q from %q today %q: next date %q before today", c.rule, c.from, c.today, DateTime(got).Date())
		}
	}
}

func TestNextOccurrenceCalendarModeMatchesFixture(t *testing.T) {
	for _, c := range mode1Fixture {
		assertNext(t, c.rule, c.from, c.today, c.want)
	}
}

func TestNextOccurrenceCompletionModeMatchesFixture(t *testing.T) {
	for _, c := range mode2Fixture {
		assertNext(t, c.rule, c.from, c.today, c.want)
	}
}

func TestCompletionModeIntervalFromCompletionNotDueDate(t *testing.T) {
	assertNext(t, "AFTER=14;UNIT=DAY", "2026-03-09T08:00", "2026-03-09", "2026-03-23T08:00")
}
func TestCompletionModeLateCompletionUsesActualDate(t *testing.T) {
	assertNext(t, "AFTER=14;UNIT=DAY", "2026-03-09T08:00", "2026-03-11", "2026-03-25T08:00")
}
func TestCompletionModeIgnoresRollForwardEntirely(t *testing.T) {
	assertNext(t, "AFTER=14;UNIT=DAY", "2026-03-09T08:00", "2026-09-01", "2026-09-15T08:00")
}
func TestCompletionModeEarlyCompletionMayGoBackwards(t *testing.T) {
	got := nextOcc(t, "AFTER=3;UNIT=DAY", "2026-05-01T00:00", "2026-03-09")
	if got != "2026-03-12T00:00" {
		t.Fatalf("got %q, want 2026-03-12T00:00", got)
	}
	if !(got < "2026-05-01T00:00") {
		t.Fatalf("mode-2 early completion should return earlier than from; got %q", got)
	}
}
func TestCompletionModeWeekUnit(t *testing.T) {
	assertNext(t, "AFTER=2;UNIT=WEEK", "2026-03-09T08:00", "2026-03-20", "2026-04-03T08:00")
}
func TestCompletionModeMonthUnitClampsDay(t *testing.T) {
	assertNext(t, "AFTER=1;UNIT=MONTH", "2026-01-15T00:00", "2026-01-31", "2026-02-28T00:00")
	assertNext(t, "AFTER=1;UNIT=MONTH", "2026-06-10T09:00", "2024-01-31", "2024-02-29T09:00")
}
func TestCompletionModeMonthUnitRatchetsByDesign(t *testing.T) {
	x := nextOcc(t, "AFTER=1;UNIT=MONTH", "2026-01-15T00:00", "2026-01-31")
	if x != "2026-02-28T00:00" {
		t.Fatalf("step 1 = %q, want 2026-02-28T00:00", x)
	}
	y := nextOcc(t, "AFTER=1;UNIT=MONTH", x, DateTime(x).Date().String())
	if y != "2026-03-28T00:00" {
		t.Fatalf("step 2 = %q, want 2026-03-28T00:00 — mode 2 ratchets, unlike mode 1's preserved anchor", y)
	}
}
func TestCompletionModeIgnoresOccurrenceDateExceptTime(t *testing.T) {
	for _, from := range []string{"2020-01-01T06:45", "2030-12-31T06:45", "2026-03-09T06:45"} {
		if got := nextOcc(t, "AFTER=7;UNIT=DAY", from, "2026-03-09"); got != "2026-03-16T06:45" {
			t.Errorf("from %q -> %q, want 2026-03-16T06:45", from, got)
		}
	}
}

// --- time of day, purity, unchanged guards (4) -------------------------

func TestTimeOfDayCarriedVerbatimInBothModes(t *testing.T) {
	rules := []string{
		"FREQ=DAILY;INTERVAL=1", "FREQ=WEEKLY;INTERVAL=1;BYDAY=WE",
		"FREQ=MONTHLY;INTERVAL=1;BYMONTHDAY=15", "FREQ=MONTHLY;INTERVAL=1;BYDAY=2TU",
		"FREQ=YEARLY;INTERVAL=1;BYMONTH=6;BYMONTHDAY=15",
		"AFTER=5;UNIT=DAY", "AFTER=2;UNIT=WEEK", "AFTER=1;UNIT=MONTH",
	}
	todays := []string{"2026-03-09", "2026-06-15", "2020-01-01"} // on time / late / early
	for _, rule := range rules {
		for _, tod := range []string{"07:15", "14:00", "23:59"} {
			from := "2026-03-09T" + tod
			for _, today := range todays {
				r := mustParseRule(t, rule)
				got, err := NextOccurrence(r, DateTime(from), Date(today))
				if err != nil {
					t.Fatalf("%s from %s today %s: unexpected error %v", rule, from, today, err)
				}
				if DateTime(got).TimeOfDay() != tod {
					t.Errorf("%s from %s today %s -> %s: time %q, want %q",
						rule, from, today, got, DateTime(got).TimeOfDay(), tod)
				}
			}
		}
	}
}

func TestNextOccurrenceIsPureGivenItsArguments(t *testing.T) {
	specs := []struct{ rule, from, today string }{
		{"FREQ=MONTHLY;INTERVAL=1;BYDAY=2TU", "2026-03-10T14:00", "2026-06-01"},
		{"AFTER=14;UNIT=DAY", "2026-03-09T08:00", "2026-03-11"},
	}
	zones := []string{"UTC", "America/Los_Angeles", "Asia/Kolkata", "Pacific/Kiritimati", "Etc/GMT-14"}
	for _, s := range specs {
		var first string
		for i := 0; i < 100; i++ {
			t.Setenv("TZ", zones[i%len(zones)])
			got := nextOcc(t, s.rule, s.from, s.today)
			if i == 0 {
				first = got
			} else if got != first {
				t.Fatalf("%q not pure: %q vs %q across TZ change", s.rule, first, got)
			}
		}
	}
}

// TestValidateItemDatesTableAfterEndTimes is the pre-M17 four-column
// accept/reject table (D5), extended with a fifth argument (occurrenceMinutes)
// held at nil throughout: every pre-existing row's verdict must stay
// byte-identical, because a nil fifth argument must change nothing.
func TestValidateItemDatesTableAfterEndTimes(t *testing.T) {
	sp := func(s string) *string { return &s }
	goodSeries := sp("0192f8a0-1111-7abc-8def-000000000001")
	goodOcc := sp("2026-03-09T00:00")

	cases := []struct {
		name                       string
		defer_, rrule, series, occ *string
		wantErr                    bool
	}{
		{"all nil", nil, nil, nil, nil, false},
		{"malformed defer_date", sp("2026-13-01"), nil, nil, nil, true},
		{"bare-date occurrence_date", nil, nil, nil, sp("2026-03-09"), true},
		{"rrule with nil series_id", nil, sp("FREQ=DAILY;INTERVAL=1"), nil, goodOcc, true},
		{"rrule with nil occurrence_date", nil, sp("FREQ=DAILY;INTERVAL=1"), goodSeries, nil, true},
		{"malformed calendar rrule", nil, sp("FREQ=DAILY"), goodSeries, goodOcc, true},
		{"malformed completion rrule", nil, sp("AFTER=0;UNIT=DAY"), goodSeries, goodOcc, true},
		{"mixed grammar rrule", nil, sp("FREQ=DAILY;INTERVAL=1;UNIT=DAY"), goodSeries, goodOcc, true},
		{"non-UUID series_id", nil, nil, sp("not-a-uuid"), nil, true},
		{"valid recurring row", nil, sp("AFTER=14;UNIT=DAY"), goodSeries, goodOcc, false},
	}
	for _, c := range cases {
		err := ValidateItemDates(c.defer_, c.rrule, c.series, c.occ, nil)
		if c.wantErr && !errors.Is(err, ErrValidation) {
			t.Errorf("%s: err = %v, want ErrValidation", c.name, err)
		}
		if !c.wantErr && err != nil {
			t.Errorf("%s: err = %v, want nil", c.name, err)
		}
	}
}

// TestValidateItemDatesAcceptsAnOccurrenceWithNoRule pins the one-off case as
// a named, deliberate acceptance rather than an incidental consequence of the
// one-directional rule below.
func TestValidateItemDatesAcceptsAnOccurrenceWithNoRule(t *testing.T) {
	sp := func(s string) *string { return &s }
	if err := ValidateItemDates(nil, nil, nil, sp("2026-03-09T14:00"), nil); err != nil {
		t.Fatalf("err = %v, want nil (a one-off occurrence with no rule is legal)", err)
	}
}

// TestValidateItemDatesStillRequiresAnAnchorForARule pins that the
// rule -> anchor implication survived the due_date removal unchanged (D4).
func TestValidateItemDatesStillRequiresAnAnchorForARule(t *testing.T) {
	sp := func(s string) *string { return &s }
	rule := sp("FREQ=WEEKLY;INTERVAL=1;BYDAY=MO")
	if err := ValidateItemDates(nil, rule, nil, nil, nil); !errors.Is(err, ErrValidation) {
		t.Fatalf("no series_id, no occurrence_date: err = %v, want ErrValidation", err)
	}
	if err := ValidateItemDates(nil, rule, sp("0192f8a0-1111-7abc-8def-000000000001"), nil, nil); !errors.Is(err, ErrValidation) {
		t.Fatalf("series_id but no occurrence_date: err = %v, want ErrValidation", err)
	}
}

// TestValidateItemDatesRejectsABareDateOccurrence pins that a one-off still
// stores T00:00, never a bare date — one canonical form.
func TestValidateItemDatesRejectsABareDateOccurrence(t *testing.T) {
	sp := func(s string) *string { return &s }
	if err := ValidateItemDates(nil, nil, nil, sp("2026-03-09"), nil); !errors.Is(err, ErrValidation) {
		t.Fatalf("err = %v, want ErrValidation", err)
	}
}

// TestValidateItemDatesBoundsOccurrenceMinutes drives occurrenceMinutesFixture
// through ValidateItemDates with a valid occurrence held constant (D2): every
// accept row is nil, every reject row wraps ErrValidation and names
// occurrence_minutes.
func TestValidateItemDatesBoundsOccurrenceMinutes(t *testing.T) {
	sp := func(s string) *string { return &s }
	occ := sp("2026-03-09T14:00")
	for _, c := range occurrenceMinutesFixture {
		n := c.minutes
		err := ValidateItemDates(nil, nil, nil, occ, &n)
		if c.accept {
			if err != nil {
				t.Errorf("minutes=%d: err = %v, want nil", n, err)
			}
			continue
		}
		if !errors.Is(err, ErrValidation) {
			t.Errorf("minutes=%d: err = %v, want ErrValidation", n, err)
			continue
		}
		if !strings.Contains(err.Error(), "occurrence_minutes") {
			t.Errorf("minutes=%d: err = %v, want it to name occurrence_minutes", n, err)
		}
	}
}

// TestValidateItemDatesAcceptsMinutesWithNoOccurrence pins U8: a length with
// no anchor is inert, not invalid — this is the case whose rejection would
// make the row undeletable (D3).
func TestValidateItemDatesAcceptsMinutesWithNoOccurrence(t *testing.T) {
	n := 60
	if err := ValidateItemDates(nil, nil, nil, nil, &n); err != nil {
		t.Fatalf("err = %v, want nil (an orphan occurrence_minutes is legal)", err)
	}
}

func TestActionOrderAndTransitionsUnchanged(t *testing.T) {
	sp := func(s string) *string { return &s }
	// Same rows, different M5 fields per row; the leader is still the lowest key.
	items := []Item{
		{Id: "b", Status: StatusNextAction, SortKey: 2, CreatedAt: "0002", OccurrenceDate: sp("2026-01-01T00:00")},
		{Id: "a", Status: StatusNextAction, SortKey: 1, CreatedAt: "0001", DeferDate: sp("2999-01-01"),
			Rrule: sp("AFTER=14;UNIT=DAY"), SeriesID: sp("s"), OccurrenceDate: sp("2026-03-09T09:00")},
		{Id: "c", Status: StatusNextAction, SortKey: 3, CreatedAt: "0003"},
	}
	if got := LeadingNextAction(items); got != "a" {
		t.Fatalf("leader = %q, want a (a deferred lowest-key row still leads)", got)
	}
	if IsStalled(Project{Status: ProjectActive}, items) {
		t.Fatal("project with a deferred leader must not be stalled")
	}
	// The transition matrix is date-blind and unchanged.
	if !StatusNextAction.CanTransitionTo(StatusDone) || StatusDone.CanTransitionTo(StatusInbox) {
		t.Fatal("transition matrix changed")
	}
}
