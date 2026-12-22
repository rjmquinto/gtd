import { vi } from 'vitest'
import { HLC } from '../sync/hlc'
import { setMeta } from '../db/meta'
import { uuidv7 } from '../db/mutate'
import type {
  ChangeEnvelope,
  GetSyncResponse,
  PostSyncResponse,
  WireItem,
} from '../sync/types'

export const NODE_A = 'AAAAAAAAAAAAAAAA'
export const NODE_B = 'BBBBBBBBBBBBBBBB'

// A server_hlc value near "now" — absorbing it never trips the drift guard.
export function serverHlc(logical = 7): string {
  return new HLC(Date.now(), logical, 'FFFFFFFFFFFFFFFF').toString()
}

export function jsonResponse(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { 'Content-Type': 'application/json' },
  })
}

export async function signIn(token = 'test-token'): Promise<void> {
  await setMeta('token', token)
  await setMeta('auth_state', 'active')
}

export function wireItem(over: Partial<WireItem> = {}): WireItem {
  const ua = over.updated_at ?? new HLC(1_700_000_000_000, 0, NODE_A).toString()
  return {
    id: over.id ?? uuidv7(),
    title: 'server',
    note: '',
    status: 'inbox',
    project_id: null,
    delegated_to: '',
    sort_key: 0,
    source_item_id: null,
    completed_at: null,
    defer_date: null,
    rrule: null,
    series_id: null,
    occurrence_date: null,
    occurrence_minutes: null,
    pin_at: null,
    pinned: false,
    created_at: ua,
    updated_at: ua,
    deleted_at: null,
    server_seq: 0,
    ...over,
  }
}

export function emptyPull(cursor = 0): GetSyncResponse {
  return {
    changes: [],
    cursor,
    has_more: false,
    reset: false,
    server_hlc: serverHlc(),
  }
}

export function pullPage(
  changes: ChangeEnvelope[],
  cursor: number,
  hasMore = false,
): GetSyncResponse {
  return { changes, cursor, has_more: hasMore, reset: false, server_hlc: serverHlc() }
}

// echoApplied builds a POST response that accepts every pushed row, assigning a
// fresh server_seq starting at seqStart.
export function echoApplied(reqBody: string, seqStart = 1000): PostSyncResponse {
  const req = JSON.parse(reqBody) as { changes: ChangeEnvelope[] }
  return {
    applied: req.changes.map((c, i) => ({
      kind: c.kind,
      row: { ...c.row, server_seq: seqStart + i },
    })),
    rejected: [],
    server_hlc: serverHlc(),
  }
}

export interface FetchLog {
  url: string
  method: string
  body: string | undefined
}

// installFetch stubs global fetch with a router keyed by method. Each handler
// gets the request URL and parsed init. Returns the call log.
export function installFetch(handlers: {
  POST?: (log: FetchLog) => Response | Promise<Response>
  GET?: (log: FetchLog, since: number) => Response | Promise<Response>
}): FetchLog[] {
  const log: FetchLog[] = []
  const mock = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = String(input)
    const method = (init?.method ?? 'GET').toUpperCase()
    const body = typeof init?.body === 'string' ? init.body : undefined
    const entry: FetchLog = { url, method, body }
    log.push(entry)
    if (method === 'POST') {
      if (!handlers.POST) throw new Error('unexpected POST')
      return handlers.POST(entry)
    }
    const since = Number(new URL(url, 'http://x').searchParams.get('since') ?? 0)
    if (!handlers.GET) throw new Error('unexpected GET')
    return handlers.GET(entry, since)
  })
  vi.stubGlobal('fetch', mock)
  return log
}
