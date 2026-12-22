// The ONLY local write path. Every mutation:
//   - stamps a strictly-increasing HLC and persists it to meta.hlc
//   - writes the mirror row (maintaining `live`)
//   - upserts one outbox reference on [kind+id]
// all in a SINGLE Dexie transaction. If any step throws, the whole mutation
// rolls back — the mirror row and the outbox entry are two halves of one write.
//
// A pull never comes through here; see applyRemote.ts.

import type { Kind } from '../sync/types'
import type { Clock } from '../sync/hlc'
import type { SharedItemFields } from '../routes'
import { canTransitionTo } from '../domain/transitions'
import { actionLess } from '../domain/actions'
import {
  addDays,
  checkOccurrenceMinutes,
  dateOf,
  diffDays,
  parseDate,
  parseDateTime,
  validOccurrenceMinutes,
} from '../domain/dates'
import { nextOccurrence, parseRule } from '../domain/recurrence'
import {
  MAX_TEXT_LEN,
  MAX_TITLE_LEN,
  boundOptionalText,
  captureText,
  checkContextName,
  checkDelegatedTo,
  checkItemText,
  checkProjectText,
  ellipsize,
  isBlank,
  requireText,
  truncateRunes,
} from '../domain/validate'
import { checkTemplate, checkTemplateActions, type TemplateActionText } from '../domain/template'
import { effectivePinId, engageTabOf, localToday, openInstancesOfSeries } from './queries'
import { ensureClock } from './meta'
import {
  db,
  emptyRow,
  type ItemRow,
  type MirrorRow,
  tableFor,
  upsertOutboxEntry,
} from './schema'
import { scheduleSync } from '../sync/loop'

// uuidv7 mints a time-ordered id, matching the server's domain.NewID(). v7 sorts
// lexically in creation order, which the "lower id wins" collision rule relies
// on.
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

interface LocalOp {
  kind: Kind
  id: string
  set?: Record<string, unknown>
  tombstone?: boolean
  // restore is the exact inverse of tombstone: clears deleted_at at a fresh HLC.
  // It is the only way to un-tombstone a row through this write path, and only
  // undoDelete uses it. writeOp handles it in one line — no new transaction
  // site, no new HLC stamp, no new outbox call, so the source-scan counts hold.
  restore?: boolean
  complete?: boolean
  // pin / unpin (M38) stamp the row's pin marker with this op's own HLC, as
  // complete does completed_at: pin_at = the HLC, pinned = true / false. Only
  // pinItem, unpinItem, the undos and applyLocal's pin sweep set them.
  pin?: boolean
  unpin?: boolean
  // repin (M38) is an undo's pin: it stamps a pin marker only when the
  // newest marker at write time is not a pin, so an undo never takes the
  // pin away from a task the user pinned since.
  repin?: boolean
}

const ALL_TABLES = () => [
  db.items,
  db.projects,
  db.contexts,
  db.item_contexts,
  db.project_templates,
  db.outbox,
  db.meta,
]

// assertStorable is writeOp's last line of defence: the ONE local write path is
// also the one local validation point. It checks ONLY the text fields present in
// op.set (ops are partial patches) and throws if a present value is not already
// canonical — trimming/truncating is the entry point's job, so a raw value here
// is a bug in the caller and must fail loudly. It never repairs. O(edges), not
// O(n): trimSpace walks in from both ends and the rune count only runs when the
// UTF-16 length already exceeds the bound.
function assertStorable(kind: Kind, set: Record<string, unknown> | undefined): void {
  if (!set) return
  const eq = (field: string, canonical: string, present: unknown): void => {
    if (present !== canonical) {
      throw new Error(
        `assertStorable: ${kind}.${field} is not canonical — the entry point must trim/truncate before writeOp`,
      )
    }
  }
  if (typeof set.title === 'string') {
    eq('title', requireText('title', set.title, MAX_TITLE_LEN), set.title)
  }
  if (typeof set.name === 'string') {
    // A template's name is bounded like a project title (it can become one);
    // a context's name keeps its own bound.
    const canonical =
      kind === 'project_template'
        ? requireText('name', set.name, MAX_TITLE_LEN)
        : checkContextName(set.name)
    eq('name', canonical, set.name)
  }
  // A template's action list (M23) must already be canonical, compared by
  // value: the entry point passed it through checkTemplate.
  if ('actions' in set) {
    const canonical = JSON.stringify(checkTemplateActions(set.actions))
    if (JSON.stringify(set.actions) !== canonical) {
      throw new Error(
        `assertStorable: ${kind}.actions is not canonical — the entry point must run checkTemplate before writeOp`,
      )
    }
  }
  if (typeof set.delegated_to === 'string') {
    eq('delegated_to', checkDelegatedTo(set.delegated_to), set.delegated_to)
  }
  // note / outcome are never trimmed (E9) — a pure length bound only.
  if (typeof set.note === 'string') boundOptionalText('note', set.note)
  if (typeof set.outcome === 'string') boundOptionalText('outcome', set.outcome)
  // occurrence_minutes (M17): null, or a whole number in 1..1439 — the same
  // last-line-of-defence sort_key's finiteKey() is.
  if ('occurrence_minutes' in set) {
    const v = set.occurrence_minutes
    if (v !== null && (typeof v !== 'number' || !Number.isInteger(v) || !validOccurrenceMinutes(v))) {
      throw new Error(
        `assertStorable: ${kind}.occurrence_minutes is not storable — must be null or a whole number 1..1439`,
      )
    }
  }
  // pin_at / pinned (M38): never set by value. The marker is stamped only by
  // an op's pin / unpin flag with writeOp's own HLC, so pin_at is always a
  // canonical HLC and pinned is never true without one — the pair the
  // server's ValidatePin requires.
  if ('pin_at' in set || 'pinned' in set) {
    throw new Error(`assertStorable: ${kind} pin marker is stamped only by the op's pin / unpin flag`)
  }
}

// writeOp applies one op — mirror row + one outbox entry — and returns the HLC
// it stamped. It assumes it is already inside the rw transaction. This is the
// single per-op body; applyLocal and captureShared both call it so the
// HLC/outbox/meta.hlc logic is never duplicated.
async function writeOp(clock: Clock, op: LocalOp): Promise<string> {
  assertStorable(op.kind, op.set)
  const table = tableFor(op.kind)
  const existing = (await table.get(op.id)) as MirrorRow | undefined
  const hlc = clock.now().toString()
  const base = existing ?? emptyRow(op.kind, op.id)
  const row = {
    ...base,
    ...(op.set ?? {}),
    id: op.id,
    updated_at: hlc,
  } as MirrorRow & { deleted_at: string | null; completed_at?: string | null }
  if (!existing) row.created_at = hlc
  if (op.tombstone) row.deleted_at = hlc
  if (op.restore) row.deleted_at = null
  if (op.complete) row.completed_at = hlc
  const pin = op.pin === true || (op.repin === true && !(await db.items.orderBy('pin_at').last())?.pinned)
  if (pin || op.unpin) {
    ;(row as ItemRow).pin_at = hlc
    ;(row as ItemRow).pinned = pin
  }
  row.live = row.deleted_at ? 0 : 1
  await table.put(row as MirrorRow)
  await upsertOutboxEntry(op.kind, op.id, hlc)
  return hlc
}

// applyLocal runs a group of ops as one transaction. Each op gets its own fresh
// HLC (so a multi-row delete still yields strictly-increasing timestamps); the
// last one is persisted to meta.hlc. The clock is awaited BEFORE the transaction
// opens — awaiting inside a Dexie transaction leaves the zone and aborts it.
export async function applyLocal(ops: LocalOp[]): Promise<void> {
  const clock = await ensureClock()
  await db.transaction('rw', ALL_TABLES(), async () => {
    let lastHlc = ''
    const pinBefore = await pinBeforeBatch(ops)
    for (const op of ops) {
      lastHlc = await writeOp(clock, op)
    }
    // M38's pin sweep, in the same transaction. It writes ONLY a row this
    // batch already wrote: sync is whole-row LWW, so rewriting a row the
    // user did not touch could overwrite another device's offline edit.
    lastHlc = (await sweepPin(clock, ops, pinBefore)) ?? lastHlc
    await db.meta.put({ key: 'hlc', value: lastHlc })
  })
  scheduleSync()
}

