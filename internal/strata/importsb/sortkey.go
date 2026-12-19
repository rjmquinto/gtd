package importsb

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
