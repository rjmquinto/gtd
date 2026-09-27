package domain

import (
	"errors"
	"sort"
	"testing"
)

func TestParseDateAcceptsValidDates(t *testing.T) {
	for _, s := range []string{
		"2026-01-01", "2026-12-31", "2024-02-29", "2000-02-29",
		"0001-01-01", "9999-12-31",
	} {
		d, err := ParseDate(s)
		if err != nil {
			t.Errorf("ParseDate(%q) = %v, want ok", s, err)
			continue
		}
		if string(d) != s {
			t.Errorf("ParseDate(%q) round-trips to %q", s, d)
		}
		if !d.Valid() {
			t.Errorf("%q parsed but Valid() is false", s)
		}
	}
}

func TestParseDateRejectsMalformed(t *testing.T) {
	for _, s := range []string{
		"2026-1-1", "20260101", "2026-13-01", "2026-00-05", "2026-02-30",
		"2027-02-29", "1900-02-29", "2026-01-32", "", " 2026-01-01",
		"2026-01-01T00:00:00Z", "abcd-ef-gh",
	} {
		func() {
			defer func() {
				if r := recover(); r != nil {
					t.Errorf("ParseDate(%q) panicked: %v", s, r)
				}
			}()
			if _, err := ParseDate(s); !errors.Is(err, ErrValidation) {
				t.Errorf("ParseDate(%q) = %v, want ErrValidation", s, err)
			}
		}()
	}
}

func TestDateAddDaysCrossesMonth(t *testing.T) {
	cases := []struct {
		in   Date
		n    int
		want Date
	}{
		{"2026-01-31", 1, "2026-02-01"},
		{"2026-03-01", -1, "2026-02-28"},
		{"2026-12-31", 1, "2027-01-01"},
		{"2026-01-01", -1, "2025-12-31"},
	}
	for _, c := range cases {
		if got := c.in.AddDays(c.n); got != c.want {
			t.Errorf("%s.AddDays(%d) = %s, want %s", c.in, c.n, got, c.want)
		}
	}
}

func TestDateAddDaysCrossesLeapDay(t *testing.T) {
	cases := []struct {
		in   Date
		n    int
		want Date
	}{
		{"2024-02-28", 1, "2024-02-29"},
		{"2024-02-28", 2, "2024-03-01"},
		{"2025-02-28", 1, "2025-03-01"},
		{"2024-02-28", 0, "2024-02-28"},
	}
	for _, c := range cases {
		if got := c.in.AddDays(c.n); got != c.want {
			t.Errorf("%s.AddDays(%d) = %s, want %s", c.in, c.n, got, c.want)
		}
	}
}

func TestDateAddMonthsClampsTheDay(t *testing.T) {
	cases := []struct {
		in   Date
		n    int
		want Date
	}{
		{"2026-01-31", 1, "2026-02-28"},
		{"2024-01-31", 1, "2024-02-29"},
		{"2026-01-31", 3, "2026-04-30"},
		{"2026-11-30", 2, "2027-01-30"},
		{"2026-01-15", 12, "2027-01-15"},
	}
	for _, c := range cases {
		if got := c.in.AddMonths(c.n); got != c.want {
			t.Errorf("%s.AddMonths(%d) = %s, want %s", c.in, c.n, got, c.want)
		}
	}
}

func TestDateAddMonthsNegativeAndZero(t *testing.T) {
	cases := []struct {
		in   Date
		n    int
		want Date
	}{
		{"2026-03-31", -1, "2026-02-28"},
		{"2026-01-15", -1, "2025-12-15"},
		{"2026-06-10", 0, "2026-06-10"},
	}
	for _, c := range cases {
		if got := c.in.AddMonths(c.n); got != c.want {
			t.Errorf("%s.AddMonths(%d) = %s, want %s", c.in, c.n, got, c.want)
		}
	}
}

func TestDateWeekdayGoldenVectors(t *testing.T) {
	cases := []struct {
		d Date
		w Weekday
	}{
		{"2026-03-02", Mon},
		{"2026-03-03", Tue},
		{"2000-01-01", Sat},
		{"2024-02-29", Thu},
		{"1999-12-31", Fri},
		{"2026-01-01", Thu},
		{"2026-12-25", Fri},
		{"2027-02-28", Sun},
		{"1900-03-01", Thu},
		{"2100-01-01", Fri},
		{"2026-07-31", Fri},
		{"2026-06-26", Fri},
		{"2026-11-15", Sun},
		{"0001-01-01", Mon},
	}
	for _, c := range cases {
		if got := c.d.Weekday(); got != c.w {
			t.Errorf("%s.Weekday() = %d, want %d", c.d, got, c.w)
		}
	}
}