// --- M38: the Next pin --------------------------------------------------
//
// Every item row carries a pin MARKER: pin_at, the HLC of its last pin or
// unpin (null if never), and pinned, which of the two it was. The pin is the
// row with the GREATEST pin_at in the whole mirror, if that row is pinned and
// in Next (queries.effectivePinId); otherwise nothing is pinned. A newer
// marker anywhere outranks every older one, so no write ever has to clear an
// old row: pinning B leaves A's old marker in place and A never shows again,
// and an unpin is a newer marker that beats every older pin.
//
// A pin that leaves Next by any edit — completed, deleted, moved to Someday
// or Waiting, given a date, or its project's leadership taken by a sibling —
// is unpinned: the sweep stamps an unpin marker onto a row the batch already
// writes, so the pin can never come back on its own. Undo re-pins explicitly.

// PinBefore — the newest marker's row before the batch, when that marker is
// a pin: its id and whether it was in Next (so the effective pin).
interface PinBefore {
  id: string
  inNext: boolean
}

// pinBeforeBatch — the newest pin marker before this batch, or null when the
// batch writes no item row or the newest marker is not a pin (one index
// read).
async function pinBeforeBatch(ops: LocalOp[]): Promise<PinBefore | null> {
  if (!ops.some((op) => op.kind === 'item')) return null
  const top = await db.items.orderBy('pin_at').last()
  if (!top || !top.pinned) return null
  return { id: top.id, inNext: (await engageTabOf(top)) === 'next' }
}

// sweepPin — after the batch's ops, the newest marker is checked. When it is
// a pin and this batch did not pin it, an unpin marker is stamped if either
//   - it was the effective pin before and is no longer in Next (an edit took
//     it out), or
//   - it was hidden before (outside Next — moved out by a REST call or a
//     pulled edit this sweep never saw, including a pulled edit to a
//     sibling that took its project's lead) and this batch put it back in
//     Next, whether by writing that row or another (completing the sibling
//     that led): leaving Next unpinned it, so it must not return.
// A row this batch pinned (an undo's repin) that did not land in Next is
// unpinned too. The unpin marker goes onto a row this batch wrote: the
// pinned row itself when the batch wrote it, otherwise the batch's first
// item row (a sibling promoted over a project leader, or completed so the
// pinned row leads again). A hidden pin that stays hidden after the batch is
// left alone. Returns the HLC it stamped,
// or null.
async function sweepPin(
  clock: Clock,
  ops: LocalOp[],
  before: PinBefore | null,
): Promise<string | null> {
  const itemOps = ops.filter((op) => op.kind === 'item')
  if (itemOps.length === 0) return null
  const top = await db.items.orderBy('pin_at').last()
  if (!top || !top.pinned) return null
  const wroteTop = itemOps.some((op) => op.id === top.id)
  const inNext = (await engageTabOf(top)) === 'next'
  const pinnedHere = itemOps.some((op) => (op.pin || op.repin) && op.id === top.id)
  const sameTop = before !== null && before.id === top.id
  const leftNext = !inNext && (pinnedHere || (sameTop && before.inNext))
  const cameBack = inNext && !pinnedHere && sameTop && !before.inNext
  if (!leftNext && !cameBack) return null
  const target = wroteTop ? top.id : itemOps[0].id
  return writeOp(clock, { kind: 'item', id: target, unpin: true })
}

// pinItem (M38) pins a task to the top of Engage's Next list. It throws unless
// the task is in Next right now, and writes ONLY this row: its fresh marker is
// the newest, so every older pin loses at read time without being rewritten.
export async function pinItem(id: string): Promise<void> {
  const row = await db.items.get(id)
  if (!row || (await engageTabOf(row)) !== 'next') {
    throw new Error('Only a task in Next can be pinned.')
  }
  await applyLocal([{ kind: 'item', id, pin: true }])
}

// unpinItem (M38) is the user's Unpin. It writes ONLY this row, with an
// unpin marker: being the newest, it beats every older pin, so no older
// stamp can surface. A row that is not the pin writes nothing.
export async function unpinItem(id: string): Promise<void> {
  if ((await effectivePinId()) !== id) return
  await applyLocal([{ kind: 'item', id, unpin: true }])
}

// mutate is the general entry point used by tests and callers that already hold
// the full field set. Returns the row id.
export async function mutate(
  kind: Kind,
  input: Record<string, unknown> & { id?: string },
): Promise<string> {
  const id = typeof input.id === 'string' && input.id ? input.id : uuidv7()
  const set: Record<string, unknown> = { ...input }
  delete set.id
  await applyLocal([{ kind, id, set }])
  return id
}

// captureItem writes a fresh inbox item and returns immediately-usable id. The
// capture path TRUNCATES rather than throws (§3.4) — a throw here deletes the
// user's text, which is the one failure this product exists to prevent — and
// routes any overflow into the item's own note (§3.6). It still throws on a
// blank title: whitespace carries no thought.
export async function captureItem(title: string): Promise<string> {
  const id = uuidv7()
  const { value, overflow } = captureText('title', title, MAX_TITLE_LEN)
  const set: Record<string, unknown> = { title: value, status: 'inbox' }
  if (overflow) set.note = mergeOverflow('', overflow)
  await applyLocal([{ kind: 'item', id, set }])
  return id
}

export interface ShareResult {
  id: string
  deduped: boolean
}

interface LastShare {
  key: string
  id: string
  at: number
}

// captureShared writes an inbox item from a Web Share Target payload. In ONE
// transaction it checks the meta.last_share dedupe window and, if this is a new
// payload, runs the same per-op body applyLocal uses. It is a legitimate second
// entry into the write path — not a second write path: the HLC/outbox/meta.hlc
// logic is writeOp's, shared with applyLocal.
export async function captureShared(f: SharedItemFields): Promise<ShareResult> {
  const clock = await ensureClock()
  let result: ShareResult = { id: '', deduped: false }
  await db.transaction('rw', ALL_TABLES(), async () => {
    const prev = (await db.meta.get('last_share'))?.value as LastShare | undefined
    if (
      prev &&
      prev.key === f.sourceKey &&
      Date.now() - prev.at < 60_000 &&
      (await db.items.get(prev.id))
    ) {
      result = { id: prev.id, deduped: true }
      return
    }
    const id = uuidv7()
    const hlc = await writeOp(clock, {
      kind: 'item',
      id,
      set: { title: f.title, note: f.note, status: 'inbox' },
    })
    await db.meta.put({ key: 'hlc', value: hlc })
    await db.meta.put({
      key: 'last_share',
      value: { key: f.sourceKey, id, at: Date.now() } satisfies LastShare,
    })
    result = { id, deduped: false }
  })
  if (!result.deduped) scheduleSync()
  return result
}

// completeItem funnels through setItemStatus so the recurrence mint (§5.3) can
// never be forgotten by a completion site.
export async function completeItem(
  id: string,
): Promise<{ mintedId: string | null; spawned: SpawnedRef[] }> {
  return setItemStatus(id, 'done')
}

// deleteItem tombstones the item AND every live link on it, and enqueues them
// all, in ONE transaction. The server never cascades — the client does, here.
// It reports exactly what it tombstoned — the item first, then each live link,
// in that order — so undoDelete can restore exactly that set and nothing else.
export async function deleteItem(id: string): Promise<SpawnedRef[]> {
  const refs = await itemDeleteRefs(id)
  await applyLocal(refs.map((r) => ({ kind: r.kind, id: r.id, tombstone: true })))
  return refs
}

