-- +goose Up
-- One ADD COLUMN. No index, no CHECK, no data change — a bad value is
-- rejected by domain.ValidateItemDates (via validateChange on the sync path
-- and via internal/api on the REST path), never by a table constraint, so a
-- malformed row is a clean per-row rejection rather than a raw SQLite
-- constraint error inside Apply's single transaction (a 500 that would roll
-- back the whole batch). Nullable, no default, so every existing row gets
-- NULL and no device re-pulls its mirror.
-- +goose StatementBegin
ALTER TABLE items ADD COLUMN occurrence_minutes INTEGER;
-- +goose StatementEnd

-- +goose Down
-- +goose StatementBegin
ALTER TABLE items DROP COLUMN occurrence_minutes;
-- +goose StatementEnd
