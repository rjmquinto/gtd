-- +goose Up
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
CREATE TABLE projects (
    id           TEXT PRIMARY KEY,
    title        TEXT NOT NULL CHECK (length(title) BETWEEN 1 AND 500),
    outcome      TEXT NOT NULL DEFAULT '',
    status       TEXT NOT NULL DEFAULT 'active'
                 CHECK (status IN ('active', 'someday', 'done', 'dropped')),
    completed_at TEXT,
    created_at   TEXT NOT NULL,
    updated_at   TEXT NOT NULL,
    deleted_at   TEXT,
    server_seq   INTEGER NOT NULL
) STRICT;
-- +goose StatementEnd

-- +goose StatementBegin
CREATE INDEX idx_projects_status ON projects (status) WHERE deleted_at IS NULL;
-- +goose StatementEnd
-- +goose StatementBegin
CREATE INDEX idx_projects_server_seq ON projects (server_seq);
-- +goose StatementEnd

-- +goose StatementBegin
CREATE TABLE items (
    id           TEXT PRIMARY KEY,
    title        TEXT NOT NULL CHECK (length(title) BETWEEN 1 AND 500),
    note         TEXT NOT NULL DEFAULT '',
    status       TEXT NOT NULL DEFAULT 'inbox'
                 CHECK (status IN ('inbox', 'next_action', 'waiting_for',
                                   'someday', 'reference', 'done', 'trash')),
    project_id   TEXT REFERENCES projects (id) ON DELETE SET NULL,
    completed_at TEXT,
    created_at   TEXT NOT NULL,
    updated_at   TEXT NOT NULL,
    deleted_at   TEXT,
    server_seq   INTEGER NOT NULL
) STRICT;
-- +goose StatementEnd

-- +goose StatementBegin
CREATE INDEX idx_items_status ON items (status) WHERE deleted_at IS NULL;
-- +goose StatementEnd
-- +goose StatementBegin
CREATE INDEX idx_items_project_id ON items (project_id) WHERE deleted_at IS NULL;
-- +goose StatementEnd
-- +goose StatementBegin
CREATE INDEX idx_items_server_seq ON items (server_seq);
-- +goose StatementEnd

-- +goose StatementBegin
CREATE TABLE contexts (
    id         TEXT PRIMARY KEY,
    name       TEXT NOT NULL CHECK (length(name) BETWEEN 1 AND 100),
    created_at TEXT NOT NULL,
    updated_at TEXT NOT NULL,
    deleted_at TEXT,
    server_seq INTEGER NOT NULL
) STRICT;
-- +goose StatementEnd

-- +goose StatementBegin
CREATE UNIQUE INDEX idx_contexts_name_ci ON contexts (lower(name)) WHERE deleted_at IS NULL;
-- +goose StatementEnd
-- +goose StatementBegin
CREATE INDEX idx_contexts_server_seq ON contexts (server_seq);
-- +goose StatementEnd

-- +goose StatementBegin
CREATE TABLE item_contexts (
    id         TEXT PRIMARY KEY,
    item_id    TEXT NOT NULL REFERENCES items (id) ON DELETE CASCADE,
    context_id TEXT NOT NULL REFERENCES contexts (id) ON DELETE CASCADE,
    created_at TEXT NOT NULL,
    updated_at TEXT NOT NULL,
    deleted_at TEXT,
    server_seq INTEGER NOT NULL
) STRICT;
-- +goose StatementEnd

-- +goose StatementBegin
CREATE UNIQUE INDEX idx_item_contexts_pair ON item_contexts (item_id, context_id) WHERE deleted_at IS NULL;
-- +goose StatementEnd
-- +goose StatementBegin
CREATE INDEX idx_item_contexts_item ON item_contexts (item_id) WHERE deleted_at IS NULL;
-- +goose StatementEnd
-- +goose StatementBegin
CREATE INDEX idx_item_contexts_server_seq ON item_contexts (server_seq);
-- +goose StatementEnd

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

-- +goose Down
-- +goose StatementBegin
DROP TABLE tokens;
-- +goose StatementEnd
-- +goose StatementBegin
DROP TABLE account;
-- +goose StatementEnd
-- +goose StatementBegin
DROP TABLE item_contexts;
-- +goose StatementEnd
-- +goose StatementBegin
DROP TABLE contexts;
-- +goose StatementEnd
-- +goose StatementBegin
DROP TABLE items;
-- +goose StatementEnd
-- +goose StatementBegin
DROP TABLE projects;
-- +goose StatementEnd
-- +goose StatementBegin
DROP TABLE counters;
-- +goose StatementEnd