// itemDeleteRefs is what deleting one item tombstones: the item, then each of
// its live links. deleteItem and deleteProject (M24) share it, so a project's
// actions are deleted exactly as a single action is.
async function itemDeleteRefs(id: string): Promise<SpawnedRef[]> {
  const links = await db.item_contexts
    .where('item_id')
    .equals(id)
    .filter((l) => l.live === 1)
    .toArray()
  return [
    { kind: 'item', id },
    ...links.map((l) => ({ kind: 'item_context' as const, id: l.id })),
  ]
}

// undoDelete is the forward inverse of deleteItem — a NEW mutation, never a
// rollback: one applyLocal, one op per ref, each with `restore: true` and its
// own fresh HLC. It restores exactly the rows deleteItem tombstoned (the refs it
// returned) and nothing else — never "every link on the item", which would
// resurrect a link the user had removed separately, before the delete.
//
// repinId (M38): the deleted item when it was the pin. Its restore op also
// re-pins it with a fresh marker, since the delete stamped an unpin — unless
// a pin was made since (repin).
export async function undoDelete(refs: SpawnedRef[], repinId?: string | null): Promise<void> {
  await applyLocal(
    refs.map((r) => ({
      kind: r.kind,
      id: r.id,
      restore: true,
      ...(repinId && r.kind === 'item' && r.id === repinId ? { repin: true } : {}),
    })),
  )
}

// ===========================================================================
// M4 entry points. Every one below builds a LocalOp[] and calls applyLocal —
// none re-implements the HLC / outbox / meta.hlc logic (that is writeOp's, and
// writeOp is only ever reached through applyLocal or captureShared).
// ===========================================================================

// mergeOverflow appends a capture path's truncated tail into the row's own
// free-text field (§3.6): after a blank line when the target already has
// content, then bounded to MAX_TEXT_LEN — the one bounded loss M9 accepts.
function mergeOverflow(existing: string, overflow: string): string {
  if (!overflow) return existing
  const merged = existing ? existing + '\n\n' + overflow : overflow
  return truncateRunes(merged, MAX_TEXT_LEN)
}

// statusOp is the shared status-change op. completed_at follows the status,
// matching ItemStore.Update: set for 'done', CLEARED for every other status.
// This fixes the M3 bug where reopening a done item kept its stale timestamp.
function statusOp(
  id: string,
  status: string,
  extra?: Record<string, unknown>,
): LocalOp {
  if (status === 'done') {
    return { kind: 'item', id, set: { ...(extra ?? {}), status }, complete: true }
  }
  return {
    kind: 'item',
    id,
    set: { ...(extra ?? {}), status, completed_at: null },
  }
}

async function assertTransition(id: string, to: string): Promise<ItemRow> {
  const cur = await db.items.get(id)
  if (!cur) throw new Error(`setItemStatus: item ${id} not found`)
  if (!canTransitionTo(cur.status, to)) {
    throw new Error(`illegal status transition: ${cur.status} -> ${to}`)
  }
  return cur
}

// finiteKey is the last-resort guard: a non-finite sort_key on the wire 400s the
// whole POST /api/sync batch and wedges the ENTIRE outbox into permanent
// retry-backoff. renumberProject is the escape hatch — callers renumber and
// recompute rather than ever emitting NaN/Inf.
function finiteKey(n: number): number {
  if (!Number.isFinite(n)) {
    throw new Error(`non-finite sort_key ${n} — refusing to wedge the outbox`)
  }
  return n
}

async function liveProjectItems(projectId: string): Promise<ItemRow[]> {
  return db.items.where('[live+project_id]').equals([1, projectId]).toArray()
}

// orderActions returns a project's live next_action items in actionLess order.
function orderActions(items: ItemRow[]): ItemRow[] {
  return items
    .filter((a) => a.status === 'next_action')
    .slice()
    .sort((a, b) => (actionLess(a, b) ? -1 : actionLess(b, a) ? 1 : 0))
}

// maxProjectSortKey is the largest finite sort_key over a project's live items.
async function maxProjectSortKey(projectId: string): Promise<number> {
  let max = 0
  for (const it of await liveProjectItems(projectId)) {
    if (Number.isFinite(it.sort_key) && it.sort_key > max) max = it.sort_key
  }
  return max
}

// renumberProject rewrites the project's ordered live next_action list to
// 1.0 … N in ONE transaction. The escape hatch when midpoint keys collapse.
async function renumberProject(projectId: string): Promise<void> {
  const ordered = orderActions(await liveProjectItems(projectId))
  if (ordered.length === 0) return
  await applyLocal(
    ordered.map((a, i) => ({
      kind: 'item' as const,
      id: a.id,
      set: { sort_key: i + 1 },
    })),
  )
}

// --- status writes -------------------------------------------------------

// setItemStatus is the ONE completion entry point. When the target is 'done' and
// the row carries a recurrence rule, it also runs mintOps(cur, localToday()) and
// includes those ops in the SAME applyLocal transaction — one write path, one
// transaction. It returns the minted instance id (or null when the soft guard
// suppressed the mint), so the caller that builds an UndoEntry knows whether the
// undo should tombstone anything.
export async function setItemStatus(
  id: string,
  status: string,
): Promise<{ mintedId: string | null; spawned: SpawnedRef[] }> {
  const cur = await assertTransition(id, status)
  const ops: LocalOp[] = [statusOp(id, status)]
  let mintedId: string | null = null
  let spawned: SpawnedRef[] = []
  if (status === 'done') {
    const minted = await mintOps(cur, localToday())
    if (minted) {
      ops.push(...minted.ops)
      mintedId = minted.id
      // Every row the mint created — the minted item AND its re-minted context
      // links — so an undo tombstones all of them. Empty exactly when the soft
      // guard suppressed the mint.
      spawned = minted.ops.map((o) => ({ kind: o.kind, id: o.id }))
    }
  }
  await applyLocal(ops)
  return { mintedId, spawned }
}

interface MintResult {
  id: string
  ops: LocalOp[]
}

// mintOps builds the next-instance ops for a recurring item that is being
// completed. `today` is localToday() — NEVER derived from completed_at, which is
// an HLC (UTC ms) and is off by a day near midnight for anyone not on UTC.
//
// The soft guard: skip the mint when the series already has ANOTHER open
// instance scheduled on or after today (reopen-and-recomplete, completing from
// two screens, or a device that pulled a sibling's instance first — the normal
// case). A stale OVERDUE open instance does NOT block. It cannot catch a true
// simultaneous offline race and does not pretend to.
async function mintOps(
  cur: ItemRow,
  today: string,
): Promise<MintResult | null> {
  if (!cur.rrule || !cur.occurrence_date || !cur.series_id) return null

  const open = await openInstancesOfSeries(cur.series_id, today)
  if (open.some((r) => r.id !== cur.id)) return null

  const rule = parseRule(cur.rrule) // FREQ=… -> calendar, AFTER=… -> completion
  const next = nextOccurrence(rule, cur.occurrence_date, today)
  const nextId = uuidv7() // plain v7, both modes
  const nextDate = dateOf(next)

  const occDate = dateOf(cur.occurrence_date)
  const deferOffset =
    cur.defer_date !== null ? diffDays(occDate, cur.defer_date) : null

  const ops: LocalOp[] = [
    {
      kind: 'item',
      id: nextId,
      set: {
        // Identity for every valid title; self-healing for a legacy row whose
        // stored title predates M9 — without this, assertStorable would turn a
        // completion into a thrown error (E2).
        title: ellipsize(cur.title, MAX_TITLE_LEN),
        note: cur.note,
        project_id: cur.project_id,
        sort_key: cur.sort_key, // NEVER recomputed — keeps the slot
        delegated_to: cur.delegated_to,
        rrule: cur.rrule,
        series_id: cur.series_id,
        status: 'next_action', // always, both modes
        occurrence_date: next,
        // M17: carried VERBATIM, no offset — a duration needs no re-anchoring
        // (contrast the defer_date offset above). The validOccurrenceMinutes
        // guard is the same self-heal ellipsize(cur.title, …) already is:
        // identity for a valid row, null for a legacy/foreign row holding an
        // out-of-range value.
        occurrence_minutes:
          cur.occurrence_minutes !== null && validOccurrenceMinutes(cur.occurrence_minutes)
            ? cur.occurrence_minutes
            : null,
        defer_date: deferOffset === null ? null : addDays(nextDate, -deferOffset),
        source_item_id: cur.id,
        completed_at: null,
      },
    },
  ]

  const links = await db.item_contexts
    .where('[live+item_id]')
    .equals([1, cur.id])
    .toArray()
  for (const l of links) {
    ops.push({
      kind: 'item_context',
      id: uuidv7(),
      set: { item_id: nextId, context_id: l.context_id },
    })
  }

  return { id: nextId, ops }
}

