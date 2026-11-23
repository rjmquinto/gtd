-- +goose Up
-- +goose StatementBegin
ALTER TABLE items ADD COLUMN delegated_to TEXT NOT NULL DEFAULT '';
-- +goose StatementEnd
-- +goose StatementBegin
ALTER TABLE items ADD COLUMN sort_key REAL NOT NULL DEFAULT 0.0;
-- +goose StatementEnd
-- +goose StatementBegin
ALTER TABLE items ADD COLUMN source_item_id TEXT;
-- +goose StatementEnd
-- +goose StatementBegin
ALTER TABLE projects ADD COLUMN source_item_id TEXT;
-- +goose StatementEnd
-- +goose StatementBegin
CREATE INDEX idx_items_project_next ON items (project_id, sort_key)
  WHERE deleted_at IS NULL AND status = 'next_action';
-- +goose StatementEnd

-- +goose Down
-- +goose StatementBegin
DROP INDEX idx_items_project_next;
-- +goose StatementEnd
-- +goose StatementBegin
ALTER TABLE projects DROP COLUMN source_item_id;
-- +goose StatementEnd
-- +goose StatementBegin
ALTER TABLE items DROP COLUMN source_item_id;
-- +goose StatementEnd
-- +goose StatementBegin
ALTER TABLE items DROP COLUMN sort_key;
-- +goose StatementEnd
-- +goose StatementBegin
ALTER TABLE items DROP COLUMN delegated_to;
-- +goose StatementEnd
