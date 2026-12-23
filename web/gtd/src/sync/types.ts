// Wire types — the JSON shapes exchanged with GET/POST /api/sync. They mirror
// the Go DTOs in internal/api/sync.go field-for-field (snake_case, nullable
// fields as `T | null`, never absent). The client never has to distinguish
// absent from null.

export type Kind = 'item' | 'project' | 'context' | 'item_context' | 'project_template'

export interface WireItem {
  id: string
  title: string
  note: string
  status: string
  project_id: string | null
  delegated_to: string
  sort_key: number
  source_item_id: string | null
  completed_at: string | null
  // M5/M10 scheduling fields. Always explicit keys, `null` when unset — never
  // omitted — so the client never distinguishes absent from null.
  defer_date: string | null // YYYY-MM-DD
  rrule: string | null // FREQ=… (mode 1) or AFTER=… (mode 2)
  series_id: string | null
  occurrence_date: string | null // YYYY-MM-DDTHH:MM, local wall time
  // M17: the occurrence's length in whole minutes, 1..1439; null means no
  // end. Always an explicit key, never absent.
  occurrence_minutes: number | null
  // M38: the pin marker — the HLC of the task's last pin or unpin (null if
  // never) and which it was. Always explicit keys, never absent.
  pin_at: string | null
  pinned: boolean
  created_at: string
  updated_at: string
  deleted_at: string | null
  server_seq: number
}

export interface WireProject {
  id: string
  title: string
  outcome: string
  note: string // M20: the project description
  status: string
  source_item_id: string | null
  completed_at: string | null
  created_at: string
  updated_at: string
  deleted_at: string | null
  server_seq: number
}

export interface WireContext {
  id: string
  name: string
  created_at: string
  updated_at: string
  deleted_at: string | null
  server_seq: number
}

export interface WireItemContext {
  id: string
  item_id: string
  context_id: string
  created_at: string
  updated_at: string
  deleted_at: string | null
  server_seq: number
}

// M23: one action in a project template. Titles, kinds and contexts only —
// no dates. context_ids are soft references (a deleted context is skipped
// when the template is applied).
export interface WireTemplateAction {
  title: string
  status: 'next_action' | 'waiting_for'
  delegated_to: string
  context_ids: string[]
}

// M23: a project template. `actions` is a real JSON array on the wire, in
// order; the whole template is one last-writer-wins row.
export interface WireProjectTemplate {
  id: string
  name: string
  outcome: string
  note: string
  actions: WireTemplateAction[]
  created_at: string
  updated_at: string
  deleted_at: string | null
  server_seq: number
}

export type WireRow =
  | WireItem
  | WireProject
  | WireContext
  | WireItemContext
  | WireProjectTemplate

export interface ChangeEnvelope {
  kind: Kind
  row: WireRow
}

export interface GetSyncResponse {
  changes: ChangeEnvelope[]
  cursor: number
  has_more: boolean
  reset: boolean
  server_hlc: string
}

export type RejectionReason =
  | 'stale'
  | 'duplicate'
  | 'invalid'
  | 'missing_parent'
  | 'clock_drift'

export interface Rejection {
  kind: Kind
  id: string
  reason: RejectionReason
  row: WireRow | null
}

export interface PostSyncRequest {
  changes: ChangeEnvelope[]
}

export interface PostSyncResponse {
  applied: ChangeEnvelope[]
  rejected: Rejection[]
  server_hlc: string
}
