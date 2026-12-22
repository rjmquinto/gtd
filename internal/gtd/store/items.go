package store

import (
	"context"
	"database/sql"
	"errors"
	"fmt"
	"strings"

	"gitea.internal.joshquinto.com/josh/gtd/internal/gtd/domain"
	"gitea.internal.joshquinto.com/josh/gtd/internal/platform/hlc"
	"gitea.internal.joshquinto.com/josh/gtd/internal/platform/ids"
)

// ItemStore issues SQL for the items table.
type ItemStore struct {
	db *DB
}

// NewItemStore returns an ItemStore backed by db.
func NewItemStore(db *DB) *ItemStore { return &ItemStore{db: db} }

// ItemFilter narrows a List query. A nil field is "don't filter on this".
type ItemFilter struct {
	Status    *domain.Status
	ProjectID *string
}

// ItemPatch is a partial update. A nil pointer leaves the column untouched;
// ClearProjectID sets project_id to NULL (it wins over ProjectID if both set),
// and ClearSourceItemID does the same for source_item_id.
type ItemPatch struct {
	Title             *string
	Note              *string
	Status            *domain.Status
	ProjectID         *string
	ClearProjectID    bool
	DelegatedTo       *string
	SortKey           *float64
	SourceItemID      *string
	ClearSourceItemID bool

	// M5/M10 scheduling fields. "Clear wins" over the value for the fields that
	// carry a clear flag; there is deliberately no ClearSeriesID — clearing a
	// rule leaves the series membership as provenance. ClearOccurrenceDate is
	// what makes a one-off (or a schedule) clearable at all: without it there is
	// a state (an anchor with no rule) the UI can enter and never leave.
	DeferDate           *string
	RRule               *string
	SeriesID            *string
	OccurrenceDate      *string
	ClearDeferDate      bool
	ClearRRule          bool
	ClearOccurrenceDate bool

	// OccurrenceMinutes (M17) is the occurrence's length in whole minutes.
	// ClearOccurrenceMinutes wins over the value, on the same "clear wins"
	// terms as the other three clearable scheduling fields — a state the UI
	// can enter must be one it can leave.
	OccurrenceMinutes      *int
	ClearOccurrenceMinutes bool

	// PinAt / Pinned (M38) set the Next-pin marker; ClearPinAt sets pin_at to
	// NULL and wins over PinAt. The caller validates the post-patch pair. The
	// server never enforces one pin or Next membership; the client resolves
	// both at read time.
	PinAt      *string
	ClearPinAt bool
	Pinned     *bool
}

const itemCols = `id, title, note, status, project_id, delegated_to, sort_key, source_item_id, defer_date, rrule, series_id, occurrence_date, occurrence_minutes, pin_at, pinned, completed_at, created_at, updated_at, deleted_at, server_seq`

