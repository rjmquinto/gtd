package importsb

import "strings"

// keyDigits are web/strata/src/domain/sortKey.ts DIGITS without "0": the
// client's keys never end in "0" (so there is always room below one), and
// these never contain it at all.
const keyDigits = "123456789ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz"

// SortKeys returns n base-62 sort keys in strictly increasing order, all of
// one width (the fewest digits that hold n), spread evenly over that width.
// When n is close to what the width holds, neighbours can be adjacent
// values, and an insert between them (the client's between) adds a digit;
// otherwise it fits without growing them. ASCII
// order is their order, so the client's compareKeys (a string compare) and
// Go agree; testdata/sortkeys_fixture.json is asserted by both.
func SortKeys(n int) []string {
	if n <= 0 {
		return nil
	}
	base := uint64(len(keyDigits))
	width, span := 1, base
	for span <= uint64(n) {
		width++
		span *= base
	}
	out := make([]string, n)
	buf := make([]byte, width)
	for i := range out {
		v := (uint64(i) + 1) * span / (uint64(n) + 1)
		for d := width - 1; d >= 0; d-- {
			buf[d] = keyDigits[v%base]
			v /= base
		}
		out[i] = string(buf)
	}
	return out
}

// allDigits is web/strata/src/domain/sortKey.ts DIGITS, "0" included: the
// alphabet of every stored key (store.ValidateBlock allows 0-9A-Za-z).
const allDigits = "0" + keyDigits

// KeyAfter is the client's between(a, null), its append branch: a key
// strictly greater than a, made by stepping up the first digit that can go
// up by one (a missing digit counts as "0"), keeping each "z" before it. a
// must be base-62 (every stored key is). testdata/keyafter_fixture.json,
// produced by the client's between, is asserted by Go and domain.test.ts.
// The M40 hand-off uses it to append a block after a day's last one.
func KeyAfter(a string) string {
	out := make([]byte, 0, len(a)+1)
	for i := 0; ; i++ {
		d := 0
		if i < len(a) {
			d = strings.IndexByte(allDigits, a[i])
		}
		if d+1 < len(allDigits) {
			return string(append(out, allDigits[d+1]))
		}
		out = append(out, allDigits[d])
	}
}
