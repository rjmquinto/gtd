// The ONLY local write path (the design of web/gtd's mutate.ts, M29). Every
// mutation stamps a strictly-increasing HLC, writes the mirror row (keeping
// `live`), validates the row exactly as the server will, and upserts one outbox
// reference — all in ONE Dexie transaction. A pull never comes through here.

import type { Kind, WireBlock, WirePage } from '../sync/types'
import type { Clock } from '../sync/hlc'
import { ensureClock } from './meta'
import { ALL_TABLES, db, derive, emptyRow, healDerived, type MirrorRow, tableFor, toWireRow, upsertOutboxEntry } from './schema'
import { between, compareKeys } from '../domain/sortKey'
import { DAILY_PREFIX, isISODate, MAX_TEXT_RUNES, validateBlock, validatePage } from '../domain/validate'
import { dailyId } from '../domain/dates'
import { bracketSafe, linkMentions, normalizeTitle, pageIdFor, retitleLinks, titleKey, validTitle } from '../domain/links'
import { scheduleSync } from '../sync/loop'
import { pushRedo, pushUndo, takeRedo, takeUndo, type Snapshot } from './undo'
import * as outline from '../domain/outline'
import type { Focus, OBlock, Result } from '../domain/outline'

// uuidv7 mints a time-ordered id, matching the server's ids.NewID().
export function uuidv7(): string {
  const b = new Uint8Array(16)
  crypto.getRandomValues(b)
  const ts = Date.now()
  b[0] = Math.floor(ts / 2 ** 40) & 0xff
  b[1] = Math.floor(ts / 2 ** 32) & 0xff
  b[2] = Math.floor(ts / 2 ** 24) & 0xff
  b[3] = Math.floor(ts / 2 ** 16) & 0xff
  b[4] = Math.floor(ts / 2 ** 8) & 0xff
  b[5] = ts & 0xff
  b[6] = (b[6] & 0x0f) | 0x70
  b[8] = (b[8] & 0x3f) | 0x80
  const hex = Array.from(b, (x) => x.toString(16).padStart(2, '0')).join('')
  return `${hex.slice(0, 8)}-${hex.slice(8, 12)}-${hex.slice(12, 16)}-${hex.slice(16, 20)}-${hex.slice(20)}`
}

export interface LocalOp {
  kind: Kind
  id: string
  set?: Record<string, unknown>
  tombstone?: boolean
}

// writeOp applies one op inside the caller's rw transaction and returns its HLC.
// The row is validated as the server will validate it: a write this would
// reject never reaches the outbox.
async function writeOp(clock: Clock, op: LocalOp): Promise<string> {
  const table = tableFor(op.kind)
  const existing = (await table.get(op.id)) as MirrorRow | undefined
  const hlc = clock.now().toString()
  const row = { ...(existing ?? emptyRow(op.kind, op.id)), ...(op.set ?? {}), id: op.id, updated_at: hlc } as MirrorRow
  if (!existing) row.created_at = hlc
  if (op.tombstone) row.deleted_at = hlc
  derive(op.kind, row)
  const wire = toWireRow(row)
  const why = op.kind === 'page' ? validatePage(wire as WirePage) : validateBlock(wire as WireBlock)
  if (why) throw new Error(`mutate: ${op.kind} ${op.id}: ${why}`)
  await table.put(row)
  await upsertOutboxEntry(op.kind, op.id, hlc)
  return hlc
}

export interface ApplyOpts {
  // label names the edit for the undo stack; 'none' records nothing.
  label?: string
  record?: 'undo' | 'redo' | 'none'
  keepRedo?: boolean // a redo re-records an undo entry without clearing redo
  // precondition runs inside the transaction, before anything is read or
  // written; false writes and records nothing. It may only touch Dexie.
  precondition?: () => Promise<boolean>
}

