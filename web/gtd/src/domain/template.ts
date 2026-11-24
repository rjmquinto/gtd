// The seventh Go<->TypeScript port pair (M23): the TypeScript side of
// internal/domain/template.go, asserted against the shared `templateFixture`.
// Pure: it imports only ./validate, and stays OFF the capture path (only the
// lazy template screens and mutate's template writes reach it).
//
// Same one-directional rule as validate.ts: never accept what the server
// rejects. The client is STRICTER in one place on purpose — it takes only the
// canonical 36-character UUID, where Go's uuid.Parse also accepts braces, a
// urn: prefix and bare hex.

import {
  MAX_DELEGATED_LEN,
  MAX_TITLE_LEN,
  boundOptionalText,
  requireText,
  trimSpace,
  withinRunes,
} from './validate'

// Bounds — must equal MaxTemplateActions / MaxTemplateActionCtxs in Go.
export const MAX_TEMPLATE_ACTIONS = 50
export const MAX_TEMPLATE_ACTION_CTXS = 20

export interface TemplateActionText {
  title: string
  status: 'next_action' | 'waiting_for'
  delegated_to: string
  context_ids: string[]
}

function isHex(c: number): boolean {
  return (c >= 0x30 && c <= 0x39) || (c >= 0x41 && c <= 0x46) || (c >= 0x61 && c <= 0x66)
}

// isUuidText is the canonical 8-4-4-4-12 hex form, checked by code unit.
export function isUuidText(s: string): boolean {
  if (s.length !== 36) return false
  for (let i = 0; i < 36; i++) {
    const c = s.charCodeAt(i)
    if (i === 8 || i === 13 || i === 18 || i === 23) {
      if (c !== 0x2d) return false
    } else if (!isHex(c)) {
      return false
    }
  }
  return true
}

// optString reads an optional string field the way Go's json decode does:
// absent or null is '', a string is itself, anything else is a shape error.
function optString(o: Record<string, unknown>, key: string, where: string): string {
  const v = o[key]
  if (v === undefined || v === null) return ''
  if (typeof v !== 'string') throw new Error(`${where} is malformed`)
  return v
}

// checkTemplateActions validates a parsed list (anything) and returns the
// canonical actions to store: trimmed titles and who, context ids as given.
export function checkTemplateActions(list: unknown): TemplateActionText[] {
  if (list === null || list === undefined) return []
  if (!Array.isArray(list)) throw new Error('actions must be a JSON array')
  if (list.length > MAX_TEMPLATE_ACTIONS) {
    throw new Error(`a template has at most ${MAX_TEMPLATE_ACTIONS} actions`)
  }
  return list.map((raw: unknown, i: number) => {
    const where = `action ${i + 1}`
    if (raw === null || typeof raw !== 'object' || Array.isArray(raw)) {
      throw new Error(`${where} must be an object`)
    }
    const o = raw as Record<string, unknown>
    const title = requireText(`${where} title`, optString(o, 'title', where), MAX_TITLE_LEN)
    const status = optString(o, 'status', where)
    if (status !== 'next_action' && status !== 'waiting_for') {
      throw new Error(`${where} status must be next_action or waiting_for`)
    }
    const who = trimSpace(optString(o, 'delegated_to', where))
    if (!withinRunes(who, MAX_DELEGATED_LEN)) throw new Error(`${where} delegated_to must be at most ${MAX_DELEGATED_LEN} characters`)
    const ids = o.context_ids
    let contextIds: string[] = []
    if (ids !== undefined && ids !== null) {
      if (!Array.isArray(ids)) throw new Error(`${where} is malformed`)
      if (ids.length > MAX_TEMPLATE_ACTION_CTXS) {
        throw new Error(`${where} has more than ${MAX_TEMPLATE_ACTION_CTXS} contexts`)
      }
      contextIds = ids.map((id: unknown) => {
        if (typeof id !== 'string' || !isUuidText(id)) {
          throw new Error(`${where} context id must be UUID text`)
        }
        return id
      })
    }
    return { title, status, delegated_to: who, context_ids: contextIds }
  })
}

// checkTemplateActionsJson is the wire-text entry point the shared fixture
// drives: '' and 'null' are the empty list, as in Go.
export function checkTemplateActionsJson(text: string): TemplateActionText[] {
  if (trimSpace(text) === '') return []
  let parsed: unknown
  try {
    parsed = JSON.parse(text)
  } catch {
    throw new Error('actions must be a JSON array')
  }
  return checkTemplateActions(parsed)
}

// checkTemplate validates a whole template and returns what to store.
export function checkTemplate(t: {
  name: string
  outcome: string
  note: string
  actions: unknown
}): { name: string; outcome: string; note: string; actions: TemplateActionText[] } {
  return {
    name: requireText('name', t.name, MAX_TITLE_LEN),
    outcome: boundOptionalText('outcome', t.outcome),
    note: boundOptionalText('note', t.note),
    actions: checkTemplateActions(t.actions),
  }
}
