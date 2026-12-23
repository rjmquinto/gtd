package store

import (
	"context"
	"database/sql"
	"errors"
	"fmt"
	"strings"
	"unicode/utf8"

	"gitea.internal.joshquinto.com/josh/gtd/internal/gtd/domain"
	"gitea.internal.joshquinto.com/josh/gtd/internal/platform/hlc"
	"gitea.internal.joshquinto.com/josh/gtd/internal/platform/ids"
)

const itemContextCols = `id, item_id, context_id, created_at, updated_at, deleted_at, server_seq`

func scanItemContext(r rowScanner) (domain.ItemContext, error) {
	var ic domain.ItemContext
	var deletedAt sql.NullString
	err := r.Scan(&ic.Id, &ic.ItemID, &ic.ContextID, &ic.CreatedAt, &ic.UpdatedAt, &deletedAt, &ic.ServerSeq)
	if errors.Is(err, sql.ErrNoRows) {
		return domain.ItemContext{}, fmt.Errorf("%w: item_context", domain.ErrNotFound)
	}
	if err != nil {
		return domain.ItemContext{}, err
	}
	if deletedAt.Valid {
		ic.DeletedAt = &deletedAt.String
	}
	return ic, nil
}

// applier carries the mutable state of one Apply transaction.
type applier struct {
	db  *DB
	tx  *sql.Tx
	res *ApplyResult

	appliedItems    map[string]bool
	appliedProjects map[string]bool
	appliedContexts map[string]bool
}

func (ap *applier) reject(kind Kind, id, reason, detail string, row *Change) {
	ap.res.Rejected = append(ap.res.Rejected, Rejection{
		Kind: kind, ID: id, Reason: reason, Detail: detail, Row: row,
	})
}

// rejectWithStored rejects a row, attaching the authoritative stored version if
// one exists (tombstoned or not).
func (ap *applier) rejectWithStored(ctx context.Context, c Change, reason, detail string) error {
	stored, found, err := ap.getForSync(ctx, c.Kind, c.ID())
	if err != nil {
		return err
	}
	var row *Change
	if found {
		row = &stored
	}
	ap.reject(c.Kind, c.ID(), reason, detail, row)
	return nil
}

// one processes a single incoming change.
func (ap *applier) one(ctx context.Context, c Change) error {
	switch c.Kind {
	case KindItem, KindProject, KindContext, KindItemContext, KindProjectTemplate:
	default:
		ap.reject(c.Kind, c.ID(), "invalid", "unknown kind: "+string(c.Kind), nil)
		return nil
	}
	if c.ID() == "" || c.UpdatedAt() == "" {
		ap.reject(c.Kind, c.ID(), "invalid", "missing id or updated_at", nil)
		return nil
	}

	remoteHLC, err := hlc.ParseHLC(c.UpdatedAt())
	if err != nil {
		return ap.rejectWithStored(ctx, c, "invalid", "unparseable updated_at")
	}
	if detail := validateChange(c); detail != "" {
		return ap.rejectWithStored(ctx, c, "invalid", detail)
	}

	if _, err := ap.db.clock.Update(remoteHLC); err != nil {
		if errors.Is(err, hlc.ErrClockDrift) {
			return ap.rejectWithStored(ctx, c, "clock_drift", "remote HLC is too far ahead of the server clock")
		}
		return err
	}

	// M38: a pin marker ahead of the server clock would outrank every later
	// pin or unpin until the clock caught up; it is that row's invalid. It
	// runs AFTER the updated_at drift check, so a device whose clock is fast
	// (pin_at == updated_at) still gets clock_drift and its clock warning.
	// An accepted pin_at is folded into the clock, so a REST pin stamped
	// later is always newer.
	if c.Kind == KindItem {
		if err := foldPinAt(ap.db.clock, c.Item.PinAt); err != nil {
			return ap.rejectWithStored(ctx, c, "invalid", "pin_at is ahead of the server clock")
		}
	}

	// checkParents deliberately does NOT validate source_item_id OR series_id:
	// both are soft grouping keys, not foreign keys, and a missing one must
	// never reject an otherwise-valid completion row with missing_parent.
	if detail, err := ap.checkParents(ctx, c); err != nil {
		return err
	} else if detail != "" {
		ap.reject(c.Kind, c.ID(), "missing_parent", detail, nil)
		return nil
	}

	return ap.upsert(ctx, c)
}