func TestDateDiffDays(t *testing.T) {
	if got := Date("2026-03-09").DiffDays("2026-03-06"); got != 3 {
		t.Errorf("diff = %d, want 3", got)
	}
	if got := Date("2026-03-01").DiffDays("2026-02-28"); got != 1 { // 2026 is a common year
		t.Errorf("common-year diff = %d, want 1", got)
	}
	if got := Date("2024-03-01").DiffDays("2024-02-28"); got != 2 { // 2024 is a leap year
		t.Errorf("leap-year diff = %d, want 2", got)
	}
	if got := Date("2026-03-09").DiffDays("2026-03-09"); got != 0 {
		t.Errorf("self diff = %d, want 0", got)
	}
	fixture := []Date{"2020-01-01", "2024-02-29", "2026-03-09", "2026-03-10", "2030-12-31"}
	for _, a := range fixture {
		for _, b := range fixture {
			if a.DiffDays(b) != -b.DiffDays(a) {
				t.Errorf("DiffDays not antisymmetric for %s,%s", a, b)
			}
		}
	}
}

func TestDaysInMonthLeapRule(t *testing.T) {
	feb := map[int]int{1900: 28, 2000: 29, 2024: 29, 2026: 28}
	lengths := []int{31, 0, 31, 30, 31, 30, 31, 31, 30, 31, 30, 31}
	for _, y := range []int{1900, 2000, 2024, 2026} {
		for m := 1; m <= 12; m++ {
			want := lengths[m-1]
			if m == 2 {
				want = feb[y]
			}
			if got := DaysInMonth(y, m); got != want {
				t.Errorf("DaysInMonth(%d,%d) = %d, want %d", y, m, got, want)
			}
		}
	}
}

func TestDayOfMonthResolvesPositiveAndClamps(t *testing.T) {
	cases := []struct {
		y, m, d int
		want    Date
	}{
		{2026, 2, 31, "2026-02-28"},
		{2024, 2, 31, "2024-02-29"},
		{2026, 4, 31, "2026-04-30"},
		{2026, 3, 31, "2026-03-31"},
		{2026, 3, 1, "2026-03-01"},
	}
	for _, c := range cases {
		if got := DayOfMonth(c.y, c.m, c.d); got != c.want {
			t.Errorf("DayOfMonth(%d,%d,%d) = %s, want %s", c.y, c.m, c.d, got, c.want)
		}
	}
}

func TestDayOfMonthResolvesLastDay(t *testing.T) {
	cases := []struct {
		y, m int
		want Date
	}{
		{2026, 2, "2026-02-28"},
		{2024, 2, "2024-02-29"},
		{2026, 4, "2026-04-30"},
		{2026, 12, "2026-12-31"},
	}
	for _, c := range cases {
		if got := DayOfMonth(c.y, c.m, -1); got != c.want {
			t.Errorf("DayOfMonth(%d,%d,-1) = %s, want %s", c.y, c.m, got, c.want)
		}
	}
}

func TestNthWeekdayOfMonth(t *testing.T) {
	cases := []struct {
		y, m int
		w    Weekday
		ord  int
		want Date
	}{
		{2026, 3, Tue, 2, "2026-03-10"},
		{2026, 4, Tue, 2, "2026-04-14"},
		{2026, 3, Fri, 1, "2026-03-06"},
		{2026, 6, Mon, 4, "2026-06-22"},
	}
	for _, c := range cases {
		got, ok := NthWeekdayOfMonth(c.y, c.m, c.w, c.ord)
		if !ok || got != c.want {
			t.Errorf("NthWeekdayOfMonth(%d,%d,%d,%d) = %s,%v want %s", c.y, c.m, c.w, c.ord, got, ok, c.want)
		}
	}
}

