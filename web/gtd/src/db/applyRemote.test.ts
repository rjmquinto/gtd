// M23: the pull path learns a fifth kind, and from now on skips a kind it
// does not know instead of throwing (a throw would roll back the page and
// stall the cursor forever on a newer server).
import { describe, expect, it } from 'vitest'
import { applyPage } from './applyRemote'
import { db } from './schema'
import { getMeta } from './meta'
import type { ChangeEnvelope, Kind, WireProjectTemplate } from '../sync/types'

const H = '000000000010-0000-00000000000000BB'

function template(over: Partial<WireProjectTemplate> = {}): WireProjectTemplate {
  return {
    id: 't1',
    name: 'Work reimbursement',
    outcome: '',
    note: '',
    actions: [{ title: 'Scan receipts', status: 'next_action', delegated_to: '', context_ids: [] }],
    created_at: H,
    updated_at: H,
    deleted_at: null,
    server_seq: 7,
    ...over,
  }
}

describe('db/applyRemote — M23', () => {
  it('pulledTemplateIsMirroredWithLive', async () => {
    await applyPage([{ kind: 'project_template', row: template() }], 7)
    const row = await db.project_templates.get('t1')
    expect(row).toEqual({ ...template(), live: 1 })
    expect(await getMeta('cursor')).toBe(7)
  })

  it('pulledTemplateTombstoneIsKeptNotDeleted', async () => {
    await applyPage([{ kind: 'project_template', row: template({ deleted_at: H }) }], 7)
    expect((await db.project_templates.get('t1'))!.live).toBe(0)
  })

  it('unknownKindIsSkippedAndThePageStillCommits', async () => {
    const future = {
      kind: 'checklist' as unknown as Kind,
      row: { id: 'z', created_at: H, updated_at: H, deleted_at: null, server_seq: 8 },
    } as unknown as ChangeEnvelope
    await applyPage([future, { kind: 'project_template', row: template() }], 8)
    expect(await getMeta('cursor')).toBe(8)
    expect(await db.project_templates.count()).toBe(1)
  })
})