// upsert performs the LWW decision and, when the incoming row wins, the write
// plus any uniqueness-collision resolution.
func (ap *applier) upsert(ctx context.Context, c Change) error {
	stored, found, err := ap.getForSync(ctx, c.Kind, c.ID())
	if err != nil {
		return err
	}
	if found {
		switch cmp := strings.Compare(c.UpdatedAt(), stored.UpdatedAt()); {
		case cmp < 0:
			// M38: the pin marker merges on its own even when the row
			// loses, so a pin or unpin pushed behind a newer edit survives.
			if c.Kind == KindItem && PinMarkerNewer(c.Item.PinAt, stored.Item.PinAt) {
				if err := ap.adoptPinMarker(ctx, stored.Item, *c.Item); err != nil {
					return err
				}
			}
			s := stored
			ap.reject(c.Kind, c.ID(), "stale", "", &s)
			return nil
		case cmp == 0:
			// M38: a duplicate's newer pin marker lands too — a client
			// that adopted a pulled row but kept its own newer marker
			// re-pushes at the adopted row's updated_at.
			if c.Kind == KindItem && PinMarkerNewer(c.Item.PinAt, stored.Item.PinAt) {
				if err := ap.adoptPinMarker(ctx, stored.Item, *c.Item); err != nil {
					return err
				}
			}
			s := stored
			ap.reject(c.Kind, c.ID(), "duplicate", "", &s)
			return nil
		}
	}

	switch c.Kind {
	case KindItem:
		in := *c.Item
		// M38: a winning row never lowers the stored pin marker — a stale
		// copy, a device that never saw the pin, or an older client that
		// sends no pin keys (nil) keeps the newer stored marker.
		if found && PinMarkerNewer(stored.Item.PinAt, in.PinAt) {
			in.PinAt, in.Pinned = stored.Item.PinAt, stored.Item.Pinned
		}
		return ap.applyItem(ctx, in, found)
	case KindProject:
		return ap.applyProject(ctx, *c.Project, found)
	case KindContext:
		return ap.applyContext(ctx, *c.Context, found)
	case KindItemContext:
		return ap.applyItemContext(ctx, *c.ItemContext, found)
	case KindProjectTemplate:
		return ap.applyProjectTemplate(ctx, *c.Template, found)
	}
	return nil
}

func (ap *applier) markAppliedChange(c Change) {
	ap.res.Applied = append(ap.res.Applied, c)
	switch c.Kind {
	case KindItem:
		ap.appliedItems[c.Item.Id] = true
	case KindProject:
		ap.appliedProjects[c.Project.Id] = true
	case KindContext:
		ap.appliedContexts[c.Context.Id] = true
	}
}

// --- item -------------------------------------------------------------------

