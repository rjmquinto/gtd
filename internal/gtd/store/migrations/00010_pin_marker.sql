-- +goose Up
-- M38: the Next pin as a stamped marker on items. pin_at is the HLC of the
-- row's last pin OR unpin, or NULL if it was never pinned; pinned says which
-- (1 = pinned, 0 = unpinned). The client's rule: the row with the greatest
-- pin_at is the pin if pinned = 1 and it is in Next, else nothing is pinned.
-- So a newer marker outranks every older one and no row is ever rewritten to
-- clear one. Two ADD COLUMNs in 00006's style: no index, no CHECK, no data
-- change. A malformed pair is a per-row rejection in validateChange (and a
-- 422 on REST), never a table constraint. Every existing row gets NULL / 0
-- and keeps its server_seq and updated_at, so no device re-pulls.
-- +goose StatementBegin
ALTER TABLE items ADD COLUMN pin_at TEXT;
-- +goose StatementEnd
-- +goose StatementBegin
ALTER TABLE items ADD COLUMN pinned INTEGER NOT NULL DEFAULT 0;
-- +goose StatementEnd

-- +goose Down
-- +goose StatementBegin
ALTER TABLE items DROP COLUMN pinned;
-- +goose StatementEnd
-- +goose StatementBegin
ALTER TABLE items DROP COLUMN pin_at;
-- +goose StatementEnd
