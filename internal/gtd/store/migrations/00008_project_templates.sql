-- +goose Up
-- M23: project templates, the fifth synced table. A template is ONE row: its
-- ordered actions live in `actions`, a JSON array kept verbatim as the client
-- pushed it, so the whole template is one last-writer-wins unit and an edit
-- never half-merges across devices.
--
-- No CHECK anywhere, unlike the 00002 tables: a bad value is rejected by
-- domain.ValidateProjectTemplate (validateChange on the sync path), never by a
-- table constraint, so a malformed row is a clean per-row rejection rather
-- than a raw constraint error inside Apply's single transaction. With no
-- length CHECK on `name`, there is no storableText gate to add either.
--
-- No REFERENCES: an action's context ids are soft references (the series_id
-- precedent). The client skips a deleted context when it applies a template.
--
-- A new table touches no existing row, so no server_seq or updated_at moves
-- and no device re-pulls its mirror.
-- +goose StatementBegin
CREATE TABLE project_templates (
    id         TEXT PRIMARY KEY,
    name       TEXT NOT NULL,
    outcome    TEXT NOT NULL DEFAULT '',
    note       TEXT NOT NULL DEFAULT '',
    actions    TEXT NOT NULL DEFAULT '[]',
    created_at TEXT NOT NULL,
    updated_at TEXT NOT NULL,
    deleted_at TEXT,
    server_seq INTEGER NOT NULL
) STRICT;
-- +goose StatementEnd

-- +goose StatementBegin
CREATE INDEX idx_project_templates_server_seq ON project_templates (server_seq);
-- +goose StatementEnd

-- +goose Down
-- Drops the templates with the table. Nothing references project_templates,
-- so no FK action fires and no other table loses a row.
-- +goose StatementBegin
DROP INDEX idx_project_templates_server_seq;
-- +goose StatementEnd
-- +goose StatementBegin
DROP TABLE project_templates;
-- +goose StatementEnd