func (ap *applier) applyItem(ctx context.Context, in domain.Item, update bool) error {
	seq, err := nextSeq(ctx, ap.tx)
	if err != nil {
		return err
	}
	in.ServerSeq = seq
	if update {
		_, err = ap.tx.ExecContext(ctx,
			`UPDATE items SET title=?, note=?, status=?, project_id=?, delegated_to=?, sort_key=?, source_item_id=?, defer_date=?, rrule=?, series_id=?, occurrence_date=?, occurrence_minutes=?, pin_at=?, pinned=?, completed_at=?, created_at=?, updated_at=?, deleted_at=?, server_seq=? WHERE id=?`,
			in.Title, in.Note, string(in.Status), in.ProjectID,
			in.DelegatedTo, in.SortKey, in.SourceItemID,
			in.DeferDate, in.Rrule, in.SeriesID, in.OccurrenceDate, in.OccurrenceMinutes, in.PinAt, in.Pinned,
			in.CompletedAt, in.CreatedAt, in.UpdatedAt, in.DeletedAt, in.ServerSeq, in.Id)
	} else {
		_, err = ap.tx.ExecContext(ctx,
			`INSERT INTO items (`+itemCols+`) VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)`,
			in.Id, in.Title, in.Note, string(in.Status), in.ProjectID,
			in.DelegatedTo, in.SortKey, in.SourceItemID,
			in.DeferDate, in.Rrule, in.SeriesID, in.OccurrenceDate, in.OccurrenceMinutes, in.PinAt, in.Pinned,
			in.CompletedAt, in.CreatedAt, in.UpdatedAt, in.DeletedAt, in.ServerSeq)
	}
	if err != nil {
		return err
	}
	item := in
	ap.markAppliedChange(Change{Kind: KindItem, Item: &item})
	return nil
}

// adoptPinMarker writes a losing row's newer pin marker onto the stored row
// (M38) with a fresh server_seq, so every device pulls it. The stored row's
// updated_at and every other column stay as they were; stored is updated in
// place, so the stale rejection carries the merged row back to the pusher.
func (ap *applier) adoptPinMarker(ctx context.Context, stored *domain.Item, in domain.Item) error {
	seq, err := nextSeq(ctx, ap.tx)
	if err != nil {
		return err
	}
	if _, err := ap.tx.ExecContext(ctx,
		`UPDATE items SET pin_at = ?, pinned = ?, server_seq = ? WHERE id = ?`,
		in.PinAt, in.Pinned, seq, stored.Id); err != nil {
		return err
	}
	stored.PinAt, stored.Pinned, stored.ServerSeq = in.PinAt, in.Pinned, seq
	return nil
}

// --- project --------------------------------------------------------------

func (ap *applier) applyProject(ctx context.Context, in domain.Project, update bool) error {
	seq, err := nextSeq(ctx, ap.tx)
	if err != nil {
		return err
	}
	in.ServerSeq = seq
	if update {
		_, err = ap.tx.ExecContext(ctx,
			`UPDATE projects SET title=?, outcome=?, note=?, status=?, source_item_id=?, completed_at=?, created_at=?, updated_at=?, deleted_at=?, server_seq=? WHERE id=?`,
			in.Title, in.Outcome, in.Note, string(in.Status), in.SourceItemID, in.CompletedAt,
			in.CreatedAt, in.UpdatedAt, in.DeletedAt, in.ServerSeq, in.Id)
	} else {
		_, err = ap.tx.ExecContext(ctx,
			`INSERT INTO projects (`+projectCols+`) VALUES (?,?,?,?,?,?,?,?,?,?,?)`,
			in.Id, in.Title, in.Outcome, in.Note, string(in.Status), in.SourceItemID, in.CompletedAt,
			in.CreatedAt, in.UpdatedAt, in.DeletedAt, in.ServerSeq)
	}
	if err != nil {
		return err
	}
	p := in
	ap.markAppliedChange(Change{Kind: KindProject, Project: &p})
	return nil
}

// --- project template (M23) --------------------------------------------------

