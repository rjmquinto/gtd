-- +goose Up
-- M26: the notes hand-off ledger. SERVER-ONLY and UNSYNCED, on the same terms
-- as `account` and `tokens`: no server_seq, no updated_at, never in the change
-- feed, never pushed or pulled. One row per reference item the exporter
-- (internal/notes) has started or finished writing into the notes inbox.
--
--   path         the file name inside GTD_NOTES_INBOX, relative
--   exported_hlc the item's updated_at the file was rendered from; the
--                tombstone happens only while the item still carries it
--   sha256       hex digest of the bytes written, so a pending file the user
--                has since edited is never overwritten
--   state        pending (file may be on disk, item not yet tombstoned),
--                done (tombstoned), abandoned (the item stopped being a live
--                reference before it was tombstoned; its file is left alone)
--
-- A new table touches no synced row, so no server_seq or updated_at moves and
-- no device re-pulls its mirror.
-- +goose StatementBegin
CREATE TABLE note_exports (
    item_id      TEXT PRIMARY KEY,
    path         TEXT NOT NULL,
    exported_hlc TEXT NOT NULL,
    sha256       TEXT NOT NULL,
    state        TEXT NOT NULL CHECK (state IN ('pending', 'done', 'abandoned')),
    created_at   TEXT NOT NULL
) STRICT;
-- +goose StatementEnd

-- +goose Down
-- +goose StatementBegin
DROP TABLE note_exports;
-- +goose StatementEnd
