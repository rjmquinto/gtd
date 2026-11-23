// The client's own version, baked in at build time from the repository's
// ./VERSION (the release source of truth). It is the version of the bundle
// this tab is running, not the server's — after a deploy, a client still on
// the old service worker keeps showing the old number until it updates.
import raw from '../../../VERSION?raw'

export const APP_VERSION = raw.trim()