// applyProjectTemplate is a plain whole-row LWW write: no parent, no
// uniqueness rule (two templates may share a name), no cascade. `actions` is
// stored verbatim — validateChange has already parsed and bounded it.
func (ap *applier) applyProjectTemplate(ctx context.Context, in domain.ProjectTemplate, update bool) error {
	seq, err := nextSeq(ctx, ap.tx)
	if err != nil {
		return err
	}
	in.ServerSeq = seq
	if update {
		_, err = ap.tx.ExecContext(ctx,
			`UPDATE project_templates SET name=?, outcome=?, note=?, actions=?, created_at=?, updated_at=?, deleted_at=?, server_seq=? WHERE id=?`,
			in.Name, in.Outcome, in.Note, in.Actions,
			in.CreatedAt, in.UpdatedAt, in.DeletedAt, in.ServerSeq, in.Id)
	} else {
		_, err = ap.tx.ExecContext(ctx,
			`INSERT INTO project_templates (`+projectTemplateCols+`) VALUES (?,?,?,?,?,?,?,?,?)`,
			in.Id, in.Name, in.Outcome, in.Note, in.Actions,
			in.CreatedAt, in.UpdatedAt, in.DeletedAt, in.ServerSeq)
	}
	if err != nil {
		return err
	}
	t := in
	ap.markAppliedChange(Change{Kind: KindProjectTemplate, Template: &t})
	return nil
}

// --- context ------------------------------------------------------------------

func (ap *applier) applyContext(ctx context.Context, in domain.Context, update bool) error {
	// Resolve a case-insensitive live-name collision with a different id before
	// writing, so the partial unique index never fires.
	forceTombstone := false
	if in.DeletedAt == nil {
		loserID, winnerID, other, collides, err := ap.contextNameCollision(ctx, in)
		if err != nil {
			return err
		}
		if collides {
			if winnerID == in.Id {
				// Incoming wins: tombstone the pre-existing loser and re-point
				// its live links, then write incoming live.
				if err := ap.tombstoneContext(ctx, other); err != nil {
					return err
				}
				if err := ap.repointContextLinks(ctx, loserID, winnerID); err != nil {
					return err
				}
			} else {
				// Incoming loses: store it tombstoned and re-point any live
				// links it already had onto the winner.
				forceTombstone = true
				if err := ap.repointContextLinks(ctx, in.Id, winnerID); err != nil {
					return err
				}
			}
		}
	}

	seq, err := nextSeq(ctx, ap.tx)
	if err != nil {
		return err
	}
	in.ServerSeq = seq
	if forceTombstone {
		tomb := ap.db.clock.Now().String()
		in.UpdatedAt = tomb
		in.DeletedAt = &tomb
	}
	if update {
		_, err = ap.tx.ExecContext(ctx,
			`UPDATE contexts SET name=?, created_at=?, updated_at=?, deleted_at=?, server_seq=? WHERE id=?`,
			in.Name, in.CreatedAt, in.UpdatedAt, in.DeletedAt, in.ServerSeq, in.Id)
	} else {
		_, err = ap.tx.ExecContext(ctx,
			`INSERT INTO contexts (`+contextCols+`) VALUES (?,?,?,?,?,?)`,
			in.Id, in.Name, in.CreatedAt, in.UpdatedAt, in.DeletedAt, in.ServerSeq)
	}
	if err != nil {
		return err
	}
	c := in
	ap.markAppliedChange(Change{Kind: KindContext, Context: &c})
	return nil
}

// contextNameCollision reports a live context, other than in.Id, sharing in.Name
// case-insensitively. loserID/winnerID are decided by lexical id order.
func (ap *applier) contextNameCollision(ctx context.Context, in domain.Context) (loserID, winnerID string, other domain.Context, collides bool, err error) {
	row := ap.tx.QueryRowContext(ctx,
		`SELECT `+contextCols+` FROM contexts
		   WHERE lower(name) = lower(?) AND deleted_at IS NULL AND id <> ? LIMIT 1`,
		strings.TrimSpace(in.Name), in.Id)
	c, serr := scanContext(row)
	if errors.Is(serr, domain.ErrNotFound) {
		return "", "", domain.Context{}, false, nil
	}
	if serr != nil {
		return "", "", domain.Context{}, false, serr
	}
	winnerID, loserID = in.Id, c.Id
	if c.Id < in.Id {
		winnerID, loserID = c.Id, in.Id
	}
	return loserID, winnerID, c, true, nil
}

