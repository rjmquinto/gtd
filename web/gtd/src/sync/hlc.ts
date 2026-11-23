// TS port of internal/domain/hlc.go. The string encoding is byte-identical to
// the Go implementation:
//
//   <12 hex physical ms>-<4 hex logical>-<16 hex node id>   uppercase, 34 chars
//
// The fields are fixed-width and uppercase hex sorts correctly under plain
// byte comparison, so comparing two HLC strings byte-wise is exactly field-wise
// comparison of (physical, logical, node). LWW is one string comparison in Go,
// SQL and here.

export const HLC_LEN = 34

const MASK_48 = 0x1000000000000 // 2 ** 48
const MAX_LOGICAL = 0xffff

// MAX_DRIFT_MS is the one-sided remote-ahead tolerance, matching the Go clock's
// 10-minute guard. The sync loop reuses it to decide when a clock_blocked device
// may resume pushing.
export const MAX_DRIFT_MS = 10 * 60 * 1000

export class MalformedHLCError extends Error {
  constructor(detail: string) {
    super(`malformed HLC: ${detail}`)
    this.name = 'MalformedHLCError'
  }
}

export class ClockDriftError extends Error {
  constructor() {
    super('remote HLC is too far in the future')
    this.name = 'ClockDriftError'
  }
}

function pad(n: number, width: number): string {
  return n.toString(16).toUpperCase().padStart(width, '0')
}

function normalizeNode(node: string): string {
  const up = node.toUpperCase()
  if (up.length < 16) return '0'.repeat(16 - up.length) + up
  if (up.length > 16) return up.slice(up.length - 16)
  return up
}

const HEX12 = /^[0-9A-F]{12}$/
const HEX4 = /^[0-9A-F]{4}$/
const HEX16 = /^[0-9A-F]{16}$/

export class HLC {
  readonly physical: number
  readonly logical: number
  readonly node: string

  constructor(physical: number, logical: number, node: string) {
    this.physical = physical
    this.logical = logical
    this.node = normalizeNode(node)
  }

  toString(): string {
    const phys = ((this.physical % MASK_48) + MASK_48) % MASK_48
    return `${pad(phys, 12)}-${pad(this.logical & MAX_LOGICAL, 4)}-${normalizeNode(this.node)}`
  }

  time(): Date {
    return new Date(this.physical)
  }

  compare(o: HLC): number {
    return compareHLC(this.toString(), o.toString())
  }

  isZero(): boolean {
    return this.physical === 0 && this.logical === 0
  }

  static zero(node = '0'.repeat(16)): HLC {
    return new HLC(0, 0, node)
  }
}

export function parseHLC(s: string): HLC {
  if (s.length !== HLC_LEN) {
    throw new MalformedHLCError(`length ${s.length}, want ${HLC_LEN}`)
  }
  if (s[12] !== '-' || s[17] !== '-') {
    throw new MalformedHLCError('separators misplaced')
  }
  const phys = s.slice(0, 12)
  const logical = s.slice(13, 17)
  const node = s.slice(18, 34)
  if (!HEX12.test(phys) || !HEX4.test(logical) || !HEX16.test(node)) {
    throw new MalformedHLCError('field is not uppercase hex')
  }
  return new HLC(parseInt(phys, 16), parseInt(logical, 16), node)
}

// compareHLC byte-compares two HLC strings: -1, 0 or 1. Because the encoding is
// fixed-width uppercase hex, this is exactly field-wise (physical, logical,
// node) comparison.
export function compareHLC(a: string, b: string): number {
  if (a < b) return -1
  if (a > b) return 1
  return 0
}

// newNodeId returns 16 uppercase hex characters from crypto.getRandomValues,
// matching domain.NewNodeID.
export function newNodeId(): string {
  const b = new Uint8Array(8)
  crypto.getRandomValues(b)
  return Array.from(b, (x) => x.toString(16).toUpperCase().padStart(2, '0')).join('')
}

export interface ClockOptions {
  wall?: () => number // Unix milliseconds
  seed?: HLC
  maxDriftMs?: number
}

// Clock is a hybrid logical clock, a direct port of domain.Clock. Not safe for
// concurrent use across workers, but the client runs single-threaded.
export class Clock {
  private readonly node: string
  private readonly wall: () => number
  private readonly maxDriftMs: number
  private last: HLC

  constructor(node: string, opts: ClockOptions = {}) {
    this.node = normalizeNode(node)
    this.wall = opts.wall ?? (() => Date.now())
    this.maxDriftMs = opts.maxDriftMs ?? MAX_DRIFT_MS
    this.last = opts.seed
      ? new HLC(opts.seed.physical, opts.seed.logical, this.node)
      : new HLC(0, 0, this.node)
  }

  // now returns a fresh HLC for a local (send) event.
  now(): HLC {
    const pt = Math.floor(this.wall())
    let next: HLC
    if (pt > this.last.physical) {
      next = new HLC(pt, 0, this.node)
    } else {
      next = new HLC(this.last.physical, this.last.logical + 1, this.node)
    }
    if (this.last.logical === MAX_LOGICAL) {
      next = new HLC(this.last.physical + 1, 0, this.node)
    }
    this.last = next
    return next
  }

  // update folds a remote HLC into the clock for a receive event. A remote whose
  // physical component is more than maxDriftMs ahead of our wall clock is
  // rejected with ClockDriftError and `last` is left untouched.
  update(remote: HLC): HLC {
    const pt = Math.floor(this.wall())
    if (remote.physical - pt > this.maxDriftMs) {
      throw new ClockDriftError()
    }
    const m = Math.max(pt, this.last.physical, remote.physical)
    let lg: number
    if (m === this.last.physical && m === remote.physical) {
      lg = Math.max(this.last.logical, remote.logical) + 1
    } else if (m === this.last.physical) {
      lg = this.last.logical + 1
    } else if (m === remote.physical) {
      lg = remote.logical + 1
    } else {
      lg = 0
    }
    this.last = new HLC(m, lg, this.node)
    return this.last
  }

  // get returns the most recently issued HLC without advancing the clock.
  get(): HLC {
    return this.last
  }
}