// --- dates & recurrence writes (§5.3) — still ONE write path -------------

// setItemDates validates through the ported parseDate and THROWS before opening
// the transaction — zero mirror writes, zero outbox entries. This mirrors
// finiteKey(): a bad value on the wire is a per-row `invalid` that never clears
// its outbox entry.
export async function setItemDates(
  id: string,
  d: { deferDate?: string | null },
): Promise<void> {
  const set: Record<string, unknown> = {}
  if (d.deferDate !== undefined) {
    if (d.deferDate !== null) parseDate(d.deferDate)
    set.defer_date = d.deferDate
  }
  if (Object.keys(set).length === 0) return
  await applyLocal([{ kind: 'item', id, set }])
}

// WhenValue is the whole "when does this happen" fact — the single control
// that owns it (ui/dates/WhenFields.tsx) reports one of these three shapes.
// A one-off (`once`) is like a repeat in that it uses occurrence_date, but it
// does not repeat: no rrule, no series_id write. occurrenceMinutes (M17) is
// REQUIRED on the two dated shapes — deliberately, not optional — so that
// tsc -b enumerates every construction site the moment it was added; a
// completion-mode anchor never has one (U7), which is why `none` and the
// undated case carry no such field at all.
export type WhenValue =
  | { kind: 'none' }
  | { kind: 'once'; occurrenceDate: string; occurrenceMinutes: number | null }
  | { kind: 'repeat'; rrule: string; occurrenceDate: string; occurrenceMinutes: number | null }

// setWhen is the ONLY entry point that writes occurrence_date or rrule — the
// replacement for setRecurrence, now covering the one-off case too. It
// validates and THROWS before opening the transaction, exactly as
// setRecurrence did. `none` clears rrule, occurrence_date AND
// occurrence_minutes (series_id stays as provenance, matching the existing
// ClearRRule rule) — without clearing the minutes too the client would create
// U8's orphan on every "remove the date" edit; `once` sets the anchor with no
// rule; `repeat` sets rule + anchor and defaults series_id to the item's OWN
// id on first set — the first instance is the series root.
export async function setWhen(id: string, w: WhenValue): Promise<void> {
  const cur = w.kind === 'repeat' ? await db.items.get(id) : undefined
  const set = whenSet(id, w, cur)
  await applyLocal([{ kind: 'item', id, set }])
}

// whenSet validates a WhenValue and returns the item fields it writes — the one
// copy of setWhen's rules, shared with saveItem (M18). It THROWS before
// anything is written. `cur` is read only for a repeat (its series_id);
// validation always runs first, so a malformed rule reports itself ahead of a
// missing item.
function whenSet(
  id: string,
  w: WhenValue,
  cur: ItemRow | undefined,
): Record<string, unknown> {
  if (w.kind === 'none') {
    return { rrule: null, occurrence_date: null, occurrence_minutes: null }
  }
  if (w.kind === 'once') {
    parseDateTime(w.occurrenceDate) // throws on a bare date
    const minutes = checkOccurrenceMinutes(w.occurrenceMinutes)
    return { rrule: null, occurrence_date: w.occurrenceDate, occurrence_minutes: minutes }
  }
  parseRule(w.rrule) // throws on malformed / mixed grammar; canonical-only
  parseDateTime(w.occurrenceDate) // throws on a bare date
  const minutes = checkOccurrenceMinutes(w.occurrenceMinutes)
  if (!cur) throw new Error(`setWhen: item ${id} not found`)
  return {
    rrule: w.rrule,
    series_id: cur.series_id ?? id,
    occurrence_date: w.occurrenceDate,
    occurrence_minutes: minutes,
  }
}

export interface NewTask {
  title: string
  status: 'next_action' | 'waiting_for' | 'someday'
  contextIds?: string[]
  delegatedTo?: string
  when?: WhenValue
  // deferDate (M17, U5) is Next's add-form-only defer field. It REVERSES the
  // pre-M17 "addTask never writes a defer_date" rule: under M14 a defer
  // changes no tab, so setting one at create time is exactly as safe as
  // setting it later.
  deferDate?: string | null
  // note (M20) — the task's description, merged ahead of any title overflow.
  // Bounded (throws past 100 000 scalars), never trimmed (E9).
  note?: string
}

// addTask is the Engage add form's one write: it creates a standalone task
// and its context links in ONE applyLocal transaction. Every validation and
// every read happens BEFORE the transaction opens:
//   1. captureText TRUNCATES an over-long title into the new row's own note
//      (mergeOverflow, §3.6) and throws only on a blank title — the add form
//      is a capture-ish surface, but the AWAIT still happens (§4.4's
//      never-clear-before-the-await rule), so throwing here is safe.
//   2. The status must be one Engage can show. inbox/reference/done/trash
//      have no read side here and throw (M7's standing rule: a write side
//      with no read side loses the row).
//   3. checkDelegatedTo(t.delegatedTo ?? '') throws over 200 scalars; its
//      RETURN value is what gets stored, never the raw input.
//   4. `when`, when present, is validated exactly as setWhen validates it:
//      parseDateTime on the anchor (throws on a bare date), parseRule for a
//      repeat (throws on malformed / mixed grammar), checkOccurrenceMinutes on
//      the end (M17). `series_id` is the NEW item's own id — the first
//      instance is the series root. This is the fourth and last
//      occurrence-date writer, beside mintOps, clarifyToNextAction and
//      setWhen (see mutateExportsNoSetRecurrence).
//   4b. `deferDate` (M17, U5 — Next's add form only) is validated with
//      parseDate before the transaction opens, exactly like every other date
//      here. This REVERSES the pre-M17 rule that addTask never writes one:
//      under M14 a defer changes no tab, so it is exactly as safe to set at
//      create time as it is from an edit.
//   5. Requested contexts are deduped; an id whose context is missing or
//      tombstoned is DROPPED, never thrown — editItem's add-step rule.
// project_id and sort_key are never written: the row is standalone
// (emptyRow's null / 0). No new transaction site, no new stamped clock read,
// meta.hlc write or upsertOutboxEntry call — the existing 1 / 2 / 1 counts
// hold.
export async function addTask(t: NewTask): Promise<string> {
  const id = uuidv7()
  await applyLocal(await taskOps(t, id))
  return id
}