// applyLocal runs ops as one transaction. The clock is awaited BEFORE the
// transaction opens — awaiting inside a Dexie transaction aborts it. The rows
// the ops touch are read first, in the same transaction, and pushed to the
// undo (or, while undoing, the redo) stack once the transaction commits.
// It returns false when opts.precondition refused the edit.
export async function applyLocal(ops: LocalOp[], opts: ApplyOpts = {}): Promise<boolean> {
  const clock = await ensureClock()
  const before: Snapshot[] = []
  let refused = false
  await db.transaction('rw', ALL_TABLES(), async () => {
    if (opts.precondition && !(await opts.precondition())) {
      refused = true
      return
    }
    // Per row: the union of the fields its ops write (deleted_at too when an
    // op tombstones it). Only those fields are snapshotted for undo.
    const touched = new Map<string, { op: LocalOp; keys: Set<string> }>()
    for (const op of ops) {
      const key = `${op.kind} ${op.id}`
      const t = touched.get(key) ?? { op, keys: new Set<string>() }
      for (const k of Object.keys(op.set ?? {})) t.keys.add(k)
      if (op.tombstone) t.keys.add('deleted_at')
      touched.set(key, t)
    }
    for (const { op, keys } of touched.values()) {
      const row = (await tableFor(op.kind).get(op.id)) as MirrorRow | undefined
      if (!row) {
        before.push({ kind: op.kind, id: op.id, fields: null })
        continue
      }
      const fields: Record<string, unknown> = {}
      for (const k of keys) fields[k] = (row as unknown as Record<string, unknown>)[k]
      before.push({ kind: op.kind, id: op.id, fields })
    }
    let last = ''
    for (const op of ops) last = await writeOp(clock, op)
    await db.meta.put({ key: 'hlc', value: last })
  })
  if (refused) return false
  const record = opts.record ?? 'undo'
  const entry = { label: opts.label ?? 'edit', before }
  if (record === 'undo') pushUndo(entry, !opts.keepRedo)
  else if (record === 'redo') pushRedo(entry)
  scheduleSync()
  return true
}

// restoreOps writes each snapshot back: a row that did not exist is
// tombstoned; any other row gets back exactly the fields the edit wrote.
function restoreOps(before: Snapshot[]): LocalOp[] {
  return before.map((s) =>
    s.fields === null ? { kind: s.kind, id: s.id, tombstone: true } : { kind: s.kind, id: s.id, set: { ...s.fields } },
  )
}

// undo / redo replay a stack entry as a new edit. They return the block to
// focus (the first block the edit touched that is still live), or null.
export async function undo(): Promise<string | null> {
  const e = takeUndo()
  if (!e) return null
  await applyLocal(restoreOps(e.before), { label: e.label, record: 'redo' })
  return firstLiveBlock(e.before)
}

export async function redo(): Promise<string | null> {
  const e = takeRedo()
  if (!e) return null
  await applyLocal(restoreOps(e.before), { label: e.label, record: 'undo', keepRedo: true })
  return firstLiveBlock(e.before)
}

async function firstLiveBlock(snaps: Snapshot[]): Promise<string | null> {
  for (const s of snaps) {
    if (s.kind !== 'block') continue
    const b = await db.blocks.get(s.id)
    if (b && b.live === 1) return s.id
  }
  return null
}


// writeFirstBlock turns an empty day's placeholder into real rows on the first
// keystroke: the daily page (only if it does not exist live yet — its id is
// deterministic, so two devices converge on one row) and the block, in ONE
// transaction. `id` is minted by the caller up front, so the placeholder
// editor and the real block are the same editor. Returns the block's id.
export async function writeFirstBlock(day: string, text: string, id: string = uuidv7()): Promise<string> {
  const pageId = dailyId(day)
  const page = await db.pages.get(pageId)
  const existing = await db.blocks.where('[live+page_id]').equals([1, pageId]).toArray()
  const top = existing.filter((x) => x.parent_id === null).sort(compareKeys)
  const sortKey = between(top.length ? top[top.length - 1].sort_key : null, null)
  const ops: LocalOp[] = []
  if (!page || page.live !== 1) ops.push({ kind: 'page', id: pageId, set: { title: day, deleted_at: null } })
  ops.push({ kind: 'block', id, set: { page_id: pageId, parent_id: null, sort_key: sortKey, text, collapsed: 0, deleted_at: null } })
  await applyLocal(ops, { label: 'typing' })
  return id
}

// Scope is where an editor's blocks live: a page, optionally under a zoomed
// block. A daily page (day set) or a titled page (title set, M31) is created
// on its first block, in the same transaction — the one place a page row is
// written, so a link alone never leaves a page behind.
export interface Scope {
  pageId: string
  rootId: string | null
  day?: string
  title?: string
}

