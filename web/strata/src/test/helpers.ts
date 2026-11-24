import { vi } from 'vitest'
import { setMeta } from '../db/meta'
import type { ChangeEnvelope, GetSyncResponse, PostSyncRequest, PostSyncResponse } from '../sync/types'

export async function signIn(): Promise<void> {
  await setMeta('token', 'tok')
  await setMeta('auth_state', 'active')
}

export interface FetchLog {
  method: string
  url: string
  body: PostSyncRequest | null
}

type Handler = (l: FetchLog) => Response

export function jsonResponse(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), { status, headers: { 'Content-Type': 'application/json' } })
}

export const serverHlc = '019B76DAA800-0000-00000000000000AA'

// installFetch stubs global fetch with per-method handlers and records calls.
export function installFetch(handlers: { GET?: Handler; POST?: Handler }): FetchLog[] {
  const log: FetchLog[] = []
  vi.stubGlobal('fetch', async (url: string, init?: RequestInit) => {
    const method = init?.method ?? 'GET'
    const l: FetchLog = { method, url, body: init?.body ? (JSON.parse(String(init.body)) as PostSyncRequest) : null }
    log.push(l)
    const h = method === 'POST' ? handlers.POST : handlers.GET
    if (!h) throw new Error(`unexpected ${method} ${url}`)
    return h(l)
  })
  return log
}

// echoApplied answers a push by applying every row as-is, with server_seq.
export function echoApplied(req: PostSyncRequest, firstSeq = 1): PostSyncResponse {
  return {
    applied: req.changes.map((c: ChangeEnvelope, i) => ({ kind: c.kind, row: { ...c.row, server_seq: firstSeq + i } })),
    rejected: [],
    server_hlc: serverHlc,
  }
}

export function pullPage(changes: ChangeEnvelope[], cursor: number, extra: Partial<GetSyncResponse> = {}): GetSyncResponse {
  return { changes, cursor, has_more: false, reset: false, server_hlc: serverHlc, ...extra }
}
