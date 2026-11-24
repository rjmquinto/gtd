// Behaviour-identical port of internal/strata/store/validate.go. Both sides
// assert the same table, internal/strata/store/testdata/validate_fixture.json.
// mutate.ts validates every row it is about to write, so the client can never
// queue a row the server will reject as invalid.

import { parseHLC } from '../sync/hlc'
import type { WireBlock, WirePage } from '../sync/types'

export const MAX_ID_LEN = 64
export const MAX_TITLE_RUNES = 500
export const MAX_TEXT_RUNES = 20000
export const MAX_SORT_KEY_LEN = 64
export const DAILY_PREFIX = 'daily-'

const runes = (s: string): number => {
  let n = 0
  for (const ch of s) {
    void ch
    n++
  }
  return n
}

// A lone surrogate cannot be encoded as UTF-8; Go would see invalid text.
const LONE_SURROGATE = /[\uD800-\uDBFF](?![\uDC00-\uDFFF])|(?<![\uD800-\uDBFF])[\uDC00-\uDFFF]/
const validText = (s: string): boolean => !s.includes('\u0000') && !LONE_SURROGATE.test(s)

const validID = (id: string): boolean =>
  id.length > 0 && new TextEncoder().encode(id).length <= MAX_ID_LEN && !id.includes('\u0000')

const validHLC = (s: string | null | undefined): boolean => {
  if (typeof s !== 'string') return false
  try {
    parseHLC(s)
    return true
  } catch {
    return false
  }
}

export function isISODate(s: string): boolean {
  const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(s)
  if (!m) return false
  const [y, mo, d] = [Number(m[1]), Number(m[2]), Number(m[3])]
  const dt = new Date(Date.UTC(y, mo - 1, d))
  return dt.getUTCFullYear() === y && dt.getUTCMonth() === mo - 1 && dt.getUTCDate() === d
}

export function validatePage(p: WirePage): string {
  const n = runes(p.title)
  if (!validID(p.id)) return 'id: 1-64 bytes, no NUL'
  if (n < 1 || n > MAX_TITLE_RUNES) return 'title: 1-500 characters'
  if (!validText(p.title)) return 'title: invalid text'
  if (!validHLC(p.created_at) || !validHLC(p.updated_at) || (p.deleted_at !== null && !validHLC(p.deleted_at)))
    return 'created_at/updated_at/deleted_at: not an HLC'
  if (p.id.startsWith(DAILY_PREFIX)) {
    const day = p.id.slice(DAILY_PREFIX.length)
    if (!isISODate(day)) return 'daily page: id must be daily-YYYY-MM-DD'
    if (p.title !== day) return 'daily page: title must equal its date'
  }
  return ''
}

export function validateBlock(b: WireBlock): string {
  if (!validID(b.id)) return 'id: 1-64 bytes, no NUL'
  if (!validID(b.page_id)) return 'page_id: 1-64 bytes, no NUL'
  if (b.parent_id !== null && !validID(b.parent_id)) return 'parent_id: 1-64 bytes, no NUL'
  if (b.parent_id !== null && b.parent_id === b.id) return 'parent_id: a block cannot be its own parent'
  if (b.sort_key.length < 1 || b.sort_key.length > MAX_SORT_KEY_LEN || !/^[0-9A-Za-z]+$/.test(b.sort_key))
    return 'sort_key: 1-64 base-62 characters'
  if (runes(b.text) > MAX_TEXT_RUNES) return 'text: at most 20000 characters'
  if (!validText(b.text)) return 'text: invalid text'
  if (b.collapsed !== 0 && b.collapsed !== 1) return 'collapsed: 0 or 1'
  if (!validHLC(b.created_at) || !validHLC(b.updated_at) || (b.deleted_at !== null && !validHLC(b.deleted_at)))
    return 'created_at/updated_at/deleted_at: not an HLC'
  return ''
}