// taskOps is addTask's validation and row-building, shared with createProject
// (M20) so the two can never diverge. It READS (the context rows) and
// VALIDATES, and it throws before returning — so every call must complete
// before the caller's applyLocal opens its transaction. `extra` adds the
// columns a project action carries (project_id, sort_key, source_item_id);
// addTask passes none, so its row stays standalone (emptyRow's null / 0).
async function taskOps(
  t: NewTask,
  id: string,
  extra?: Record<string, unknown>,
): Promise<LocalOp[]> {
  const { value: title, overflow } = captureText('title', t.title, MAX_TITLE_LEN)
  if (t.status !== 'next_action' && t.status !== 'waiting_for' && t.status !== 'someday') {
    throw new Error(`addTask: status ${t.status} has no read side`)
  }
  const delegatedTo = checkDelegatedTo(t.delegatedTo ?? '')

  const set: Record<string, unknown> = {
    ...(extra ?? {}),
    title,
    status: t.status,
    delegated_to: delegatedTo,
  }
  const note = boundOptionalText('note', t.note ?? '')
  if (note || overflow) set.note = mergeOverflow(note, overflow)

  const when = t.when
  if (when && when.kind === 'once') {
    parseDateTime(when.occurrenceDate) // throws on a bare date
    set.occurrence_date = when.occurrenceDate
    set.occurrence_minutes = checkOccurrenceMinutes(when.occurrenceMinutes)
  } else if (when && when.kind === 'repeat') {
    parseRule(when.rrule) // throws on malformed / mixed grammar; canonical-only
    parseDateTime(when.occurrenceDate) // throws on a bare date
    set.rrule = when.rrule
    set.series_id = id // first instance is the series root
    set.occurrence_date = when.occurrenceDate
    set.occurrence_minutes = checkOccurrenceMinutes(when.occurrenceMinutes)
  }
  if (t.deferDate !== undefined) {
    if (t.deferDate !== null) parseDate(t.deferDate) // throws on a malformed date
    set.defer_date = t.deferDate
  }

  const ops: LocalOp[] = [{ kind: 'item', id, set }]
  const ids = [...new Set(t.contextIds ?? [])]
  if (ids.length > 0) {
    const contexts = await db.contexts.bulkGet(ids)
    ids.forEach((cid, i) => {
      const c = contexts[i]
      if (c && c.live === 1) {
        ops.push({
          kind: 'item_context',
          id: uuidv7(),
          set: { item_id: id, context_id: cid },
        })
      }
    })
  }
  return ops
}

// undoComplete is a NEW forward mutation, never a rollback — matching
// undoClarify. It tombstones every id in entry.spawnedIds (the minted instance
// and its links, present ONLY if the mint actually happened), restores
// entry.priorStatus and clears completed_at, all in one transaction.
export async function undoComplete(entry: UndoEntry): Promise<void> {
  const ops: LocalOp[] = entry.spawnedIds.map((s) => ({
    kind: s.kind,
    id: s.id,
    tombstone: true,
  }))
  const src = await db.items.get(entry.sourceId)
  if (src && src.status === 'done' && entry.priorStatus !== 'next_action') {
    ops.push(statusOp(entry.sourceId, 'next_action'))
  }
  // M38: leaving Next stamped an unpin marker, so a row that was the pin is
  // re-pinned with a fresh one on the op that brings it back — unless a pin
  // was made since (repin checks the newest marker at write time).
  ops.push({ ...statusOp(entry.sourceId, entry.priorStatus), ...(entry.wasPinned ? { repin: true } : {}) })
  await applyLocal(ops)
}

// updateItemText is a FIELD EDIT: it THROWS on a blank or over-long title
// (§3.4) — the user is looking at the field with the text still in it, so an
// error they can act on beats silently rewriting what they can see. It stores
// the canonical trimmed title and the VERBATIM note (E9). The guard checks only
// the fields present in the patch, so a note-only edit on a legacy bad-title row
// still succeeds (E17).
export async function updateItemText(
  id: string,
  t: { title?: string; note?: string },
): Promise<void> {
  const checked = checkItemText(t)
  const set: Record<string, unknown> = {}
  if (t.title !== undefined) set.title = checked.title
  if (t.note !== undefined) set.note = checked.note
  if (Object.keys(set).length === 0) return
  await applyLocal([{ kind: 'item', id, set }])
}

// delegated_to is provenance and is NEVER cleared by a later status change. It
// stores what it validated (§3.3): a trailing space or a NEL is trimmed, a BOM
// is kept (the server keeps it too), an over-long value throws with zero writes.
export async function setDelegatedTo(id: string, to: string): Promise<void> {
  const value = checkDelegatedTo(to)
  await applyLocal([{ kind: 'item', id, set: { delegated_to: value } }])
}

// updateItemDetail — the M4 detail fields. Only delegated_to for now (time and
// energy were cut).
export async function updateItemDetail(
  id: string,
  detail: { delegatedTo?: string },
): Promise<void> {
  if (detail.delegatedTo === undefined) return
  const value = checkDelegatedTo(detail.delegatedTo)
  await applyLocal([{ kind: 'item', id, set: { delegated_to: value } }])
}

// attachToProject sets project_id and appends the item at sort_key = maxKey + 1.
// Pass null to detach (project_id cleared, sort_key untouched).
export async function attachToProject(
  itemId: string,
  projectId: string | null,
): Promise<void> {
  if (projectId === null) {
    await applyLocal([{ kind: 'item', id: itemId, set: { project_id: null } }])
    return
  }
  const sortKey = finiteKey((await maxProjectSortKey(projectId)) + 1.0)
  await applyLocal([
    { kind: 'item', id: itemId, set: { project_id: projectId, sort_key: sortKey } },
  ])
}

// --- clarify: single-entity branches (re-status the source in place) ------

export async function clarifyToSomeday(id: string): Promise<void> {
  await setItemStatus(id, 'someday')
}
export async function clarifyToReference(id: string): Promise<void> {
  await setItemStatus(id, 'reference')
}
export async function clarifyToTrash(id: string): Promise<void> {
  await setItemStatus(id, 'trash')
}
// clarifyDoNow is a completion path: it funnels through setItemStatus so a
// recurring item ticked off in Clarify still mints its next instance. It returns
// the minted instance id (or null when the soft guard suppressed the mint) so
// the caller's UndoEntry knows whether undo should tombstone anything.
export async function clarifyDoNow(
  id: string,
): Promise<{ mintedId: string | null; spawned: SpawnedRef[] }> {
  return setItemStatus(id, 'done')
}

// delegateItem is the general "hand this to someone" entry point — used by the
// project row's Waiting for… panel and by Clarify's `w` branch alike. It moves
// the row to waiting_for and records `delegated_to` in ONE transaction. An empty
// `to` is legal (you wait for parts as well as people). `delegated_to` is
// provenance: a later status change never clears it, which is why the panel
// prefills.
export async function delegateItem(id: string, to: string): Promise<void> {
  const value = checkDelegatedTo(to)
  await assertTransition(id, 'waiting_for')
  await applyLocal([statusOp(id, 'waiting_for', { delegated_to: value })])
}

// clarifyDelegate is the clarify-vocabulary alias for delegateItem — one
// implementation, so the two paths can never diverge.
export async function clarifyDelegate(id: string, to: string): Promise<void> {
  await delegateItem(id, to)
}

export interface ClarifyOrganize {
  contextIds?: string[]
  projectId?: string
  // Dates and the When value set in the same transaction as the status
  // change, so a malformed value throws with ZERO writes (§8.1). Validation
  // is up front.
  deferDate?: string | null
  when?: WhenValue
}