func TestNthWeekdayOfMonthLastOrdinal(t *testing.T) {
	cases := []struct {
		y, m int
		w    Weekday
		want Date
	}{
		{2026, 3, Fri, "2026-03-27"}, // a 4-Friday month
		{2026, 7, Fri, "2026-07-31"}, // a 5-Friday month
		{2024, 2, Sun, "2024-02-25"},
	}
	for _, c := range cases {
		got, ok := NthWeekdayOfMonth(c.y, c.m, c.w, -1)
		if !ok || got != c.want {
			t.Errorf("last %d of %d-%d = %s,%v want %s", c.w, c.y, c.m, got, ok, c.want)
		}
	}
}

func TestParseDateTimeAcceptsCanonical(t *testing.T) {
	for _, s := range []string{
		"2026-03-09T00:00", "2026-03-09T14:00", "2026-03-09T23:59", "2024-02-29T09:05",
	} {
		dt, err := ParseDateTime(s)
		if err != nil {
			t.Errorf("ParseDateTime(%q) = %v", s, err)
			continue
		}
		if string(dt) != s {
			t.Errorf("ParseDateTime(%q) round-trips to %q", s, dt)
		}
	}
}

func TestParseDateTimeRejectsNonCanonical(t *testing.T) {
	for _, s := range []string{
		"2026-03-09",             // the bare-date rejection pins the single-form decision
		"2026-03-09T14:00:00",    // seconds
		"2026-03-09T14:00Z",      // zone
		"2026-03-09T14:00+08:00", // offset
		"2026-03-09t14:00",       // lowercase t
		"2026-03-09 14:00",       // space separator
		"2026-03-09T24:00",       // hour out of range
		"2026-03-09T14:60",       // minute out of range
		"2026-03-09T4:00",        // unpadded hour
		"2026-02-30T00:00",       // bad date part
		"",
	} {
		if _, err := ParseDateTime(s); !errors.Is(err, ErrValidation) {
			t.Errorf("ParseDateTime(%q) = %v, want ErrValidation", s, err)
		}
	}
}

func TestDateTimeAccessorsAndOrder(t *testing.T) {
	dt := DateTime("2026-03-09T14:05")
	if dt.Date() != "2026-03-09" {
		t.Errorf("Date() = %s", dt.Date())
	}
	if dt.TimeOfDay() != "14:05" {
		t.Errorf("TimeOfDay() = %s", dt.TimeOfDay())
	}
	if got := dt.WithDate("2026-04-01"); got != "2026-04-01T14:05" {
		t.Errorf("WithDate() = %s", got)
	}
	if got := MakeDateTime("2026-04-01", "14:05"); got != "2026-04-01T14:05" {
		t.Errorf("MakeDateTime() = %s", got)
	}

	shuffled := []string{
		"2026-03-09T14:05", "2026-03-09T09:00", "2025-12-31T23:59",
		"2026-03-10T00:00", "2026-03-09T00:00", "2027-01-01T00:00",
		"2026-03-09T14:04", "2026-04-01T14:05",
	}
	sorted := append([]string(nil), shuffled...)
	sort.Strings(sorted)
	want := []string{
		"2025-12-31T23:59", "2026-03-09T00:00", "2026-03-09T09:00",
		"2026-03-09T14:04", "2026-03-09T14:05", "2026-03-10T00:00",
		"2026-04-01T14:05", "2027-01-01T00:00",
	}
	for i := range want {
		if sorted[i] != want[i] {
			t.Fatalf("byte sort is not chronological: %v", sorted)
		}
	}
}

// occurrenceMinutesFixture is the shared M17 port fixture (design §6.1). It
// must be mechanically identical to the one in
// web/src/domain/dates.test.ts — edited on both sides or on neither.
var occurrenceMinutesFixture = []struct {
	minutes int
	accept  bool
}{
	{-1440, false},
	{-1, false},
	{0, false}, // the lower edge
	{1, true},  // the lower edge
	{45, true},
	{60, true},
	{720, true},
	{1439, true},  // the upper edge
	{1440, false}, // the upper edge — exactly 24h
	{1441, false},
	{100000, false},
}

// TestOccurrenceMinutesFixtureServerAgrees is the byte-for-byte half of the
// occurrence-length port pair (D1).
func TestOccurrenceMinutesFixtureServerAgrees(t *testing.T) {
	for _, c := range occurrenceMinutesFixture {
		got := ValidOccurrenceMinutes(c.minutes)
		if got != c.accept {
			t.Errorf("ValidOccurrenceMinutes(%d) = %v, want %v", c.minutes, got, c.accept)
		}
	}
}
