package domain

import (
	"fmt"
	"strconv"
	"strings"
)

// Mode names the two genuinely different recurrence behaviours. The mode is a
// property of the rule string's first token, never a stored column.
type Mode string

const (
	ModeCalendar   Mode = "calendar"   // FREQ=…  — a lattice you land on
	ModeCompletion Mode = "completion" // AFTER=… — a stopwatch you restart
)

// Freq is a mode-1 frequency.
type Freq string

const (
	FreqDaily   Freq = "DAILY"
	FreqWeekly  Freq = "WEEKLY"
	FreqMonthly Freq = "MONTHLY"
	FreqYearly  Freq = "YEARLY"
)

// Unit is a mode-2 interval unit.
type Unit string

const (
	UnitDay   Unit = "DAY"
	UnitWeek  Unit = "WEEK"
	UnitMonth Unit = "MONTH"
)

// Rule is a parsed recurrence rule of either grammar.
type Rule struct {
	Mode Mode

	// --- ModeCalendar only ---
	Freq       Freq
	Interval   int       // 1..366
	ByMonth    int       // YEARLY only: 1..12
	ByDay      []Weekday // WEEKLY only: 1..7 distinct, Monday-first order
	Ordinal    int       // MONTHLY ordinal-weekday only: 1..4 or -1
	OrdDay     Weekday   // MONTHLY ordinal-weekday only
	ByMonthDay int       // MONTHLY/YEARLY day-of-month: 1..31 or -1 (last day)

	// --- ModeCompletion only ---
	After int
	Unit  Unit
}

var weekdayCodes = []string{"MO", "TU", "WE", "TH", "FR", "SA", "SU"}

func weekdayFromCode(c string) (Weekday, bool) {
	for i, wc := range weekdayCodes {
		if wc == c {
			return Weekday(i), true
		}
	}
	return 0, false
}

func codeFromWeekday(w Weekday) string {
	if w < 0 || int(w) >= len(weekdayCodes) {
		return "??"
	}
	return weekdayCodes[w]
}

// canonInt reports whether raw is the canonical decimal form of some int in
// [lo, hi] (also permitting -1 when allowNegOne). "01", "+1", " 1" are rejected.
func canonInt(raw string, lo, hi int, allowNegOne bool) (int, bool) {
	n, err := strconv.Atoi(raw)
	if err != nil {
		return 0, false
	}
	if strconv.Itoa(n) != raw {
		return 0, false
	}
	if allowNegOne && n == -1 {
		return n, true
	}
	if n < lo || n > hi {
		return 0, false
	}
	return n, true
}

type kv struct{ k, v string }

func splitTokens(s string) ([]kv, bool) {
	parts := strings.Split(s, ";")
	out := make([]kv, 0, len(parts))
	for _, p := range parts {
		eq := strings.IndexByte(p, '=')
		if eq <= 0 || eq == len(p)-1 {
			return nil, false
		}
		if strings.IndexByte(p[eq+1:], '=') >= 0 {
			return nil, false
		}
		out = append(out, kv{p[:eq], p[eq+1:]})
	}
	return out, true
}

// ParseRule accepts ONLY the canonical form of EITHER grammar and dispatches on
// the first token: "FREQ=" -> ModeCalendar, "AFTER=" -> ModeCompletion. Every
// failure wraps ErrValidation. Mixing the grammars is rejected.
func ParseRule(s string) (Rule, error) {
	switch {
	case strings.HasPrefix(s, "FREQ="):
		return parseCalendarRule(s)
	case strings.HasPrefix(s, "AFTER="):
		return parseCompletionRule(s)
	default:
		return Rule{}, fmt.Errorf("%w: rrule must start with FREQ= or AFTER=, got %q", ErrValidation, s)
	}
}

func badRule(s string) (Rule, error) {
	return Rule{}, fmt.Errorf("%w: not a canonical rrule: %q", ErrValidation, s)
}

func parseCompletionRule(s string) (Rule, error) {
	toks, ok := splitTokens(s)
	if !ok || len(toks) != 2 {
		return badRule(s)
	}
	if toks[0].k != "AFTER" || toks[1].k != "UNIT" {
		return badRule(s)
	}
	n, ok := canonInt(toks[0].v, 1, 366, false)
	if !ok {
		return badRule(s)
	}
	u := Unit(toks[1].v)
	switch u {
	case UnitDay, UnitWeek, UnitMonth:
	default:
		return badRule(s)
	}
	return Rule{Mode: ModeCompletion, After: n, Unit: u}, nil
}

