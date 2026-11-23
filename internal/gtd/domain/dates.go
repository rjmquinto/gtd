package domain

import (
	"fmt"
	"strconv"
)

// Date is a local calendar day, YYYY-MM-DD. No time, no timezone, no offset.
// Arithmetic is hand-rolled over (y, m, d) integers so web/src/domain/dates.ts
// can be a byte-identical port; time.Time is deliberately NOT used here.
type Date string

// DateTime is a local WALL-CLOCK date and time, YYYY-MM-DDTHH:MM. No zone
// offset, no seconds. Fixed width, so byte order == chronological order.
type DateTime string

// Weekday is 0 = Monday … 6 = Sunday, matching BYDAY listing order.
type Weekday int

const (
	Mon Weekday = iota
	Tue
	Wed
	Thu
	Fri
	Sat
	Sun
)

// --- civil-day arithmetic (Hinnant's algorithms, no time.Time) --------------

// daysFromCivil returns the number of days since 1970-01-01 for the proleptic
// Gregorian date (y, m, d). m is 1..12, d is 1..31.
func daysFromCivil(y, m, d int) int {
	yy := y
	if m <= 2 {
		yy--
	}
	era := yy
	if yy < 0 {
		era = yy - 399
	}
	era /= 400
	yoe := yy - era*400
	mp := m + 9
	if m > 2 {
		mp = m - 3
	}
	doy := (153*mp+2)/5 + d - 1
	doe := yoe*365 + yoe/4 - yoe/100 + doy
	return era*146097 + doe - 719468
}

// civilFromDays is the inverse of daysFromCivil.
func civilFromDays(z int) (y, m, d int) {
	z += 719468
	era := z
	if z < 0 {
		era = z - 146096
	}
	era /= 146097
	doe := z - era*146097
	yoe := (doe - doe/1460 + doe/36524 - doe/146096) / 365
	y = yoe + era*400
	doy := doe - (365*yoe + yoe/4 - yoe/100)
	mp := (5*doy + 2) / 153
	d = doy - (153*mp+2)/5 + 1
	m = mp + 3
	if mp >= 10 {
		m = mp - 9
	}
	if m <= 2 {
		y++
	}
	return y, m, d
}

// DaysInMonth returns the number of days in month m of year y (leap-year aware,
// full Gregorian rule: 2000 is a leap year, 1900 is not).
func DaysInMonth(y, m int) int {
	switch m {
	case 1, 3, 5, 7, 8, 10, 12:
		return 31
	case 4, 6, 9, 11:
		return 30
	case 2:
		if y%4 == 0 && (y%100 != 0 || y%400 == 0) {
			return 29
		}
		return 28
	}
	return 0
}

// MakeDate builds a Date from calendar components. It does not validate: callers
// that need validation use ParseDate.
func MakeDate(y, m, d int) Date {
	return Date(fmt.Sprintf("%04d-%02d-%02d", y, m, d))
}

// MakeDateTime joins a Date and an "HH:MM" wall time into a DateTime.
func MakeDateTime(d Date, hhmm string) DateTime {
	return DateTime(string(d) + "T" + hhmm)
}

func isDigits(s string) bool {
	if s == "" {
		return false
	}
	for i := 0; i < len(s); i++ {
		if s[i] < '0' || s[i] > '9' {
			return false
		}
	}
	return true
}

// ParseDate accepts ONLY the canonical form: exactly ten bytes, dddd-dd-dd, a
// month in 1..12 and a day in 1..DaysInMonth. Every failure wraps ErrValidation.
func ParseDate(s string) (Date, error) {
	if len(s) != 10 || s[4] != '-' || s[7] != '-' {
		return "", fmt.Errorf("%w: date must be YYYY-MM-DD, got %q", ErrValidation, s)
	}
	ys, ms, ds := s[0:4], s[5:7], s[8:10]
	if !isDigits(ys) || !isDigits(ms) || !isDigits(ds) {
		return "", fmt.Errorf("%w: date must be YYYY-MM-DD, got %q", ErrValidation, s)
	}
	y, _ := strconv.Atoi(ys)
	m, _ := strconv.Atoi(ms)
	d, _ := strconv.Atoi(ds)
	if m < 1 || m > 12 || d < 1 || d > DaysInMonth(y, m) {
		return "", fmt.Errorf("%w: not a real calendar date: %q", ErrValidation, s)
	}
	return Date(s), nil
}

// String returns the date as a plain string.
func (d Date) String() string { return string(d) }

// Valid reports whether d is in canonical, real-date form.
func (d Date) Valid() bool {
	_, err := ParseDate(string(d))
	return err == nil
}

// YMD splits the date into calendar components. It assumes d is canonical.
func (d Date) YMD() (y, m, day int) {
	y, _ = strconv.Atoi(string(d[0:4]))
	m, _ = strconv.Atoi(string(d[5:7]))
	day, _ = strconv.Atoi(string(d[8:10]))
	return y, m, day
}