func (ap *applier) tombstoneContext(ctx context.Context, c domain.Context) error {
	seq, err := nextSeq(ctx, ap.tx)
	if err != nil {
		return err
	}
	now := ap.db.clock.Now().String()
	if _, err := ap.tx.ExecContext(ctx,
		`UPDATE contexts SET updated_at=?, deleted_at=?, server_seq=? WHERE id=?`,
		now, now, seq, c.Id); err != nil {
		return err
	}
	c.UpdatedAt, c.DeletedAt, c.ServerSeq = now, &now, seq
	out := c
	ap.res.Applied = append(ap.res.Applied, Change{Kind: KindContext, Context: &out})
	return nil
}

// repointContextLinks moves every live link on loserID to winnerID, inserting a
// live (item, winner) link where none exists and tombstoning the loser link.
func (ap *applier) repointContextLinks(ctx context.Context, loserID, winnerID string) error {
	rows, err := ap.tx.QueryContext(ctx,
		`SELECT id, item_id FROM item_contexts WHERE context_id = ? AND deleted_at IS NULL`, loserID)
	if err != nil {
		return err
	}
	type link struct{ id, itemID string }
	var links []link
	for rows.Next() {
		var l link
		if err := rows.Scan(&l.id, &l.itemID); err != nil {
			rows.Close()
			return err
		}
		links = append(links, l)
	}
	if err := rows.Err(); err != nil {
		rows.Close()
		return err
	}
	rows.Close()

	for _, l := range links {
		var one int
		err := ap.tx.QueryRowContext(ctx,
			`SELECT 1 FROM item_contexts WHERE item_id = ? AND context_id = ? AND deleted_at IS NULL LIMIT 1`,
			l.itemID, winnerID).Scan(&one)
		if errors.Is(err, sql.ErrNoRows) {
			seq, err := nextSeq(ctx, ap.tx)
			if err != nil {
				return err
			}
			now := ap.db.clock.Now().String()
			newID := ids.NewID()
			if _, err := ap.tx.ExecContext(ctx,
				`INSERT INTO item_contexts (`+itemContextCols+`) VALUES (?,?,?,?,?,NULL,?)`,
				newID, l.itemID, winnerID, now, now, seq); err != nil {
				return err
			}
			nl := domain.ItemContext{Id: newID, ItemID: l.itemID, ContextID: winnerID,
				CreatedAt: now, UpdatedAt: now, ServerSeq: seq}
			ap.res.Applied = append(ap.res.Applied, Change{Kind: KindItemContext, ItemContext: &nl})
		} else if err != nil {
			return err
		}

		seq, err := nextSeq(ctx, ap.tx)
		if err != nil {
			return err
		}
		now := ap.db.clock.Now().String()
		if _, err := ap.tx.ExecContext(ctx,
			`UPDATE item_contexts SET updated_at=?, deleted_at=?, server_seq=? WHERE id=?`,
			now, now, seq, l.id); err != nil {
			return err
		}
		tl, err := scanItemContext(ap.tx.QueryRowContext(ctx,
			`SELECT `+itemContextCols+` FROM item_contexts WHERE id = ?`, l.id))
		if err != nil {
			return err
		}
		out := tl
		ap.res.Applied = append(ap.res.Applied, Change{Kind: KindItemContext, ItemContext: &out})
	}
	return nil
}

// --- item_context -----------------------------------------------------------