export async function clarifyToNextAction(
  id: string,
  organize?: ClarifyOrganize,
): Promise<void> {
  const cur = await assertTransition(id, 'next_action')
  if (organize?.deferDate != null) parseDate(organize.deferDate)
  if (organize?.when && organize.when.kind !== 'none') {
    parseDateTime(organize.when.occurrenceDate) // throws on a bare date, both kinds
    if (organize.when.kind === 'repeat') parseRule(organize.when.rrule)
    checkOccurrenceMinutes(organize.when.occurrenceMinutes)
  }
  const set: Record<string, unknown> = { status: 'next_action', completed_at: null }
  if (organize?.deferDate !== undefined) set.defer_date = organize.deferDate
  if (organize?.when) {
    const w = organize.when
    if (w.kind === 'none') {
      set.rrule = null
      set.occurrence_date = null
      set.occurrence_minutes = null
    } else if (w.kind === 'once') {
      set.rrule = null
      set.occurrence_date = w.occurrenceDate
      set.occurrence_minutes = w.occurrenceMinutes
    } else {
      set.rrule = w.rrule
      set.series_id = cur.series_id ?? id // first instance is the series root
      set.occurrence_date = w.occurrenceDate
      set.occurrence_minutes = w.occurrenceMinutes
    }
  }
  if (organize?.projectId) {
    set.project_id = organize.projectId
    set.sort_key = finiteKey((await maxProjectSortKey(organize.projectId)) + 1.0)
  }
  const ops: LocalOp[] = [{ kind: 'item', id, set }]
  for (const ctx of organize?.contextIds ?? []) {
    const existing = await db.item_contexts
      .where('[item_id+context_id]')
      .equals([id, ctx])
      .filter((l) => l.live === 1)
      .first()
    if (!existing) {
      ops.push({
        kind: 'item_context',
        id: uuidv7(),
        set: { item_id: id, context_id: ctx },
      })
    }
  }
  await applyLocal(ops)
}

// --- clarify: multi-entity branches (spawn, then trash the source) --------

export interface DecomposeChild {
  kind: 'item' | 'project'
  title: string
  status?: string // items only: next_action | waiting_for | someday | reference
  firstAction?: string // projects only, optional
  contextIds?: string[] // items only, optional
}

// clarifyDecompose: ONE applyLocal. Every spawned row carries source_item_id =
// sourceId. A project child with no firstAction lands stalled (badged). The
// source is trashed last.
export async function clarifyDecompose(
  sourceId: string,
  children: DecomposeChild[],
): Promise<string[]> {
  const ops: LocalOp[] = []
  const spawned: string[] = []
  for (const child of children) {
    if (child.kind === 'project') {
      const projectId = uuidv7()
      spawned.push(projectId)
      const pt = captureText('title', child.title, MAX_TITLE_LEN)
      const pset: Record<string, unknown> = {
        title: pt.value,
        status: 'active',
        source_item_id: sourceId,
      }
      if (pt.overflow) pset.outcome = mergeOverflow('', pt.overflow)
      ops.push({ kind: 'project', id: projectId, set: pset })
      if (child.firstAction && !isBlank(child.firstAction)) {
        const firstActionId = uuidv7()
        spawned.push(firstActionId)
        const at = captureText('title', child.firstAction, MAX_TITLE_LEN)
        const aset: Record<string, unknown> = {
          title: at.value,
          status: 'next_action',
          project_id: projectId,
          sort_key: 1.0,
          source_item_id: sourceId,
        }
        if (at.overflow) aset.note = mergeOverflow('', at.overflow)
        ops.push({ kind: 'item', id: firstActionId, set: aset })
      }
    } else {
      const itemId = uuidv7()
      spawned.push(itemId)
      const it = captureText('title', child.title, MAX_TITLE_LEN)
      const iset: Record<string, unknown> = {
        title: it.value,
        status: child.status ?? 'next_action',
        source_item_id: sourceId,
      }
      if (it.overflow) iset.note = mergeOverflow('', it.overflow)
      ops.push({ kind: 'item', id: itemId, set: iset })
      for (const ctx of child.contextIds ?? []) {
        ops.push({
          kind: 'item_context',
          id: uuidv7(),
          set: { item_id: itemId, context_id: ctx },
        })
      }
    }
  }
  ops.push(statusOp(sourceId, 'trash'))
  await applyLocal(ops)
  return spawned
}

export interface SpawnedRef {
  kind: Kind
  id: string
}

export interface UndoEntry {
  sourceId: string
  priorStatus: string
  priorCompletedAt: string | null
  spawnedIds: SpawnedRef[]
  // The items this decision filed as `reference` (Clarify's `r`, or a
  // decompose's reference pieces). gtdd hands those off to Strata, so the
  // Undo expires once they are handed off (src/db/handoff.ts). [] for every
  // other decision.
  referenceIds: string[]
  // M38: the source row was the Next pin when the action was taken, so the
  // undo re-pins it. Absent means false.
  wasPinned?: boolean
}

// undoClarify is a NEW forward transaction, never a rollback: tombstone every
// spawned entity and restore the source to 'inbox'. If the source is currently
// 'done', the restore is TWO ops in one tx (done -> next_action -> inbox), since
// done -> inbox is not a legal transition. The intermediate never reaches the
// wire — the outbox coalesces on [kind+id].
export async function undoClarify(entry: UndoEntry): Promise<void> {
  const ops: LocalOp[] = entry.spawnedIds.map((s) => ({
    kind: s.kind,
    id: s.id,
    tombstone: true,
  }))
  const src = await db.items.get(entry.sourceId)
  if (src && src.status === 'done') {
    ops.push(statusOp(entry.sourceId, 'next_action'))
  }
  ops.push(statusOp(entry.sourceId, 'inbox'))
  await applyLocal(ops)
}

// --- projects -----------------------------------------------------------

// ProjectDraft (M20) is everything the new-project form collects: the
// project's own fields plus an ORDERED list of actions. The form edits
// actions[0] only; the list exists for project templates, whose ordered tasks
// will seed it — the write below already handles any number of them.
export interface ProjectDraft {
  title: string
  outcome: string
  note: string
  actions: NewTask[]
}

// createProject is the one project-creation write (the Projects tab's form
// and Clarify's Project step). ONE applyLocal holds, in order: the project;
// then for every action with a non-blank title, its item (project_id,
// sort_key i + 1 in draft order, so the first action leads) and its context
// links; then, with `sourceItemId`, the inbox source -> trash. Blank actions
// are skipped, which is how a project is created stalled. Every row carries
// source_item_id when there is a source.
//
// It is a capture path for the project title: an over-long one TRUNCATES and
// its overflow lands in the outcome (§3.6). Each action goes through taskOps
// (addTask's own validation), and the note is bounded — all of it BEFORE the
// transaction opens, so a bad date or rule throws with zero writes.
export async function createProject(
  d: ProjectDraft,
  opts?: { sourceItemId?: string },
): Promise<{ projectId: string; spawned: SpawnedRef[] }> {
  const src = opts?.sourceItemId
  const projectId = uuidv7()
  const pt = captureText('title', d.title, MAX_TITLE_LEN)
  const pset: Record<string, unknown> = {
    title: pt.value,
    outcome: mergeOverflow(boundOptionalText('outcome', d.outcome), pt.overflow),
    note: boundOptionalText('note', d.note),
    status: 'active',
  }
  if (src) pset.source_item_id = src
  const ops: LocalOp[] = [{ kind: 'project', id: projectId, set: pset }]

  let key = 0
  for (const a of d.actions) {
    if (isBlank(a.title)) continue
    key++
    const extra: Record<string, unknown> = { project_id: projectId, sort_key: key }
    if (src) extra.source_item_id = src
    ops.push(...(await taskOps(a, uuidv7(), extra)))
  }
  const spawned: SpawnedRef[] = ops.map((o) => ({ kind: o.kind, id: o.id }))
  if (src) ops.push(statusOp(src, 'trash'))
  await applyLocal(ops)
  return { projectId, spawned }
}

// updateProject is a FIELD EDIT: a blank or over-long title THROWS (§3.4). The
// outcome and the note (M20's description) are bounded but never trimmed (E9).
export async function updateProject(
  id: string,
  p: { title?: string; outcome?: string; note?: string; status?: string },
): Promise<void> {
  const checked = checkProjectText(p)
  const set: Record<string, unknown> = {}
  if (p.title !== undefined) set.title = checked.title
  if (p.outcome !== undefined) set.outcome = checked.outcome
  if (p.note !== undefined) set.note = checked.note
  if (p.status !== undefined) set.status = p.status
  if (Object.keys(set).length === 0) return
  await applyLocal([{ kind: 'project', id, set }])
}

