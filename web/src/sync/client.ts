// Thin fetch wrapper for the two /api/sync endpoints: attaches the bearer token
// and classifies transport outcomes into typed errors the loop can branch on.

import { getMeta } from '../db/meta'
import type { GetSyncResponse, PostSyncRequest, PostSyncResponse } from './types'

export class AuthError extends Error {
  constructor() {
    super('unauthorized')
    this.name = 'AuthError'
  }
}

// HttpError covers 5xx, 413 and any other non-2xx that is not 401.
export class HttpError extends Error {
  readonly status: number
  constructor(status: number) {
    super(`http ${status}`)
    this.name = 'HttpError'
    this.status = status
  }
}

async function authHeaders(): Promise<Record<string, string>> {
  const token = await getMeta<string>('token')
  return token ? { Authorization: `Bearer ${token}` } : {}
}

function classify(status: number): void {
  if (status === 401) throw new AuthError()
  throw new HttpError(status)
}

export async function pull(since: number): Promise<GetSyncResponse> {
  const res = await fetch(`/api/sync?since=${since}`, {
    method: 'GET',
    headers: { ...(await authHeaders()) },
  })
  if (!res.ok) classify(res.status)
  return (await res.json()) as GetSyncResponse
}

export async function push(body: PostSyncRequest): Promise<PostSyncResponse> {
  const res = await fetch('/api/sync', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', ...(await authHeaders()) },
    body: JSON.stringify(body),
  })
  if (!res.ok) classify(res.status)
  return (await res.json()) as PostSyncResponse
}