func parseCalendarRule(s string) (Rule, error) {
	toks, ok := splitTokens(s)
	if !ok || len(toks) < 2 {
		return badRule(s)
	}
	if toks[0].k != "FREQ" || toks[1].k != "INTERVAL" {
		return badRule(s)
	}
	r := Rule{Mode: ModeCalendar, Freq: Freq(toks[0].v)}
	switch r.Freq {
	case FreqDaily, FreqWeekly, FreqMonthly, FreqYearly:
	default:
		return badRule(s)
	}
	iv, ok := canonInt(toks[1].v, 1, 366, false)
	if !ok {
		return badRule(s)
	}
	r.Interval = iv

	rest := toks[2:]
	switch r.Freq {
	case FreqDaily:
		if len(rest) != 0 {
			return badRule(s)
		}
	case FreqWeekly:
		if len(rest) != 1 || rest[0].k != "BYDAY" {
			return badRule(s)
		}
		days, ok := parseWeeklyByDay(rest[0].v)
		if !ok {
			return badRule(s)
		}
		r.ByDay = days
	case FreqMonthly:
		if len(rest) != 1 {
			return badRule(s)
		}
		switch rest[0].k {
		case "BYDAY":
			ord, w, ok := parseOrdinalByDay(rest[0].v)
			if !ok {
				return badRule(s)
			}
			r.Ordinal, r.OrdDay = ord, w
		case "BYMONTHDAY":
			n, ok := canonInt(rest[0].v, 1, 31, true)
			if !ok {
				return badRule(s)
			}
			r.ByMonthDay = n
		default:
			return badRule(s)
		}
	case FreqYearly:
		if len(rest) != 2 || rest[0].k != "BYMONTH" || rest[1].k != "BYMONTHDAY" {
			return badRule(s)
		}
		bm, ok := canonInt(rest[0].v, 1, 12, false)
		if !ok {
			return badRule(s)
		}
		bmd, ok := canonInt(rest[1].v, 1, 31, true)
		if !ok {
			return badRule(s)
		}
		r.ByMonth, r.ByMonthDay = bm, bmd
	}
	return r, nil
}

// parseWeeklyByDay accepts 1..7 distinct plain weekday codes in Monday-first
// order; no ordinal prefix is permitted.
func parseWeeklyByDay(v string) ([]Weekday, bool) {
	fields := strings.Split(v, ",")
	if len(fields) < 1 || len(fields) > 7 {
		return nil, false
	}
	var out []Weekday
	last := -1
	for _, f := range fields {
		w, ok := weekdayFromCode(f)
		if !ok {
			return nil, false
		}
		if int(w) <= last { // distinct AND ascending Monday-first
			return nil, false
		}
		last = int(w)
		out = append(out, w)
	}
	return out, true
}

// parseOrdinalByDay accepts exactly one entry with exactly one ordinal prefix:
// 1, 2, 3, 4 or -1, then a plain weekday code.
func parseOrdinalByDay(v string) (int, Weekday, bool) {
	if strings.IndexByte(v, ',') >= 0 || len(v) < 3 {
		return 0, 0, false
	}
	code := v[len(v)-2:]
	w, ok := weekdayFromCode(code)
	if !ok {
		return 0, 0, false
	}
	ord, ok := canonInt(v[:len(v)-2], 1, 4, true)
	if !ok {
		return 0, 0, false
	}
	return ord, w, true
}

// String is the canonical serialization. ParseRule(r.String()) == r, always.
func (r Rule) String() string {
	if r.Mode == ModeCompletion {
		return fmt.Sprintf("AFTER=%d;UNIT=%s", r.After, r.Unit)
	}
	base := fmt.Sprintf("FREQ=%s;INTERVAL=%d", r.Freq, r.Interval)
	switch r.Freq {
	case FreqWeekly:
		codes := make([]string, len(r.ByDay))
		for i, w := range r.ByDay {
			codes[i] = codeFromWeekday(w)
		}
		return base + ";BYDAY=" + strings.Join(codes, ",")
	case FreqMonthly:
		if r.Ordinal != 0 {
			return base + ";BYDAY=" + strconv.Itoa(r.Ordinal) + codeFromWeekday(r.OrdDay)
		}
		return base + ";BYMONTHDAY=" + strconv.Itoa(r.ByMonthDay)
	case FreqYearly:
		return base + fmt.Sprintf(";BYMONTH=%d;BYMONTHDAY=%d", r.ByMonth, r.ByMonthDay)
	default: // FreqDaily
		return base
	}
}