func (ap *applier) applyItemContext(ctx context.Context, in domain.ItemContext, update bool) error {
	forceTombstone := false
	if in.DeletedAt == nil {
		// If the target context lost a name collision to a live winner, follow
		// the winner — a duplicate context name must never silently un-tag an
		// item, whatever order the rows arrive in.
		if winner, ok, err := ap.liveNameWinnerFor(ctx, in.ContextID); err != nil {
			return err
		} else if ok {
			in.ContextID = winner
		}

		var otherID string
		err := ap.tx.QueryRowContext(ctx,
			`SELECT id FROM item_contexts
			   WHERE item_id = ? AND context_id = ? AND deleted_at IS NULL AND id <> ? LIMIT 1`,
			in.ItemID, in.ContextID, in.Id).Scan(&otherID)
		if err == nil {
			if in.Id < otherID {
				// Incoming wins: tombstone the higher-id live row.
				if err := ap.tombstoneLink(ctx, otherID); err != nil {
					return err
				}
			} else {
				forceTombstone = true
			}
		} else if !errors.Is(err, sql.ErrNoRows) {
			return err
		}
	}

	seq, err := nextSeq(ctx, ap.tx)
	if err != nil {
		return err
	}
	in.ServerSeq = seq
	if forceTombstone {
		tomb := ap.db.clock.Now().String()
		in.UpdatedAt = tomb
		in.DeletedAt = &tomb
	}
	if update {
		_, err = ap.tx.ExecContext(ctx,
			`UPDATE item_contexts SET item_id=?, context_id=?, created_at=?, updated_at=?, deleted_at=?, server_seq=? WHERE id=?`,
			in.ItemID, in.ContextID, in.CreatedAt, in.UpdatedAt, in.DeletedAt, in.ServerSeq, in.Id)
	} else {
		_, err = ap.tx.ExecContext(ctx,
			`INSERT INTO item_contexts (`+itemContextCols+`) VALUES (?,?,?,?,?,?,?)`,
			in.Id, in.ItemID, in.ContextID, in.CreatedAt, in.UpdatedAt, in.DeletedAt, in.ServerSeq)
	}
	if err != nil {
		return err
	}
	ic := in
	ap.res.Applied = append(ap.res.Applied, Change{Kind: KindItemContext, ItemContext: &ic})
	return nil
}

// liveNameWinnerFor reports the live context that shares a name with a
// tombstoned context id — the survivor of a name-collision resolution.
func (ap *applier) liveNameWinnerFor(ctx context.Context, contextID string) (string, bool, error) {
	var name string
	var deletedAt sql.NullString
	err := ap.tx.QueryRowContext(ctx,
		`SELECT name, deleted_at FROM contexts WHERE id = ?`, contextID).Scan(&name, &deletedAt)
	if errors.Is(err, sql.ErrNoRows) {
		return "", false, nil
	}
	if err != nil {
		return "", false, err
	}
	if !deletedAt.Valid {
		return "", false, nil // target is live: no redirect
	}
	var winner string
	err = ap.tx.QueryRowContext(ctx,
		`SELECT id FROM contexts WHERE lower(name) = lower(?) AND deleted_at IS NULL LIMIT 1`, name).Scan(&winner)
	if errors.Is(err, sql.ErrNoRows) {
		return "", false, nil
	}
	if err != nil {
		return "", false, err
	}
	return winner, true, nil
}

func (ap *applier) tombstoneLink(ctx context.Context, id string) error {
	seq, err := nextSeq(ctx, ap.tx)
	if err != nil {
		return err
	}
	now := ap.db.clock.Now().String()
	if _, err := ap.tx.ExecContext(ctx,
		`UPDATE item_contexts SET updated_at=?, deleted_at=?, server_seq=? WHERE id=?`,
		now, now, seq, id); err != nil {
		return err
	}
	tl, err := scanItemContext(ap.tx.QueryRowContext(ctx,
		`SELECT `+itemContextCols+` FROM item_contexts WHERE id = ?`, id))
	if err != nil {
		return err
	}
	out := tl
	ap.res.Applied = append(ap.res.Applied, Change{Kind: KindItemContext, ItemContext: &out})
	return nil
}

// --- lookups & validation ---------------------------------------------------