// saveBlock is the editor's one save: it creates the scope's first block
// (and, for a day, its page) when the row does not exist yet, and otherwise
// saves the text.
export async function saveBlock(scope: Scope, id: string, text: string): Promise<void> {
  // A live row: save the text. A missing row — or a tombstoned one, as when
  // undo removed the block the placeholder became — is (re-)created below,
  // live again with a fresh sort key, so the typing is never dropped.
  const row = await db.blocks.get(id)
  // If it was tombstoned between that read and the write, setBlockText
  // refuses, and the typing goes to the re-create path below instead.
  if (row && row.live === 1 && (await setBlockText(id, text))) return
  if (scope.day && scope.rootId === null) {
    await writeFirstBlock(scope.day, text, id)
    return
  }
  const siblings = (await db.blocks.where('[live+page_id]').equals([1, scope.pageId]).toArray())
    .filter((x) => x.parent_id === scope.rootId)
    .sort(compareKeys)
  const last = siblings[siblings.length - 1]
  const ops: LocalOp[] = []
  if (scope.title !== undefined) {
    const page = await db.pages.get(scope.pageId)
    if (!page || page.live !== 1) {
      ops.push({ kind: 'page', id: scope.pageId, set: { title: normalizeTitle(scope.title), deleted_at: null } })
    }
  }
  ops.push({
    kind: 'block',
    id,
    set: { page_id: scope.pageId, parent_id: scope.rootId, sort_key: between(last?.sort_key ?? null, null), text, collapsed: 0, deleted_at: null },
  })
  await applyLocal(ops, { label: 'typing' })
}

// setBlockText saves an edit into a live block, and never (re-)creates one:
// a block gone (deleted elsewhere, merged away) stays gone. The check is
// repeated inside the write's transaction. Unchanged text writes nothing.
// It returns false when the block is not live (nothing written).
export async function setBlockText(id: string, text: string): Promise<boolean> {
  const b = await db.blocks.get(id)
  if (!b || b.live !== 1) return false
  if (b.text === text) return true
  return applyLocal([{ kind: 'block', id, set: { text } }], {
    label: 'typing',
    precondition: async () => (await db.blocks.get(id))?.live === 1,
  })
}

// linkMentionsInBlock (M32) turns a block's plain mentions of a page's titles
// into [[links]]: one undoable edit. A result over the text bound is not written.
// The text is checked again inside the write's transaction: if a pull changed
// it meanwhile, nothing is written (the newer text is never overwritten).
export async function linkMentionsInBlock(id: string, titles: string[]): Promise<void> {
  const b = await db.blocks.get(id)
  if (!b || b.live !== 1) return
  const text = titles.reduce(linkMentions, b.text)
  if (text === b.text || [...text].length > MAX_TEXT_RUNES) return
  await applyLocal([{ kind: 'block', id, set: { text } }], {
    label: 'link mention',
    precondition: async () => {
      const now = await db.blocks.get(id)
      return now !== undefined && now.live === 1 && now.text === b.text
    },
  })
}

// --- rename and delete (M33) ---------------------------------------------

// PAGE_CHANGED: what the UI says when a rename or delete re-checked its rows
// inside the write's transaction and found them changed (a pull, another tab).
export const PAGE_CHANGED = 'The page changed; try again.'

const excerpt = (text: string) => {
  const t = text.replace(/\s+/g, ' ').trim()
  return t.length > 40 ? `${t.slice(0, 40)}…` : t
}

// blockIdsOf: every block row on a page, live and tombstoned, sorted.
const blockIdsOf = async (pageId: string): Promise<string[]> =>
  (await db.blocks.where('page_id').equals(pageId).primaryKeys()).sort()

const sameIds = (a: string[], b: string[]) => a.length === b.length && a.every((x, i) => x === b[i])