// deleteProject cascades client-side (M24: deleting a project deletes its
// actions). One transaction tombstones the project, every LIVE child item,
// whatever its status, and each child's live links, one op each with a fresh
// HLC. Already-tombstoned children are left completely alone. Mirrors
// ProjectStore.SoftDelete. Returns what it tombstoned, project first, then each
// child followed by its links.
export async function deleteProject(id: string): Promise<SpawnedRef[]> {
  const kids = await liveProjectItems(id)
  const refs: SpawnedRef[] = [{ kind: 'project', id }]
  for (const k of kids) refs.push(...(await itemDeleteRefs(k.id)))
  await applyLocal(refs.map((r) => ({ kind: r.kind, id: r.id, tombstone: true })))
  return refs
}

// --- project templates (M23) ----------------------------------------------

// TemplateDraft is everything the template editor collects. Writing it is one
// whole-row op: the template is one last-writer-wins row, so the action list
// is replaced as a unit and never half-merges.
export interface TemplateDraft {
  name: string
  outcome: string
  note: string
  actions: TemplateActionText[]
}

// saveTemplate creates (no id) or replaces (id) a template. It is a field
// edit, not a capture path: a blank or over-long value THROWS, and
// checkTemplate runs before the transaction opens, so a bad draft writes
// nothing. Returns the template id.
export async function saveTemplate(d: TemplateDraft, id?: string): Promise<string> {
  const v = checkTemplate(d)
  const tid = id ?? uuidv7()
  await applyLocal([
    {
      kind: 'project_template',
      id: tid,
      set: { name: v.name, outcome: v.outcome, note: v.note, actions: v.actions },
    },
  ])
  return tid
}

// deleteTemplate tombstones a template. No cascade: a project created from a
// template is a copy and never refers back to it.
export async function deleteTemplate(id: string): Promise<void> {
  await applyLocal([{ kind: 'project_template', id, tombstone: true }])
}

export async function addProjectAction(
  projectId: string,
  title: string,
): Promise<string> {
  const id = uuidv7()
  const sortKey = finiteKey((await maxProjectSortKey(projectId)) + 1.0)
  const { value, overflow } = captureText('title', title, MAX_TITLE_LEN)
  const set: Record<string, unknown> = {
    title: value,
    status: 'next_action',
    project_id: projectId,
    sort_key: sortKey,
  }
  if (overflow) set.note = mergeOverflow('', overflow)
  await applyLocal([{ kind: 'item', id, set }])
  return id
}

// promoteNextAction makes itemId the project's leading next action by writing a
// sort_key below every peer's — ONE row, ONE outbox entry. The incumbent is NOT
// written; it stops leading because the comparator says so.
export async function promoteNextAction(itemId: string): Promise<void> {
  const item = await db.items.get(itemId)
  if (!item) throw new Error(`promoteNextAction: item ${itemId} not found`)
  await assertTransition(itemId, 'next_action')

  const computeKey = async (): Promise<number> => {
    const peers = (
      await liveProjectItems(item.project_id ?? '')
    ).filter((p) => p.status === 'next_action' && p.id !== itemId)
    if (peers.length === 0) {
      return Number.isFinite(item.sort_key) ? item.sort_key : 1
    }
    return Math.min(...peers.map((p) => p.sort_key)) - 1.0
  }

  let newKey = await computeKey()
  if (!Number.isFinite(newKey) && item.project_id) {
    await renumberProject(item.project_id)
    newKey = await computeKey()
  }
  finiteKey(newKey)

  await applyLocal([
    {
      kind: 'item',
      id: itemId,
      set: { status: 'next_action', completed_at: null, sort_key: newKey },
    },
  ])
}

// moveAction nudges itemId one slot up or down among its project's next actions,
// taking the midpoint between the two rows it moves between (neighbour ∓ 1.0 at
// the ends). If the gap collapses below 1e-9 or the midpoint is non-finite,
// renumberProject rewrites the list 1.0 … N in one transaction and the move
// retries once.
export async function moveAction(
  itemId: string,
  dir: 'up' | 'down',
): Promise<void> {
  const projectIdOf = async (): Promise<string> => {
    const it = await db.items.get(itemId)
    if (!it || !it.project_id) {
      throw new Error(`moveAction: item ${itemId} is not in a project`)
    }
    return it.project_id
  }

  const attempt = async (projectId: string): Promise<boolean> => {
    const ordered = orderActions(await liveProjectItems(projectId))
    const idx = ordered.findIndex((a) => a.id === itemId)
    if (idx === -1) return true // not an orderable action
    const dest = dir === 'up' ? idx - 1 : idx + 1
    if (dest < 0 || dest >= ordered.length) return true // already at the end

    let lo: number | undefined
    let hi: number | undefined
    if (dir === 'up') {
      lo = ordered[idx - 2]?.sort_key
      hi = ordered[idx - 1].sort_key
    } else {
      lo = ordered[idx + 1].sort_key
      hi = ordered[idx + 2]?.sort_key
    }

    let newKey: number
    if (lo === undefined) newKey = (hi as number) - 1.0
    else if (hi === undefined) newKey = lo + 1.0
    else newKey = (lo + hi) / 2

    const gap =
      lo !== undefined && hi !== undefined ? Math.abs(hi - lo) : Infinity
    if (!Number.isFinite(newKey) || gap < 1e-9) return false

    await applyLocal([{ kind: 'item', id: itemId, set: { sort_key: newKey } }])
    return true
  }

  const projectId = await projectIdOf()
  if (await attempt(projectId)) return
  await renumberProject(projectId)
  if (await attempt(projectId)) return
  throw new Error('moveAction: no finite sort_key available even after renumber')
}

// --- contexts ---------------------------------------------------------

// createContext and renameContext are FIELD EDITS: a blank or over-long name
// THROWS (§3.4), storing the canonical trimmed value on success.
export async function createContext(name: string): Promise<string> {
  const id = uuidv7()
  await applyLocal([{ kind: 'context', id, set: { name: checkContextName(name) } }])
  return id
}

export async function renameContext(id: string, name: string): Promise<void> {
  await applyLocal([{ kind: 'context', id, set: { name: checkContextName(name) } }])
}

// deleteContext cascades client-side: tombstone the context AND every live
// item_contexts row pointing at it, in ONE transaction. The server never
// cascades on sync.
export async function deleteContext(id: string): Promise<void> {
  const links = await db.item_contexts
    .where('[live+context_id]')
    .equals([1, id])
    .toArray()
  await applyLocal([
    { kind: 'context', id, tombstone: true },
    ...links.map((l) => ({
      kind: 'item_context' as const,
      id: l.id,
      tombstone: true,
    })),
  ])
}

// ===========================================================================
// M11 — editItem: the ONE entry point behind the row Edit panel (Engage and
// the project view). Title, note and contexts are all optional and present
// only when the user actually changed them; contexts carry only the ids the
// user touched — never a replacement set. Save writes CHANGED-ONLY: a
// context-only edit writes link rows only and never touches the item row (so
// it cannot collide with another device's completion), and an untouched title
// and note write no item row at all.
// ===========================================================================

export interface ContextChange {
  add: string[] // link these (a live link already there is left alone)
  remove: string[] // unlink these (EVERY live link for the pair is tombstoned)
}

export interface ItemEdit {
  title?: string
  note?: string
  contexts?: ContextChange
}