// getForSync returns the stored row for (kind, id) INCLUDING tombstones.
func (ap *applier) getForSync(ctx context.Context, kind Kind, id string) (Change, bool, error) {
	switch kind {
	case KindItem:
		it, err := scanItem(ap.tx.QueryRowContext(ctx,
			`SELECT `+itemCols+` FROM items WHERE id = ?`, id))
		return notFoundOK(Change{Kind: KindItem, Item: &it}, err)
	case KindProject:
		p, err := scanProject(ap.tx.QueryRowContext(ctx,
			`SELECT `+projectCols+` FROM projects WHERE id = ?`, id))
		return notFoundOK(Change{Kind: KindProject, Project: &p}, err)
	case KindContext:
		c, err := scanContext(ap.tx.QueryRowContext(ctx,
			`SELECT `+contextCols+` FROM contexts WHERE id = ?`, id))
		return notFoundOK(Change{Kind: KindContext, Context: &c}, err)
	case KindItemContext:
		ic, err := scanItemContext(ap.tx.QueryRowContext(ctx,
			`SELECT `+itemContextCols+` FROM item_contexts WHERE id = ?`, id))
		return notFoundOK(Change{Kind: KindItemContext, ItemContext: &ic}, err)
	case KindProjectTemplate:
		t, err := scanProjectTemplate(ap.tx.QueryRowContext(ctx,
			`SELECT `+projectTemplateCols+` FROM project_templates WHERE id = ?`, id))
		return notFoundOK(Change{Kind: KindProjectTemplate, Template: &t}, err)
	}
	return Change{}, false, nil
}

func notFoundOK(c Change, err error) (Change, bool, error) {
	if errors.Is(err, domain.ErrNotFound) {
		return Change{}, false, nil
	}
	if err != nil {
		return Change{}, false, err
	}
	return c, true, nil
}

// checkParents pre-validates a row's foreign keys against the batch's applied
// rows and the database (a tombstoned parent still satisfies the FK).
func (ap *applier) checkParents(ctx context.Context, c Change) (string, error) {
	switch c.Kind {
	case KindItem:
		if c.Item.ProjectID != nil {
			ok, err := ap.parentExists(ctx, "projects", *c.Item.ProjectID, ap.appliedProjects)
			if err != nil {
				return "", err
			}
			if !ok {
				return "project_id " + *c.Item.ProjectID + " not found", nil
			}
		}
	case KindItemContext:
		ic := c.ItemContext
		ok, err := ap.parentExists(ctx, "items", ic.ItemID, ap.appliedItems)
		if err != nil {
			return "", err
		}
		if !ok {
			return "item_id " + ic.ItemID + " not found", nil
		}
		ok, err = ap.parentExists(ctx, "contexts", ic.ContextID, ap.appliedContexts)
		if err != nil {
			return "", err
		}
		if !ok {
			return "context_id " + ic.ContextID + " not found", nil
		}
	}
	return "", nil
}

func (ap *applier) parentExists(ctx context.Context, table, id string, applied map[string]bool) (bool, error) {
	if applied[id] {
		return true, nil
	}
	var one int
	err := ap.tx.QueryRowContext(ctx,
		`SELECT 1 FROM `+table+` WHERE id = ? LIMIT 1`, id).Scan(&one)
	if errors.Is(err, sql.ErrNoRows) {
		return false, nil
	}
	if err != nil {
		return false, err
	}
	return true, nil
}

// sqliteTextLen mirrors SQLite's length(X) for a TEXT value: the number of
// characters before the first NUL. This is not a domain rule — it is the exact
// arithmetic of the CHECK constraints in migrations/00002_domain.sql, and it
// lives here, next to the SQL, for that reason.
func sqliteTextLen(s string) int {
	if i := strings.IndexByte(s, 0); i >= 0 {
		s = s[:i]
	}
	return utf8.RuneCountInString(s)
}

// storableText returns a non-empty detail when v would violate the
// `length(col) BETWEEN 1 AND max` CHECK on a required text column. It bounds the
// RAW value — never a trimmed copy — because that is exactly what SQLite sees.
// This is what makes validateChange a genuine superset of the table CHECKs
// rather than an aspirational one: a real constraint failure inside Apply's
// single transaction is an HTTP 500 that rolls back every other row in the push.
func storableText(field, v string, max int) string {
	n := sqliteTextLen(v)
	if n < 1 {
		return fmt.Sprintf("%s is not storable: %d characters as stored (min 1)", field, n)
	}
	if n > max {
		return fmt.Sprintf("%s is not storable: %d characters as stored (max %d)", field, n, max)
	}
	return ""
}

