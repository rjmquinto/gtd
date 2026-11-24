-- +goose Up
-- One ADD COLUMN: a project's description (M20), distinct from its short
-- outcome. No index, no CHECK — a bad value is rejected by
-- domain.ValidateProject (validateChange on the sync path, internal/api on
-- the REST path), never by a table constraint, so a malformed row is a clean
-- per-row rejection rather than a raw constraint error inside Apply's single
-- transaction. NOT NULL DEFAULT '' matches items.note; existing rows get ''
-- with server_seq and updated_at untouched, so no device re-pulls its mirror.
-- +goose StatementBegin
ALTER TABLE projects ADD COLUMN note TEXT NOT NULL DEFAULT '';
-- +goose StatementEnd

-- +goose Down
-- +goose StatementBegin
ALTER TABLE projects DROP COLUMN note;
-- +goose StatementEnd
