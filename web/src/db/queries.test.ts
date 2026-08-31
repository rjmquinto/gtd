import { describe, expect, it } from 'vitest'
import { db, type ItemContextRow, type ItemRow, type ProjectRow } from './schema'
import {
  engageList,
  inboxQueue,
  leadingNextActionId,
  projectActions,
  projectSummaries,
} from './queries'

let seq = 0

function ts(ms: number): string {
  // fixed-width, lexically sortable — good enough for (created_at, id) ordering
  return String(ms).padStart(14, '0') + '-0000-00000000000000AA'
}

async function addItem(over: Partial<ItemRow> & { id: string }): Promise<void> {
  seq++
  await db.items.add({
    title: 't',
    note: '',
    status: 'inbox',
    project_id: null,
    delegated_to: '',
    sort_key: 0,
    source_item_id: null,
    completed_at: null,
    created_at: ts(seq),
    updated_at: ts(seq),
    deleted_at: null,
    server_seq: 0,
    live: over.deleted_at ? 0 : 1,
    ...over,
  } as ItemRow)
}

async function addProject(over: Partial<ProjectRow> & { id: string }): Promise<void> {
  await db.projects.add({
    title: 't',
    outcome: '',
    status: 'active',
    source_item_id: null,
    completed_at: null,
    created_at: ts(++seq),
    updated_at: ts(seq),
    deleted_at: null,
    server_seq: 0,
    live: 1,
    ...over,
  } as ProjectRow)
}

async function addLink(id: string, itemId: string, contextId: string, live = 1): Promise<void> {
  await db.item_contexts.add({
    id,
    item_id: itemId,
    context_id: contextId,
    created_at: ts(++seq),
    updated_at: ts(seq),
    deleted_at: live ? null : ts(seq),
    server_seq: 0,
    live,
  } as ItemContextRow)
}

