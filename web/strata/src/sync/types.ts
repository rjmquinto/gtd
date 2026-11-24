// Wire types for Strata's GET/POST /api/sync — the same shape as gtd's, with
// two kinds. internal/strata/store/model.go is the Go side.

export type Kind = 'page' | 'block'

export interface WirePage {
  id: string
  title: string
  created_at: string
  updated_at: string
  deleted_at: string | null
  server_seq: number
}

export interface WireBlock {
  id: string
  page_id: string
  parent_id: string | null
  sort_key: string // base-62 fractional index (domain/sortKey.ts)
  text: string
  collapsed: 0 | 1
  created_at: string
  updated_at: string
  deleted_at: string | null
  server_seq: number
}

export type WireRow = WirePage | WireBlock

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

export type RejectionReason = 'stale' | 'duplicate' | 'invalid' | 'clock_drift'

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
