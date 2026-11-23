// The TypeScript side of the seventh Go<->TypeScript port pair (M23). The
// templateFixture table below is transcribed IDENTICALLY from
// internal/domain/template_test.go. Change a row on both sides or on neither.
import { describe, expect, it } from 'vitest'
import {
  MAX_TEMPLATE_ACTIONS,
  MAX_TEMPLATE_ACTION_CTXS,
  checkTemplate,
  checkTemplateActionsJson,
  isUuidText,
} from './template'

const ctxA = '0190a1b2-c3d4-7e5f-8a9b-0c1d2e3f4a5b'

interface TemplateCase {
  name: string
  tname: string
  actions: string
  accept: boolean
}

const templateFixture: TemplateCase[] = [
  { name: 'emptyList', tname: 'Work reimbursement', actions: `[]`, accept: true },
  { name: 'emptyText', tname: 'Work reimbursement', actions: ``, accept: true },
  { name: 'nullText', tname: 'Work reimbursement', actions: `null`, accept: true },
  { name: 'blankName', tname: ' \t ', actions: `[]`, accept: false },
  { name: 'nameAtBound', tname: 'n'.repeat(500), actions: `[]`, accept: true },
  { name: 'nameOverBound', tname: 'n'.repeat(501), actions: `[]`, accept: false },
  { name: 'fullNext', tname: 'T', actions: `[{"title":"Scan receipts","status":"next_action","delegated_to":"","context_ids":["` + ctxA + `"]}]`, accept: true },
  { name: 'waitingWithWho', tname: 'T', actions: `[{"title":"Wait for transaction interface","status":"waiting_for","delegated_to":"Finance","context_ids":[]}]`, accept: true },
  { name: 'minimalAction', tname: 'T', actions: `[{"title":"File in system","status":"next_action"}]`, accept: true },
  { name: 'nullOptionals', tname: 'T', actions: `[{"title":"a","status":"next_action","delegated_to":null,"context_ids":null}]`, accept: true },
  { name: 'unknownKeyIgnored', tname: 'T', actions: `[{"title":"a","status":"next_action","defer":"2026-01-01"}]`, accept: true },
  { name: 'someday', tname: 'T', actions: `[{"title":"a","status":"someday"}]`, accept: false },
  { name: 'missingStatus', tname: 'T', actions: `[{"title":"a"}]`, accept: false },
  { name: 'blankTitle', tname: 'T', actions: `[{"title":"  ","status":"next_action"}]`, accept: false },
  { name: 'missingTitle', tname: 'T', actions: `[{"status":"next_action"}]`, accept: false },
  { name: 'numberTitle', tname: 'T', actions: `[{"title":5,"status":"next_action"}]`, accept: false },
  { name: 'notAnArray', tname: 'T', actions: `{}`, accept: false },
  { name: 'nullElement', tname: 'T', actions: `[null]`, accept: false },
  { name: 'arrayElement', tname: 'T', actions: `[[]]`, accept: false },
  { name: 'malformedJSON', tname: 'T', actions: `[{`, accept: false },
  { name: 'badContextID', tname: 'T', actions: `[{"title":"a","status":"next_action","context_ids":["home"]}]`, accept: false },
  { name: 'nullContextID', tname: 'T', actions: `[{"title":"a","status":"next_action","context_ids":[null]}]`, accept: false },
  { name: 'whoAtBound', tname: 'T', actions: `[{"title":"a","status":"waiting_for","delegated_to":"` + 'w'.repeat(200) + `"}]`, accept: true },
  { name: 'whoOverBound', tname: 'T', actions: `[{"title":"a","status":"waiting_for","delegated_to":"` + 'w'.repeat(201) + `"}]`, accept: false },
]

function validates(tc: TemplateCase): boolean {
  try {
    checkTemplate({ name: tc.tname, outcome: '', note: '', actions: [] })
    checkTemplateActionsJson(tc.actions)
    return true
  } catch {
    return false
  }
}

function actionsJSON(n: number, k: number): string {
  const ids = Array.from({ length: k }, () => `"${ctxA}"`).join(',')
  const one = `{"title":"a","status":"next_action","context_ids":[${ids}]}`
  return '[' + Array.from({ length: n }, () => one).join(',') + ']'
}

describe('domain/template port', () => {
  it('templateFixtureClientAgrees', () => {
    expect(templateFixture.length).toBe(24)
    for (const tc of templateFixture) {
      expect([tc.name, validates(tc)]).toEqual([tc.name, tc.accept])
    }
  })

  it('templateCountBoundsMatchGo', () => {
    expect(MAX_TEMPLATE_ACTIONS).toBe(50)
    expect(MAX_TEMPLATE_ACTION_CTXS).toBe(20)
    expect(() => checkTemplateActionsJson(actionsJSON(50, 0))).not.toThrow()
    expect(() => checkTemplateActionsJson(actionsJSON(51, 0))).toThrow()
    expect(() => checkTemplateActionsJson(actionsJSON(1, 20))).not.toThrow()
    expect(() => checkTemplateActionsJson(actionsJSON(1, 21))).toThrow()
  })

  it('checkTemplateReturnsCanonicalValues', () => {
    const out = checkTemplate({
      name: '  Work reimbursement ',
      outcome: ' kept as typed ',
      note: '',
      actions: [
        { title: ' Scan receipts ', status: 'next_action', delegated_to: '', context_ids: [ctxA] },
        { title: 'Wait', status: 'waiting_for', delegated_to: ' Finance ', context_ids: [] },
      ],
    })
    expect(out.name).toBe('Work reimbursement')
    expect(out.outcome).toBe(' kept as typed ')
    expect(out.actions).toEqual([
      { title: 'Scan receipts', status: 'next_action', delegated_to: '', context_ids: [ctxA] },
      { title: 'Wait', status: 'waiting_for', delegated_to: 'Finance', context_ids: [] },
    ])
  })

  it('uuidCheckIsTheCanonicalFormOnly', () => {
    expect(isUuidText(ctxA)).toBe(true)
    expect(isUuidText(ctxA.toUpperCase())).toBe(true)
    expect(isUuidText(`{${ctxA}}`)).toBe(false) // Go accepts; client is stricter
    expect(isUuidText(ctxA.replaceAll('-', ''))).toBe(false)
    expect(isUuidText('0190a1b2-c3d4-7e5f-8a9b-0c1d2e3f4a5g')).toBe(false)
  })
})