describe('db/queries', () => {
  it('inboxQueueExcludesTombstonesAndOtherStatuses', async () => {
    await addItem({ id: 'b', status: 'inbox', created_at: ts(20) })
    await addItem({ id: 'a', status: 'inbox', created_at: ts(10) })
    await addItem({ id: 'gone', status: 'inbox', deleted_at: ts(5) })
    await addItem({ id: 'na', status: 'next_action' })
    await addItem({ id: 'tr', status: 'trash' })

    const q = await inboxQueue()
    expect(q.map((r) => r.id)).toEqual(['a', 'b'])
  })

  it('engageReturnsOnlyLiveRows', async () => {
    await addItem({ id: 'live1', status: 'next_action' })
    await addItem({ id: 'live2', status: 'next_action' })
    await addItem({ id: 'tomb', status: 'next_action', deleted_at: ts(99) })
    await addItem({ id: 'trashed', status: 'trash' })

    const rows = await engageList({ list: 'next', contextIds: [] })
    const ids = rows.map((r) => r.id).sort()
    expect(ids).toEqual(['live1', 'live2'])
    expect(ids).not.toContain('tomb') // tombstone excluded
    expect(ids).not.toContain('trashed') // wrong status excluded
  })

  it('engageIncludesStandaloneAndLeadingActions', async () => {
    await addProject({ id: 'P' })
    await addItem({ id: 'p-a', status: 'next_action', project_id: 'P', sort_key: 1 })
    await addItem({ id: 'p-b', status: 'next_action', project_id: 'P', sort_key: 2 })
    await addItem({ id: 'p-c', status: 'next_action', project_id: 'P', sort_key: 3 })
    await addItem({ id: 's1', status: 'next_action', project_id: null })
    await addItem({ id: 's2', status: 'next_action', project_id: null })

    const rows = await engageList({ list: 'next', contextIds: [] })
    expect(rows.map((r) => r.id).sort()).toEqual(['p-a', 's1', 's2'])
  })

  it('engageLeaderIsProjectWideNotFilterScoped', async () => {
    // P's leader is p-home (lowest sort_key), tagged @home. p-errand is tagged
    // @errands but is NOT P's leader. Filtering by @errands must still hide
    // p-errand — the leader is a project property, not a per-filter view.
    await addProject({ id: 'P' })
    await addItem({ id: 'p-home', status: 'next_action', project_id: 'P', sort_key: 1 })
    await addItem({ id: 'p-errand', status: 'next_action', project_id: 'P', sort_key: 2 })
    await addItem({ id: 's1', status: 'next_action', project_id: null })
    await addLink('lh', 'p-home', 'ctx-home')
    await addLink('le', 'p-errand', 'ctx-errands')
    await addLink('ls', 's1', 'ctx-errands')

    const rows = await engageList({ list: 'next', contextIds: ['ctx-errands'] })
    expect(rows.map((r) => r.id)).toEqual(['s1'])
  })

  it('engageContextFilterIsOr', async () => {
    await addItem({ id: 'home', status: 'next_action' })
    await addItem({ id: 'work', status: 'next_action' })
    await addItem({ id: 'both', status: 'next_action' })
    await addItem({ id: 'none', status: 'next_action' })
    await addLink('l1', 'home', 'ctx-home')
    await addLink('l2', 'work', 'ctx-work')
    await addLink('l3', 'both', 'ctx-home')
    await addLink('l4', 'both', 'ctx-work')

    const rows = await engageList({ list: 'next', contextIds: ['ctx-home', 'ctx-work'] })
    expect(rows.map((r) => r.id).sort()).toEqual(['both', 'home', 'work'])
  })

  it('engageContextAndListCompose', async () => {
    for (const status of ['next_action', 'waiting_for'] as const) {
      for (const tag of ['home', 'work', 'both', 'none'] as const) {
        const id = `${status}-${tag}`
        await addItem({ id, status })
        if (tag === 'home' || tag === 'both') await addLink(`lh-${id}`, id, 'ctx-home')
        if (tag === 'work' || tag === 'both') await addLink(`lw-${id}`, id, 'ctx-work')
      }
    }

    const rows = await engageList({ list: 'waiting', contextIds: ['ctx-home'] })
    expect(rows.map((r) => r.id).sort()).toEqual(['waiting_for-both', 'waiting_for-home'])
  })

  it('engageWaitingAndSomedayLists', async () => {
    await addProject({ id: 'P' })
    await addItem({ id: 'w1', status: 'waiting_for', project_id: 'P', sort_key: 1 })
    await addItem({ id: 'w2', status: 'waiting_for', project_id: 'P', sort_key: 2 })
    await addItem({ id: 's1', status: 'someday' })
    await addItem({ id: 's2', status: 'someday' })
    await addItem({ id: 'n1', status: 'next_action' })

    const waiting = await engageList({ list: 'waiting', contextIds: [] })
    // both waiting rows survive — the leading-action rule is NOT applied here
    expect(waiting.map((r) => r.id).sort()).toEqual(['w1', 'w2'])

    const someday = await engageList({ list: 'someday', contextIds: [] })
    expect(someday.map((r) => r.id).sort()).toEqual(['s1', 's2'])
  })

  it('engageContextFilterIgnoresTombstonedLinks', async () => {
    await addItem({ id: 'x', status: 'next_action' })
    await addItem({ id: 'y', status: 'next_action' })
    await addLink('live-link', 'y', 'ctx-a') // y is genuinely tagged
    await addLink('dead-link', 'x', 'ctx-a', 0) // x was tagged then untagged

    const rows = await engageList({ list: 'next', contextIds: ['ctx-a'] })
    expect(rows.map((r) => r.id)).toEqual(['y'])
  })

  it('projectActionsUseActionLess', async () => {
    await addProject({ id: 'P' })
    await addItem({ id: 'k3', status: 'next_action', project_id: 'P', sort_key: 3, created_at: ts(1) })
    await addItem({ id: 'k1-early', status: 'next_action', project_id: 'P', sort_key: 1, created_at: ts(1) })
    await addItem({ id: 'k1-late', status: 'next_action', project_id: 'P', sort_key: 1, created_at: ts(2) })

    const rows = await projectActions('P')
    expect(rows.map((r) => r.id)).toEqual(['k1-early', 'k1-late', 'k3'])
  })

  it('leadingNextActionIdNullWhenStalled', async () => {
    await addProject({ id: 'P' })
    await addItem({ id: 'd1', status: 'done', project_id: 'P' })
    await addItem({ id: 'd2', status: 'done', project_id: 'P' })
    expect(await leadingNextActionId('P')).toBeNull()
  })

  it('projectSummariesFlagStalled', async () => {
    await addProject({ id: 'has-na', status: 'active' })
    await addProject({ id: 'stalled', status: 'active' })
    await addProject({ id: 'someday-no-na', status: 'someday' })
    await addItem({ id: 'na', status: 'next_action', project_id: 'has-na', sort_key: 1 })

    const summaries = await projectSummaries()
    const stalled = summaries.filter((s) => s.stalled).map((s) => s.id)
    expect(stalled).toEqual(['stalled'])
  })
})