// AddDays returns the date n days after d (n may be negative).
func (d Date) AddDays(n int) Date {
	y, m, day := d.YMD()
	ny, nm, nd := civilFromDays(daysFromCivil(y, m, day) + n)
	return MakeDate(ny, nm, nd)
}

// AddMonths returns the date n months after d (n may be negative), CLAMPING the
// day of month: 31 Jan + 1 month -> 28 Feb. The stored value is never used as a
// running anchor — callers that need the original day keep it themselves.
func (d Date) AddMonths(n int) Date {
	y, m, day := d.YMD()
	total := y*12 + (m - 1) + n
	ny := total / 12
	nm := total % 12
	if nm < 0 {
		nm += 12
		ny--
	}
	nm++ // back to 1-based
	if max := DaysInMonth(ny, nm); day > max {
		day = max
	}
	return MakeDate(ny, nm, day)
}

// Weekday returns d's weekday, Monday-first (0 = Monday).
func (d Date) Weekday() Weekday {
	y, m, day := d.YMD()
	z := daysFromCivil(y, m, day)
	// 1970-01-01 was a Thursday -> index 3 in a Monday-first week.
	return Weekday(((z+3)%7 + 7) % 7)
}

// DiffDays returns d - o in whole days.
func (d Date) DiffDays(o Date) int {
	y1, m1, d1 := d.YMD()
	y2, m2, d2 := o.YMD()
	return daysFromCivil(y1, m1, d1) - daysFromCivil(y2, m2, d2)
}

// DayOfMonth resolves a day-of-month spec within one month. day is 1..31 or -1
// (last day). A day past the month's end CLAMPS to the last day; the caller's
// stored anchor is never rewritten.
func DayOfMonth(y, m, day int) Date {
	last := DaysInMonth(y, m)
	if day == -1 || day > last {
		day = last
	}
	return MakeDate(y, m, day)
}

// NthWeekdayOfMonth resolves an ordinal weekday within one month. ordinal is
// 1..4 or -1 (last). ok is false only when the month has no such occurrence
// (reachable only for a 5th, which the grammar forbids).
func NthWeekdayOfMonth(y, m int, w Weekday, ordinal int) (Date, bool) {
	if ordinal == -1 {
		last := MakeDate(y, m, DaysInMonth(y, m))
		back := (int(last.Weekday()) - int(w) + 7) % 7
		return last.AddDays(-back), true
	}
	first := MakeDate(y, m, 1)
	fwd := (int(w) - int(first.Weekday()) + 7) % 7
	day := 1 + fwd + (ordinal-1)*7
	if day > DaysInMonth(y, m) {
		return "", false
	}
	return MakeDate(y, m, day), true
}

// --- civil datetime --------------------------------------------------------

// ParseDateTime accepts ONLY the canonical form: exactly sixteen bytes, a valid
// Date, then 'T', then HH:MM with hours 00..23 and minutes 00..59. A bare
// YYYY-MM-DD is REJECTED — a date-only value stores T00:00. Every failure wraps
// ErrValidation.
func ParseDateTime(s string) (DateTime, error) {
	if len(s) != 16 || s[10] != 'T' || s[13] != ':' {
		return "", fmt.Errorf("%w: datetime must be YYYY-MM-DDTHH:MM, got %q", ErrValidation, s)
	}
	if _, err := ParseDate(s[0:10]); err != nil {
		return "", fmt.Errorf("%w: datetime has a bad date part: %q", ErrValidation, s)
	}
	hs, ms := s[11:13], s[14:16]
	if !isDigits(hs) || !isDigits(ms) {
		return "", fmt.Errorf("%w: datetime must be YYYY-MM-DDTHH:MM, got %q", ErrValidation, s)
	}
	h, _ := strconv.Atoi(hs)
	mi, _ := strconv.Atoi(ms)
	if h > 23 || mi > 59 {
		return "", fmt.Errorf("%w: datetime has a bad time part: %q", ErrValidation, s)
	}
	return DateTime(s), nil
}

// String returns the datetime as a plain string.
func (t DateTime) String() string { return string(t) }

// Valid reports whether t is in canonical form.
func (t DateTime) Valid() bool {
	_, err := ParseDateTime(string(t))
	return err == nil
}

// Date returns the date half. It assumes t is canonical.
func (t DateTime) Date() Date { return Date(t[0:10]) }

// TimeOfDay returns the "HH:MM" half. It assumes t is canonical.
func (t DateTime) TimeOfDay() string { return string(t[11:16]) }

// WithDate returns the same wall time on a different day.
func (t DateTime) WithDate(d Date) DateTime {
	return DateTime(string(d) + string(t[10:]))
}

// --- occurrence length (M17) -------------------------------------------------

// MaxOccurrenceMinutes is the largest legal occurrence length: 1439 minutes,
// i.e. strictly less than 24 hours. Multi-day spans are out of the model.
const MaxOccurrenceMinutes = 1439

// ValidOccurrenceMinutes reports whether n is a legal occurrence length:
// 0 < n < 1440. NULL/absent is handled by the caller.
func ValidOccurrenceMinutes(n int) bool {
	return n > 0 && n <= MaxOccurrenceMinutes
}
