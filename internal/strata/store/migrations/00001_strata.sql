-- +goose Up
-- Strata's outline (M29): pages and the blocks on them, both synced kinds
-- under whole-row last-writer-wins, plus the server_seq counter and the node
-- id. No CHECK and no REFERENCES anywhere: a bad value is a clean per-row
-- rejection from Go validation, never a constraint error inside Apply's single
-- transaction, and a block whose page or parent is gone is kept and repaired
-- when the tree is drawn, never cascaded away.
--
-- A daily note is an ordinary page whose id is daily-YYYY-MM-DD and whose
-- title is that date: the deterministic id makes two offline devices opening
-- the same day write the same row.
-- +goose StatementBegin
CREATE TABLE counters (
    name  TEXT PRIMARY KEY,
    value INTEGER NOT NULL
) STRICT;
-- +goose StatementEnd
-- +goose StatementBegin
INSERT INTO counters (name, value) VALUES ('server_seq', 0);
-- +goose StatementEnd
-- +goose StatementBegin
CREATE TABLE meta (
    key   TEXT PRIMARY KEY,
    value TEXT NOT NULL
) STRICT;
-- +goose StatementEnd
-- +goose StatementBegin
CREATE TABLE pages (
    id         TEXT PRIMARY KEY,
    title      TEXT NOT NULL,
    created_at TEXT NOT NULL,
    updated_at TEXT NOT NULL,
    deleted_at TEXT,
    server_seq INTEGER NOT NULL
) STRICT;
-- +goose StatementEnd
-- +goose StatementBegin
CREATE INDEX idx_pages_server_seq ON pages (server_seq);
-- +goose StatementEnd
-- +goose StatementBegin
CREATE TABLE blocks (
    id         TEXT PRIMARY KEY,
    page_id    TEXT NOT NULL,
    parent_id  TEXT,
    sort_key   TEXT NOT NULL,
    text       TEXT NOT NULL DEFAULT '',
    collapsed  INTEGER NOT NULL DEFAULT 0,
    created_at TEXT NOT NULL,
    updated_at TEXT NOT NULL,
    deleted_at TEXT,
    server_seq INTEGER NOT NULL
) STRICT;
-- +goose StatementEnd
-- +goose StatementBegin
CREATE INDEX idx_blocks_server_seq ON blocks (server_seq);
-- +goose StatementEnd
-- +goose StatementBegin
CREATE INDEX idx_blocks_page ON blocks (page_id) WHERE deleted_at IS NULL;
-- +goose StatementEnd

-- +goose Down
-- +goose StatementBegin
DROP TABLE blocks;
-- +goose StatementEnd
-- +goose StatementBegin
DROP TABLE pages;
-- +goose StatementEnd
-- +goose StatementBegin
DROP TABLE meta;
-- +goose StatementEnd
-- +goose StatementBegin
DROP TABLE counters;
-- +goose StatementEnd
