-- +goose Up
-- +goose StatementBegin
CREATE TABLE one (id INTEGER PRIMARY KEY, v TEXT NOT NULL) STRICT;
-- +goose StatementEnd

-- +goose Down
-- +goose StatementBegin
DROP TABLE one;
-- +goose StatementEnd