// renamePage (M33) gives a written, non-daily page a new title. It returns ''
// when done (or when there is nothing to do) and otherwise the reason it
// refused, writing nothing. A new title with the same key (casing, spacing)
// only sets the title. Any other re-keys the page, so its id stays
// pageIdFor(title): the row at the new id is written (reviving one
// tombstoned there), every block of the old page moves to it (tombstoned
// ones too, so undoing an earlier delete lands on the right page), the old
// row is tombstoned, and every [[link]] to the old title — in live and
// tombstoned blocks — is rewritten (a tag is no link, M39, and stays): all in one applyLocal, so one undo step
// and one sync batch. Links are rewritten only when they open this page: a
// page whose id is not its title's, while another live page holds that id,
// leaves them to that page.
export async function renamePage(pageId: string, newTitle: string): Promise<string> {
  const page = await db.pages.get(pageId)
  if (!page || page.live !== 1) return 'This page has no notes yet, so there is nothing to rename.'
  if (pageId.startsWith(DAILY_PREFIX)) return 'A daily note cannot be renamed.'
  const title = normalizeTitle(newTitle)
  if (!validTitle(title)) return 'A title needs 1 to 500 characters.'
  if (!bracketSafe(title)) return 'A title cannot contain [[ or ]], or start with [ or end with ].'
  if (isISODate(title)) return 'Dates are daily notes; pick another title.'
  if (title === page.title) return ''
  const newKey = titleKey(title)
  const oldKey = titleKey(page.title)
  const newId = pageIdFor(title)
  // Same key: same id, so only the title changes. (A page whose id already is
  // the new title's — never made by a rename — is treated the same way, so
  // the re-key below can never tombstone the row it writes.)
  if (newKey === oldKey || newId === pageId) {
    const same = await applyLocal([{ kind: 'page', id: pageId, set: { title } }], {
      label: 'rename page',
      precondition: async () => {
        const now = await db.pages.get(pageId)
        return now !== undefined && now.live === 1 && now.title === page.title
      },
    })
    return same ? '' : PAGE_CHANGED
  }
  const taken = async () => {
    const atId = await db.pages.get(newId)
    if (atId && atId.live === 1) return true
    return (await db.pages.where('live').equals(1).toArray()).some((p) => p.id !== pageId && titleKey(p.title) === newKey)
  }
  if (await taken()) return `A page called "${title}" already exists.`
  // Live blocks at the new id with no live page row: a deleted page that a
  // device offline at the time wrote on. Reviving the row would pull them
  // into the renamed page, so refuse; they show at that title's (virtual)
  // page, where they can be moved or removed.
  const orphans = async () => (await db.blocks.where('[live+page_id]').equals([1, newId]).count()) > 0
  if (await orphans()) return `A deleted page called "${title}" still has notes. Open it to move or remove them first.`
  // The links open this page unless another live row holds the id their
  // title maps to.
  const ownsLinks = async () => {
    if (pageId === pageIdFor(page.title)) return true
    const atId = await db.pages.get(pageIdFor(page.title))
    return !atId || atId.live !== 1
  }
  const rewrites = await ownsLinks()

  // The refs index is what finds the links: heal it (healDerived, with the
  // tags) first, in case a tab running older code left some stale.
  await healDerived(db)
  const blockIds = await blockIdsOf(pageId)
  const linking = rewrites ? await db.blocks.where('refs').equals(oldKey).toArray() : []
  const texts = new Map<string, string>() // block id -> the text that was rewritten
  const skipped = new Set<string>() // tombstoned blocks a rewrite would push past the bound
  const sets = new Map<string, Record<string, unknown>>()
  for (const id of blockIds) sets.set(id, { page_id: newId })
  for (const b of linking) {
    const text = retitleLinks(b.text, oldKey, title)
    if (text === b.text) continue
    if ([...text].length > MAX_TEXT_RUNES) {
      // A deleted block is left as it is rather than refusing the rename.
      if (b.live !== 1) {
        skipped.add(b.id)
        continue
      }
      return `Renaming would make the block "${excerpt(b.text)}" longer than ${MAX_TEXT_RUNES} characters.`
    }
    texts.set(b.id, b.text)
    sets.set(b.id, { ...(sets.get(b.id) ?? {}), text })
  }
  const ops: LocalOp[] = [
    { kind: 'page', id: newId, set: { title, deleted_at: null } },
    ...[...sets].map(([id, set]) => ({ kind: 'block' as const, id, set })),
    { kind: 'page', id: pageId, tombstone: true },
  ]
  const ok = await applyLocal(ops, {
    label: 'rename page',
    // Inside the transaction: the page is still live and still holds the
    // same blocks, the new id is still free (no live row, no live blocks),
    // the links still belong to this page, no rewritten text changed, and no
    // block has started linking the old title since.
    precondition: async () => {
      const now = await db.pages.get(pageId)
      if (!now || now.live !== 1 || now.title !== page.title) return false
      if (!sameIds(await blockIdsOf(pageId), blockIds) || (await taken()) || (await orphans())) return false
      if ((await ownsLinks()) !== rewrites) return false
      for (const [id, text] of texts) {
        const b = await db.blocks.get(id)
        if (!b || b.text !== text) return false
      }
      if (rewrites) {
        const linkingNow = await db.blocks.where('refs').equals(oldKey).primaryKeys()
        if (linkingNow.some((id) => !texts.has(id) && !skipped.has(id))) return false
      }
      return true
    },
  })
  return ok ? '' : PAGE_CHANGED
}

