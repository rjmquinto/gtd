-- +goose Up
-- The shared credentials database (M28): one account and its per-device
-- tokens, used by every app in the repo. The account and tokens DDL and index
-- are VERBATIM from gtd's migration 00002, so ImportLegacy can copy a
-- pre-1.22 gtd.db row for row.
-- +goose StatementBegin
CREATE TABLE account (
    id            INTEGER PRIMARY KEY CHECK (id = 1),
    username      TEXT NOT NULL,
    password_hash TEXT NOT NULL,
    created_at    TEXT NOT NULL
) STRICT;
-- +goose StatementEnd

-- +goose StatementBegin
CREATE TABLE tokens (
    id           TEXT PRIMARY KEY,
    token_hash   TEXT NOT NULL UNIQUE,
    device_name  TEXT NOT NULL DEFAULT '',
    created_at   TEXT NOT NULL,
    last_used_at TEXT,
    revoked_at   TEXT
) STRICT;
-- +goose StatementEnd

-- +goose StatementBegin
CREATE INDEX idx_tokens_token_hash ON tokens (token_hash);
-- +goose StatementEnd

-- meta records one-off facts about this database (legacy_import).
-- +goose StatementBegin
CREATE TABLE meta (
    key   TEXT PRIMARY KEY,
    value TEXT NOT NULL
) STRICT;
-- +goose StatementEnd

-- +goose Down
-- +goose StatementBegin
DROP TABLE meta;
-- +goose StatementEnd
-- +goose StatementBegin
DROP TABLE tokens;
-- +goose StatementEnd
-- +goose StatementBegin
DROP TABLE account;
-- +goose StatementEnd
