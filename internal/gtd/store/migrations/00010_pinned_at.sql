-- +goose Up
-- M38: the HLC stamped when an item was pinned to the top of Next, or NULL.
-- One ADD COLUMN, in 00006's style: nullable, no default, no CHECK, no index,
-- no data change. A malformed value is a per-row rejection in validateChange
-- (and a 422 on the REST path), never a table constraint, so it can never be
-- a raw SQLite error inside Apply's single transaction. Every existing row
-- gets NULL and keeps its server_seq and updated_at, so no device re-pulls.
-- The server does not enforce "one pin": the client resolves it at read time.
-- +goose StatementBegin
ALTER TABLE items ADD COLUMN pinned_at TEXT;
-- +goose StatementEnd

-- +goose Down
-- +goose StatementBegin
ALTER TABLE items DROP COLUMN pinned_at;
-- +goose StatementEnd
