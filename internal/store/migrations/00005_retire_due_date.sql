-- +goose Up
-- Migrates, then drops. Every existing due_date is carried into
-- occurrence_date at T00:00 BEFORE the column goes, because the column drop
-- is what makes the values unrecoverable from this database — see the Down
-- comment below. Self-neutralising when nothing matches: an empty temp table,
-- an UPDATE ... WHERE id IN (...) touching nothing, and a counter statement
-- that is `max(value, ...)`, a no-op when no row was migrated.

-- +goose StatementBegin
-- Stage the row set with its ordinal. A TEMP TABLE, not a CTE: a CTE may be
-- re-evaluated mid-UPDATE, at which point already-updated rows no longer
-- match the predicate and every remaining ordinal shifts. Materialising first
-- removes the question. (SetMaxOpenConns(1) keeps this on the one connection
-- goose is using.)
CREATE TEMP TABLE m10_due AS
SELECT id, row_number() OVER (ORDER BY id) AS n
FROM items
WHERE due_date IS NOT NULL AND occurrence_date IS NULL;
-- +goose StatementEnd

-- +goose StatementBegin
-- Carry the value across and give each migrated row its own server_seq from a
-- block reserved above the counter. updated_at, created_at, deleted_at and
-- status are deliberately NOT in this SET list: a migration cannot mint an
-- HLC (HLCs come from the process Clock, not SQL), and bumping updated_at
-- would make the migration win last-writer-wins against a concurrent offline
-- edit, whose whole-row UPDATE would then silently lose that edit. This is
-- the single most important line in the file.
UPDATE items
SET occurrence_date = due_date || 'T00:00',
    server_seq = (SELECT value FROM counters WHERE name = 'server_seq')
      + (SELECT n FROM m10_due WHERE m10_due.id = items.id)
WHERE id IN (SELECT id FROM m10_due);
-- +goose StatementEnd

-- +goose StatementBegin
-- Raise the counter past the reserved block. Written as max() so it is
-- self-correcting and a no-op when nothing was migrated.
UPDATE counters
SET value = max(value, (SELECT COALESCE(MAX(server_seq), 0) FROM items))
WHERE name = 'server_seq';
-- +goose StatementEnd

-- +goose StatementBegin
DROP TABLE m10_due;
-- +goose StatementEnd

-- +goose StatementBegin
ALTER TABLE items DROP COLUMN due_date;
-- +goose StatementEnd

-- +goose Down
-- Restores the column's SHAPE only, all NULL. The values are NOT recoverable
-- from this database: they were merged into occurrence_date by the Up above,
-- and this Down cannot tell a migrated occurrence_date from one the user
-- typed, so it does not attempt to separate them back out. The only recovery
-- for the values themselves is a file restore from a backup taken before this
-- migration ran. One statement, no index over it, so — as with 00004 — there
-- is no ordering constraint to state. Down-then-Up is stable: the second Up
-- matches zero rows, because occurrence_date is no longer NULL on those rows.
-- +goose StatementBegin
ALTER TABLE items ADD COLUMN due_date TEXT;
-- +goose StatementEnd
