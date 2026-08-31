// Wire types — the JSON shapes exchanged with GET/POST /api/sync. They mirror
// the Go DTOs in internal/api/sync.go field-for-field (snake_case, nullable
// fields as `T | null`, never absent). The client never has to distinguish
// absent from null.

export type Kind = 'item' | 'project' | 'context' | 'item_context'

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
  created_at: string
  updated_at: string
  deleted_at: string | null
  server_seq: number
}

export interface WireProject {
  id: string
  title: string
  outcome: string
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

export type WireRow = WireItem | WireProject | WireContext | WireItemContext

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
