-- +goose Up
-- +goose StatementBegin
ALTER TABLE items ADD COLUMN defer_date TEXT;       -- YYYY-MM-DD, local day
-- +goose StatementEnd
-- +goose StatementBegin
ALTER TABLE items ADD COLUMN due_date TEXT;         -- YYYY-MM-DD, local day
-- +goose StatementEnd
-- +goose StatementBegin
ALTER TABLE items ADD COLUMN rrule TEXT;            -- canonical; FREQ=… (mode 1) or AFTER=… (mode 2)
-- +goose StatementEnd
-- +goose StatementBegin
ALTER TABLE items ADD COLUMN series_id TEXT;        -- UUIDv7 of the series root; NOT a foreign key
-- +goose StatementEnd
-- +goose StatementBegin
ALTER TABLE items ADD COLUMN occurrence_date TEXT;  -- YYYY-MM-DDTHH:MM, local wall time
-- +goose StatementEnd

-- No index, no CHECK, no table rebuild. domain.ValidateItemDates is the
-- enforcement (validateChange on the sync path, ../api on REST). Because there
-- is no index over any of these columns, the Down below has NO ordering
-- constraint — unlike 00003, whose partial index had to be dropped first.
-- ADD COLUMN with an implicit NULL default leaves server_seq and updated_at
-- untouched on every existing row, so a device never re-pulls its mirror.

-- +goose Down
-- +goose StatementBegin
ALTER TABLE items DROP COLUMN occurrence_date;
-- +goose StatementEnd
-- +goose StatementBegin
ALTER TABLE items DROP COLUMN series_id;
-- +goose StatementEnd
-- +goose StatementBegin
ALTER TABLE items DROP COLUMN rrule;
-- +goose StatementEnd
-- +goose StatementBegin
ALTER TABLE items DROP COLUMN due_date;
-- +goose StatementEnd
-- +goose StatementBegin
ALTER TABLE items DROP COLUMN defer_date;
-- +goose StatementEnd