// editItem, in order. Every validation and every read happens BEFORE the
// transaction opens (there may be none at all — see step 5).
//   1. Validate the text (checkItemText — throws on a blank/over-long title or
//      an over-long note) and reject an id that appears in both add and
//      remove. Either way: zero writes.
//   2. Throw if the item is missing or tombstoned. Zero writes.
//   3. Item op: keep a present text field only if its canonical value differs
//      from the value stored NOW. If any field remains, emit ONE item op.
//   4. Context ops: tombstone EVERY live link whose context_id is in `remove`
//      (deduped); for `add` (deduped), skip an id already live and drop one
//      whose context is missing or tombstoned, then emit a new link op per
//      remaining id with a fresh uuidv7().
//   5. No ops at all -> return. No ensureClock, no transaction, no
//      scheduleSync (that happens inside applyLocal, which is never reached).
//   6. Otherwise ONE applyLocal: the item op first, then removes, then adds.
//      A context-only edit emits NO item op.
export async function editItem(itemId: string, edit: ItemEdit): Promise<void> {
  const checked = checkItemText({ title: edit.title, note: edit.note })
  const change = checkContextChange('editItem', edit.contexts)

  const cur = await db.items.get(itemId)
  if (!cur || cur.live !== 1) {
    throw new Error(`editItem: item ${itemId} not found`)
  }

  const itemSet: Record<string, unknown> = {}
  if (checked.title !== undefined && checked.title !== cur.title) {
    itemSet.title = checked.title
  }
  if (checked.note !== undefined && checked.note !== cur.note) {
    itemSet.note = checked.note
  }

  const linkOps = await contextOps(itemId, change)

  const ops: LocalOp[] = []
  if (Object.keys(itemSet).length > 0) {
    ops.push({ kind: 'item', id: itemId, set: itemSet })
  }
  ops.push(...linkOps)

  if (ops.length === 0) return
  await applyLocal(ops)
}

interface CheckedContextChange {
  add: Set<string>
  remove: Set<string>
}

// checkContextChange dedupes a ContextChange and rejects an id in both add and
// remove. Pure — it runs before any read. Shared by editItem and saveItem.
function checkContextChange(
  caller: string,
  change: ContextChange | undefined,
): CheckedContextChange {
  const add = new Set(change?.add ?? [])
  const remove = new Set(change?.remove ?? [])
  for (const id of add) {
    if (remove.has(id)) {
      throw new Error(`${caller}: context ${id} is in both add and remove`)
    }
  }
  return { add, remove }
}

// contextOps builds editItem's steps 4: tombstone EVERY live link whose
// context is in `remove`; for `add`, skip an id already live and drop one whose
// context is missing or tombstoned, then link the rest with a fresh uuidv7().
// Removes first, then adds. Reads only — it never writes.
async function contextOps(
  itemId: string,
  change: CheckedContextChange,
): Promise<LocalOp[]> {
  const liveLinks = await db.item_contexts
    .where('[live+item_id]')
    .equals([1, itemId])
    .toArray()

  const removeOps: LocalOp[] = liveLinks
    .filter((l) => change.remove.has(l.context_id))
    .map((l) => ({ kind: 'item_context' as const, id: l.id, tombstone: true }))

  const alreadyLinked = new Set(liveLinks.map((l) => l.context_id))
  const idsToAdd = [...change.add].filter((id) => !alreadyLinked.has(id))
  const addOps: LocalOp[] = []
  if (idsToAdd.length > 0) {
    const contexts = await db.contexts.bulkGet(idsToAdd)
    idsToAdd.forEach((id, i) => {
      const c = contexts[i]
      if (c && c.live === 1) {
        addOps.push({
          kind: 'item_context',
          id: uuidv7(),
          set: { item_id: itemId, context_id: id },
        })
      }
    })
  }
  return [...removeOps, ...addOps]
}

// --- the task editor's one save (M18) ---------------------------------------

// ItemSave is everything the full-screen editor can change. Every field is
// optional; the editor passes only what differs from what it loaded.
export interface ItemSave {
  title?: string
  note?: string
  status?: 'next_action' | 'waiting_for' | 'someday'
  delegatedTo?: string
  projectId?: string | null
  deferDate?: string | null
  when?: WhenValue
  contexts?: ContextChange
  // projectNote (M25) — the description of the project the task is in NOW,
  // edited from the task editor. Written as a project op in the same
  // transaction; a task with no live project rejects it.
  projectNote?: string
}

// saveItem writes an editor's changes in ONE applyLocal — one item op, then the
// context link ops — so a save is never half-applied. It reuses each existing
// entry point's rules rather than restating them:
//   - text: checkItemText (editItem); delegated_to: checkDelegatedTo;
//   - status: canTransitionTo, with statusOp's completed_at: null;
//   - project: attachToProject's append (sort_key = max + 1, finiteKey);
//   - defer: parseDate (setItemDates); when: whenSet (setWhen);
//   - contexts: checkContextChange + contextOps (editItem);
//   - projectNote: checkProjectText (updateProject), one project op on the
//     task's current project, after the item op and before the link ops.
// Every validation and read happens before the transaction; any throw leaves
// zero writes. A field equal to the value stored NOW is dropped (as editItem
// does), and nothing at all to write returns without a transaction.
export async function saveItem(id: string, s: ItemSave): Promise<void> {
  const checked = checkItemText({ title: s.title, note: s.note })
  const delegatedTo =
    s.delegatedTo === undefined ? undefined : checkDelegatedTo(s.delegatedTo)
  if (s.deferDate !== undefined && s.deferDate !== null) parseDate(s.deferDate)
  const change = checkContextChange('saveItem', s.contexts)

  const cur = await db.items.get(id)
  if (!cur || cur.live !== 1) throw new Error(`saveItem: item ${id} not found`)
  if (s.status !== undefined && !canTransitionTo(cur.status, s.status)) {
    throw new Error(`illegal status transition: ${cur.status} -> ${s.status}`)
  }
  const when = s.when === undefined ? {} : whenSet(id, s.when, cur)
  let projectOp: LocalOp | null = null
  if (s.projectNote !== undefined) {
    const note = checkProjectText({ note: s.projectNote }).note!
    const pid = cur.project_id
    const proj = pid ? await db.projects.get(pid) : undefined
    if (!pid || !proj || proj.live !== 1) {
      throw new Error(`saveItem: item ${id} has no live project`)
    }
    if (note !== (proj.note ?? '')) projectOp = { kind: 'project', id: pid, set: { note } }
  }

  const set: Record<string, unknown> = {}
  if (checked.title !== undefined && checked.title !== cur.title) set.title = checked.title
  if (checked.note !== undefined && checked.note !== cur.note) set.note = checked.note
  if (s.status !== undefined && s.status !== cur.status) {
    set.status = s.status
    set.completed_at = null
  }
  if (delegatedTo !== undefined && delegatedTo !== cur.delegated_to) {
    set.delegated_to = delegatedTo
  }
  if (s.projectId !== undefined && s.projectId !== cur.project_id) {
    set.project_id = s.projectId
    if (s.projectId !== null) {
      set.sort_key = finiteKey((await maxProjectSortKey(s.projectId)) + 1.0)
    }
  }
  if (s.deferDate !== undefined && s.deferDate !== cur.defer_date) {
    set.defer_date = s.deferDate
  }
  Object.assign(set, when)

  const ops: LocalOp[] = []
  if (Object.keys(set).length > 0) ops.push({ kind: 'item', id, set })
  if (projectOp) ops.push(projectOp)
  ops.push(...(await contextOps(id, change)))
  if (ops.length === 0) return
  await applyLocal(ops)
}

// linkContext and unlinkContext are one-line wrappers over editItem — one
// implementation of link/unlink, the same precedent as M7's
// clarifyDelegate -> delegateItem. Both are strictly safer than before:
// linkContext on a dead item now throws instead of writing an orphan link,
// and unlinkContext tombstones every live duplicate, not just the first.
export async function linkContext(
  itemId: string,
  contextId: string,
): Promise<void> {
  await editItem(itemId, { contexts: { add: [contextId], remove: [] } })
}

export async function unlinkContext(
  itemId: string,
  contextId: string,
): Promise<void> {
  await editItem(itemId, { contexts: { add: [], remove: [contextId] } })
}
