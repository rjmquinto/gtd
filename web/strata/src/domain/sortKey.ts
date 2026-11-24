// A fractional index over base 62: sibling blocks are ordered by
// (sort_key, id), and a block is inserted between two others by minting a key
// strictly between theirs — no renumbering, so an insert is one row write.
//
// A key is a fraction 0.d1d2d3… in base 62 with the digits below, whose ASCII
// order IS their numeric order (so a plain string compare, in Go or JS, orders
// keys). No key ends in '0', so there is always room below any key.

export const DIGITS = '0123456789ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz'
const BASE = DIGITS.length // 62
export const MAX_SORT_KEY_LEN = 64

function val(c: string): number {
  const i = DIGITS.indexOf(c)
  if (i < 0) throw new Error(`sortKey: invalid digit ${JSON.stringify(c)}`)
  return i
}

// between returns a key strictly greater than `a` and strictly less than `b`.
// null means "no bound" on that side. a must be < b when both are given.
export function between(a: string | null, b: string | null): string {
  if (a === null && b === null) return 'V' // the middle: room on both sides
  const lo = a ?? ''
  if (b !== null && !(lo < b)) throw new Error(`sortKey: ${JSON.stringify(a)} is not below ${JSON.stringify(b)}`)
  // append: no upper bound was given at all (Enter on the last block).
  const append = b === null
  let hi: string | null = b
  let out = ''
  for (let i = 0; ; i++) {
    const da = i < lo.length ? val(lo[i]) : 0
    if (append) {
      // No upper bound (appending after the last block, the common case):
      // step this digit up by one instead of halving the gap, so the key grows
      // one character per ~61 appends rather than per ~6.
      if (da + 1 < BASE) return out + DIGITS[da + 1]
      out += DIGITS[da]
      continue
    }
    const db = hi !== null && i < hi.length ? val(hi[i]) : BASE
    if (da === db) {
      out += DIGITS[da]
      continue
    }
    const mid = Math.floor((da + db) / 2)
    if (mid > da) return out + DIGITS[mid]
    // db === da + 1: keep a's digit and continue below an open upper bound.
    out += DIGITS[da]
    hi = null
  }
}

// compareKeys orders siblings: by sort_key, then by id, so two devices that
// minted the same key offline still agree on one order.
export function compareKeys(a: { sort_key: string; id: string }, b: { sort_key: string; id: string }): number {
  if (a.sort_key !== b.sort_key) return a.sort_key < b.sort_key ? -1 : 1
  return a.id < b.id ? -1 : a.id > b.id ? 1 : 0
}