// maxOccurrenceSteps bounds every forward search — a rule whose lattice never
// reaches `today` within this many steps is a caller bug, not an infinite loop.
const maxOccurrenceSteps = 100000

// NextOccurrence returns the series' next occurrence. It BRANCHES ON r.Mode, and
// the two parameters mean different things in each branch:
//
//	ModeCalendar   — `from` is the completed instance's lattice point and
//	                 `today` is a FLOOR. Result: the earliest lattice point
//	                 strictly after `from` whose DATE is on or after `today`.
//	                 Missed occurrences are skipped. Invariant: next > from.
//
//	ModeCompletion — `today` IS the completion date and is the sole date input;
//	                 `from`'s DATE IS IGNORED. Result: today + interval. There is
//	                 no floor and no lattice. Invariant: next.Date() > today.
//	                 `next` MAY be earlier than `from` — that is correct.
//
// In BOTH modes the time of day is carried verbatim from `from`. It is never
// sampled from the wall clock and never derived from the rule.
func NextOccurrence(r Rule, from DateTime, today Date) (DateTime, error) {
	if !from.Valid() {
		return "", fmt.Errorf("%w: NextOccurrence: bad from %q", ErrValidation, from)
	}
	if !today.Valid() {
		return "", fmt.Errorf("%w: NextOccurrence: bad today %q", ErrValidation, today)
	}
	tod := from.TimeOfDay()

	if r.Mode == ModeCompletion {
		var nd Date
		switch r.Unit {
		case UnitDay:
			nd = today.AddDays(r.After)
		case UnitWeek:
			nd = today.AddDays(r.After * 7)
		case UnitMonth:
			nd = today.AddMonths(r.After)
		default:
			return "", fmt.Errorf("%w: NextOccurrence: bad unit %q", ErrValidation, r.Unit)
		}
		return MakeDateTime(nd, tod), nil
	}

	f := from.Date()
	take := func(cand Date) (DateTime, bool) {
		if cand > f && cand >= today {
			return MakeDateTime(cand, tod), true
		}
		return "", false
	}

	switch r.Freq {
	case FreqDaily:
		for k := 1; k <= maxOccurrenceSteps; k++ {
			if got, ok := take(f.AddDays(k * r.Interval)); ok {
				return got, nil
			}
		}
	case FreqWeekly:
		w0 := f.AddDays(-int(f.Weekday())) // Monday of f's week
		for j := 0; j <= maxOccurrenceSteps; j++ {
			block := w0.AddDays(j * r.Interval * 7)
			for _, wd := range r.ByDay {
				if got, ok := take(block.AddDays(int(wd))); ok {
					return got, nil
				}
			}
		}
	case FreqMonthly:
		y, m, _ := f.YMD()
		base := y*12 + (m - 1)
		for k := 0; k <= maxOccurrenceSteps; k++ {
			idx := base + k*r.Interval
			ny, nm := idx/12, idx%12+1
			var cand Date
			if r.Ordinal != 0 {
				cand, _ = NthWeekdayOfMonth(ny, nm, r.OrdDay, r.Ordinal)
			} else {
				cand = DayOfMonth(ny, nm, r.ByMonthDay) // clamp the OUTPUT, never the anchor
			}
			if got, ok := take(cand); ok {
				return got, nil
			}
		}
	case FreqYearly:
		y, _, _ := f.YMD()
		for k := 0; k <= maxOccurrenceSteps; k++ {
			cand := DayOfMonth(y+k*r.Interval, r.ByMonth, r.ByMonthDay)
			if got, ok := take(cand); ok {
				return got, nil
			}
		}
	}
	return "", fmt.Errorf("%w: NextOccurrence: no lattice point found for %q", ErrValidation, r.String())
}