// Create inserts a new item. If in.Id is empty a fresh UUIDv7 is generated.
// created_at/updated_at are stamped and a new server_seq is assigned.
func (s *ItemStore) Create(ctx context.Context, in domain.Item) (domain.Item, error) {
	if in.Id == "" {
		in.Id = ids.NewID()
	}
	if in.Status == "" {
		in.Status = domain.StatusInbox
	}
	if err := checkPinAhead(s.db.clock, in.PinAt); err != nil {
		return domain.Item{}, err
	}
	now := s.db.clock.Now().String()
	in.CreatedAt, in.UpdatedAt = now, now
	in.DeletedAt = nil
	if in.Status == domain.StatusDone {
		in.CompletedAt = &now
	} else {
		in.CompletedAt = nil
	}

	err := s.db.withTx(ctx, func(ctx context.Context, tx *sql.Tx) error {
		seq, err := nextSeq(ctx, tx)
		if err != nil {
			return err
		}
		in.ServerSeq = seq
		_, err = tx.ExecContext(ctx,
			`INSERT INTO items (`+itemCols+`) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
			in.Id, in.Title, in.Note, string(in.Status), in.ProjectID,
			in.DelegatedTo, in.SortKey, in.SourceItemID,
			in.DeferDate, in.Rrule, in.SeriesID, in.OccurrenceDate, in.OccurrenceMinutes, in.PinAt, in.Pinned,
			in.CompletedAt, in.CreatedAt, in.UpdatedAt, in.DeletedAt, in.ServerSeq)
		return err
	})
	if err != nil {
		return domain.Item{}, err
	}
	return in, nil
}

// Get returns the item by id. A missing or tombstoned row is domain.ErrNotFound.
func (s *ItemStore) Get(ctx context.Context, id string) (domain.Item, error) {
	return scanItem(s.db.QueryRowContext(ctx,
		`SELECT `+itemCols+` FROM items WHERE id = ? AND deleted_at IS NULL`, id))
}

// List returns non-tombstoned items matching filter, ordered by created_at.
func (s *ItemStore) List(ctx context.Context, filter ItemFilter) ([]domain.Item, error) {
	var (
		where = []string{"deleted_at IS NULL"}
		args  []any
	)
	if filter.Status != nil {
		where = append(where, "status = ?")
		args = append(args, string(*filter.Status))
	}
	if filter.ProjectID != nil {
		where = append(where, "project_id = ?")
		args = append(args, *filter.ProjectID)
	}
	rows, err := s.db.QueryContext(ctx,
		`SELECT `+itemCols+` FROM items WHERE `+strings.Join(where, " AND ")+` ORDER BY created_at, id`,
		args...)
	if err != nil {
		return nil, err
	}
	return collectItems(rows)
}

// Update applies patch to the item and stamps a new updated_at and server_seq.
// It does NOT enforce status-transition rules — the api layer checks
// domain.CanTransitionTo before calling here.
func (s *ItemStore) Update(ctx context.Context, id string, patch ItemPatch) (domain.Item, error) {
	var out domain.Item
	err := s.db.withTx(ctx, func(ctx context.Context, tx *sql.Tx) error {
		cur, err := scanItem(tx.QueryRowContext(ctx,
			`SELECT `+itemCols+` FROM items WHERE id = ? AND deleted_at IS NULL`, id))
		if err != nil {
			return err
		}
		if patch.Title != nil {
			cur.Title = *patch.Title
		}
		if patch.Note != nil {
			cur.Note = *patch.Note
		}
		switch {
		case patch.ClearProjectID:
			cur.ProjectID = nil
		case patch.ProjectID != nil:
			v := *patch.ProjectID
			cur.ProjectID = &v
		}
		if patch.Status != nil {
			cur.Status = *patch.Status
		}
		if patch.DelegatedTo != nil {
			cur.DelegatedTo = *patch.DelegatedTo
		}
		if patch.SortKey != nil {
			cur.SortKey = *patch.SortKey
		}
		switch {
		case patch.ClearSourceItemID:
			cur.SourceItemID = nil
		case patch.SourceItemID != nil:
			v := *patch.SourceItemID
			cur.SourceItemID = &v
		}
		switch {
		case patch.ClearDeferDate:
			cur.DeferDate = nil
		case patch.DeferDate != nil:
			v := *patch.DeferDate
			cur.DeferDate = &v
		}
		switch {
		case patch.ClearRRule:
			cur.Rrule = nil
		case patch.RRule != nil:
			v := *patch.RRule
			cur.Rrule = &v
		}
		if patch.SeriesID != nil {
			v := *patch.SeriesID
			cur.SeriesID = &v
		}
		switch {
		case patch.ClearOccurrenceDate:
			cur.OccurrenceDate = nil
		case patch.OccurrenceDate != nil:
			v := *patch.OccurrenceDate
			cur.OccurrenceDate = &v
		}
		switch {
		case patch.ClearOccurrenceMinutes:
			cur.OccurrenceMinutes = nil
		case patch.OccurrenceMinutes != nil:
			v := *patch.OccurrenceMinutes
			cur.OccurrenceMinutes = &v
		}
		prevPinAt, prevPinned := cur.PinAt, cur.Pinned
		switch {
		case patch.ClearPinAt:
			cur.PinAt = nil
		case patch.PinAt != nil:
			v := *patch.PinAt
			cur.PinAt = &v
		}
		if patch.Pinned != nil {
			cur.Pinned = *patch.Pinned
		}
		// M38: the marker only moves forward — unchanged, or a strictly
		// newer pin_at than the row read in THIS transaction (a sync push
		// may have landed since the caller looked), and not ahead of the
		// server clock. Sync merges it as a register, so anything else
		// would be undone by the next device holding the newer marker.
		if !eqPinAt(cur.PinAt, prevPinAt) || cur.Pinned != prevPinned {
			if !PinMarkerNewer(cur.PinAt, prevPinAt) {
				return fmt.Errorf("%w: pin_at may only move forward: send a newer HLC", domain.ErrValidation)
			}
			if err := checkPinAhead(s.db.clock, cur.PinAt); err != nil {
				return err
			}
		}
		now := s.db.clock.Now().String()
		switch {
		case cur.Status == domain.StatusDone && cur.CompletedAt == nil:
			cur.CompletedAt = &now
		case cur.Status != domain.StatusDone:
			cur.CompletedAt = nil
		}
		seq, err := nextSeq(ctx, tx)
		if err != nil {
			return err
		}
		cur.ServerSeq = seq
		cur.UpdatedAt = now
		_, err = tx.ExecContext(ctx,
			`UPDATE items SET title = ?, note = ?, status = ?, project_id = ?, delegated_to = ?, sort_key = ?, source_item_id = ?, defer_date = ?, rrule = ?, series_id = ?, occurrence_date = ?, occurrence_minutes = ?, pin_at = ?, pinned = ?, completed_at = ?, updated_at = ?, server_seq = ? WHERE id = ?`,
			cur.Title, cur.Note, string(cur.Status), cur.ProjectID,
			cur.DelegatedTo, cur.SortKey, cur.SourceItemID,
			cur.DeferDate, cur.Rrule, cur.SeriesID, cur.OccurrenceDate, cur.OccurrenceMinutes, cur.PinAt, cur.Pinned,
			cur.CompletedAt, cur.UpdatedAt, cur.ServerSeq, id)
		if err != nil {
			return err
		}
		out = cur
		return nil
	})
	if err != nil {
		return domain.Item{}, err
	}
	return out, nil
}

// SoftDelete tombstones the item and every active item_contexts link that
// references it, each link getting its own fresh server_seq.
func (s *ItemStore) SoftDelete(ctx context.Context, id string) error {
	return s.db.withTx(ctx, func(ctx context.Context, tx *sql.Tx) error {
		now := s.db.clock.Now().String()
		seq, err := nextSeq(ctx, tx)
		if err != nil {
			return err
		}
		res, err := tx.ExecContext(ctx,
			`UPDATE items SET deleted_at = ?, updated_at = ?, server_seq = ? WHERE id = ? AND deleted_at IS NULL`,
			now, now, seq, id)
		if err != nil {
			return err
		}
		if n, _ := res.RowsAffected(); n == 0 {
			return fmt.Errorf("%w: item %s", domain.ErrNotFound, id)
		}
		return tombstoneItemLinks(ctx, tx, s.db.clock, id)
	})
}

// tombstoneItemLinks soft-deletes each active item_contexts row for itemID,
// bumping server_seq per row.
func tombstoneItemLinks(ctx context.Context, tx *sql.Tx, clock *hlc.Clock, itemID string) error {
	rows, err := tx.QueryContext(ctx,
		`SELECT id FROM item_contexts WHERE item_id = ? AND deleted_at IS NULL`, itemID)
	if err != nil {
		return err
	}
	var ids []string
	for rows.Next() {
		var lid string
		if err := rows.Scan(&lid); err != nil {
			rows.Close()
			return err
		}
		ids = append(ids, lid)
	}
	if err := rows.Err(); err != nil {
		return err
	}
	rows.Close()

	for _, lid := range ids {
		now := clock.Now().String()
		seq, err := nextSeq(ctx, tx)
		if err != nil {
			return err
		}
		if _, err := tx.ExecContext(ctx,
			`UPDATE item_contexts SET deleted_at = ?, updated_at = ?, server_seq = ? WHERE id = ?`,
			now, now, seq, lid); err != nil {
			return err
		}
	}
	return nil
}

type rowScanner interface {
	Scan(dest ...any) error
}

func scanItem(r rowScanner) (domain.Item, error) {
	var (
		it                domain.Item
		status            string
		projectID         sql.NullString
		sourceItemID      sql.NullString
		deferDate         sql.NullString
		rrule             sql.NullString
		seriesID          sql.NullString
		occurrenceDate    sql.NullString
		occurrenceMinutes sql.NullInt64
		pinAt             sql.NullString
		completedAt       sql.NullString
		deletedAt         sql.NullString
	)
	err := r.Scan(&it.Id, &it.Title, &it.Note, &status, &projectID,
		&it.DelegatedTo, &it.SortKey, &sourceItemID,
		&deferDate, &rrule, &seriesID, &occurrenceDate, &occurrenceMinutes, &pinAt, &it.Pinned,
		&completedAt, &it.CreatedAt, &it.UpdatedAt, &deletedAt, &it.ServerSeq)
	if errors.Is(err, sql.ErrNoRows) {
		return domain.Item{}, fmt.Errorf("%w: item", domain.ErrNotFound)
	}
	if err != nil {
		return domain.Item{}, err
	}
	it.Status = domain.Status(status)
	if projectID.Valid {
		it.ProjectID = &projectID.String
	}
	if sourceItemID.Valid {
		it.SourceItemID = &sourceItemID.String
	}
	if deferDate.Valid {
		it.DeferDate = &deferDate.String
	}
	if rrule.Valid {
		it.Rrule = &rrule.String
	}
	if seriesID.Valid {
		it.SeriesID = &seriesID.String
	}
	if occurrenceDate.Valid {
		it.OccurrenceDate = &occurrenceDate.String
	}
	if occurrenceMinutes.Valid {
		v := int(occurrenceMinutes.Int64)
		it.OccurrenceMinutes = &v
	}
	if pinAt.Valid {
		it.PinAt = &pinAt.String
	}
	if completedAt.Valid {
		it.CompletedAt = &completedAt.String
	}
	if deletedAt.Valid {
		it.DeletedAt = &deletedAt.String
	}
	return it, nil
}

func collectItems(rows *sql.Rows) ([]domain.Item, error) {
	defer rows.Close()
	items := []domain.Item{}
	for rows.Next() {
		it, err := scanItem(rows)
		if err != nil {
			return nil, err
		}
		items = append(items, it)
	}
	return items, rows.Err()
}