// validateChange returns a non-empty detail string when the row's values are
// not storable — a genuine superset of the table CHECK constraints, which must
// never be the thing that catches a bad row.
func validateChange(c Change) string {
	switch c.Kind {
	case KindItem:
		if c.Item == nil {
			return "missing item row"
		}
		if err := domain.ValidateItem(c.Item.Title, c.Item.Note); err != nil {
			return err.Error()
		}
		if d := storableText("title", c.Item.Title, 500); d != "" {
			return d
		}
		if err := domain.ValidateItemDetail(c.Item.DelegatedTo, c.Item.SortKey); err != nil {
			return err.Error()
		}
		// M5/M10 date/datetime/rule shape — either grammar, including a mixed
		// one — is a per-row invalid, never a CHECK constraint and never a
		// batch 400. Any retired scheduling key a stale client's JSON still
		// carries was already dropped by json.Unmarshal (no
		// DisallowUnknownFields) and never reaches this call.
		if err := domain.ValidateItemDates(c.Item.DeferDate,
			c.Item.Rrule, c.Item.SeriesID, c.Item.OccurrenceDate, c.Item.OccurrenceMinutes); err != nil {
			return err.Error()
		}
		if err := ValidatePin(c.Item.PinAt, c.Item.Pinned); err != nil {
			return err.Error()
		}
		if !c.Item.Status.Valid() {
			return "unknown status: " + string(c.Item.Status)
		}
	case KindProject:
		if c.Project == nil {
			return "missing project row"
		}
		if err := domain.ValidateProject(c.Project.Title, c.Project.Outcome, c.Project.Note); err != nil {
			return err.Error()
		}
		if d := storableText("title", c.Project.Title, 500); d != "" {
			return d
		}
		if !c.Project.Status.Valid() {
			return "unknown project status: " + string(c.Project.Status)
		}
	case KindContext:
		if c.Context == nil {
			return "missing context row"
		}
		if err := domain.ValidateContext(c.Context.Name); err != nil {
			return err.Error()
		}
		if d := storableText("name", c.Context.Name, 100); d != "" {
			return d
		}
	case KindItemContext:
		if c.ItemContext == nil {
			return "missing item_context row"
		}
		if c.ItemContext.ItemID == "" || c.ItemContext.ContextID == "" {
			return "item_context missing item_id or context_id"
		}
	case KindProjectTemplate:
		if c.Template == nil {
			return "missing project_template row"
		}
		// The actions JSON is parsed HERE, per row, never at decode time: a
		// malformed list is a per-row invalid, not a 400 for the whole batch.
		if err := domain.ValidateProjectTemplate(c.Template.Name, c.Template.Outcome,
			c.Template.Note, c.Template.Actions); err != nil {
			return err.Error()
		}
	}
	if ca := createdAtOf(c); ca != "" {
		if _, err := hlc.ParseHLC(ca); err != nil {
			return "unparseable created_at"
		}
	}
	if da := c.DeletedAt(); da != nil {
		if _, err := hlc.ParseHLC(*da); err != nil {
			return "unparseable deleted_at"
		}
	}
	return ""
}

func createdAtOf(c Change) string {
	switch c.Kind {
	case KindItem:
		if c.Item != nil {
			return c.Item.CreatedAt
		}
	case KindProject:
		if c.Project != nil {
			return c.Project.CreatedAt
		}
	case KindContext:
		if c.Context != nil {
			return c.Context.CreatedAt
		}
	case KindItemContext:
		if c.ItemContext != nil {
			return c.ItemContext.CreatedAt
		}
	case KindProjectTemplate:
		if c.Template != nil {
			return c.Template.CreatedAt
		}
	}
	return ""
}