// deletePage (M33) tombstones a written, non-daily page and every live block
// on it: one applyLocal, one undo step. Links to it elsewhere stay as text
// and open an empty (virtual) page. It returns '' when done, or the reason it
// refused.
export async function deletePage(pageId: string): Promise<string> {
  const page = await db.pages.get(pageId)
  if (!page || page.live !== 1) return 'This page has no notes yet, so there is nothing to delete.'
  if (pageId.startsWith(DAILY_PREFIX)) return 'A daily note cannot be deleted.'
  const live = (await db.blocks.where('[live+page_id]').equals([1, pageId]).primaryKeys()).sort()
  const ok = await applyLocal(
    [{ kind: 'page', id: pageId, tombstone: true }, ...live.map((id) => ({ kind: 'block' as const, id, tombstone: true }))],
    {
      label: 'delete page',
      precondition: async () => {
        const now = await db.pages.get(pageId)
        if (!now || now.live !== 1) return false
        return sameIds((await db.blocks.where('[live+page_id]').equals([1, pageId]).primaryKeys()).sort(), live)
      },
    },
  )
  return ok ? '' : PAGE_CHANGED
}

// --- outline edits (M30) -------------------------------------------------
//
// Each loads the page's live blocks, lets domain/outline.ts compute the
// patches, and writes them in ONE applyLocal (one transaction, one undo
// step). They return where the caret goes next, or null for a no-op.

async function runOutline(
  blockId: string,
  rootId: string | null,
  label: string,
  compute: (ctx: outline.Ctx) => Result,
): Promise<Focus | null> {
  const b = await db.blocks.get(blockId)
  if (!b || b.live !== 1) return null
  const blocks = await db.blocks.where('[live+page_id]').equals([1, b.page_id]).toArray()
  const r = compute({ pageId: b.page_id, blocks: blocks as OBlock[], rootId, newId: uuidv7 })
  if (r.patches.length === 0) return null
  await applyLocal(
    r.patches.map((p) => ({ kind: 'block' as const, id: p.id, set: p.set, tombstone: p.tombstone })),
    { label },
  )
  return r.focus
}

export const indentBlock = (id: string, caret: number, rootId: string | null = null) =>
  runOutline(id, rootId, 'indent', (c) => outline.indent(c, id, caret))
export const outdentBlock = (id: string, caret: number, rootId: string | null = null) =>
  runOutline(id, rootId, 'outdent', (c) => outline.outdent(c, id, caret))
export const moveBlock = (id: string, dir: -1 | 1, caret: number, rootId: string | null = null) =>
  runOutline(id, rootId, 'move', (c) => outline.move(c, id, dir, caret))
export const splitBlock = (id: string, caret: number, rootId: string | null = null) =>
  runOutline(id, rootId, 'new block', (c) => outline.split(c, id, caret))
export const mergeUpBlock = (id: string, rootId: string | null = null) =>
  runOutline(id, rootId, 'merge', (c) => outline.mergeUp(c, id))
export const mergeDownBlock = (id: string, rootId: string | null = null) =>
  runOutline(id, rootId, 'merge', (c) => outline.mergeDown(c, id))
export const setBlockCollapsed = (id: string, collapsed: 0 | 1, caret = 0, rootId: string | null = null) =>
  runOutline(id, rootId, collapsed ? 'collapse' : 'expand', (c) => outline.setCollapsed(c, id, collapsed, caret))
export const pasteIntoBlock = (id: string, caret: number, text: string, rootId: string | null = null) =>
  runOutline(id, rootId, 'paste', (c) => outline.paste(c, id, caret, text))
