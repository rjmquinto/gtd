package store

import (
	"context"
	"errors"
	"testing"
	"time"
)

func TestUpdateCommitsOrRollsBackTheWholeTransaction(t *testing.T) {
	db := testDB(t)
	ctx := context.Background()
	boom := errors.New("boom")
	err := db.Update(ctx, func(tx *Tx) error {
		if _, err := tx.Apply([]Change{page("p1", "Ideas", at(0, 0))}); err != nil {
			return err
		}
		return boom
	})
	if !errors.Is(err, boom) {
		t.Fatalf("Update = %v, want boom", err)
	}
	if ps, _ := db.Pages(ctx); len(ps) != 0 {
		t.Fatalf("rolled-back page is stored: %+v", ps)
	}
	if seq, _ := db.MaxSeq(ctx); seq != 0 {
		t.Fatalf("server_seq = %d after a rollback, want 0", seq)
	}
	err = db.Update(ctx, func(tx *Tx) error {
		ps, err := tx.Pages()
		if err != nil || len(ps) != 0 {
			t.Errorf("Pages before = %+v, %v", ps, err)
		}
		if _, err := tx.Apply([]Change{page("p1", "Ideas", at(0, 0))}); err != nil {
			return err
		}
		ps, err = tx.Pages() // sees its own write
		if err != nil || len(ps) != 1 {
			t.Errorf("Pages after = %+v, %v", ps, err)
		}
		return nil
	})
	if err != nil {
		t.Fatal(err)
	}
	if ps, _ := db.Pages(ctx); len(ps) != 1 || ps[0].Title != "Ideas" {
		t.Fatalf("committed pages = %+v", ps)
	}
}

func TestPagesIncludeTombstonesAndTxMaxHLCSeesStoredRows(t *testing.T) {
	db := testDB(t)
	ctx := context.Background()
	gone := at(time.Second, 0)
	dead := page("p2", "Gone", gone)
	dead.Page.DeletedAt = &gone
	apply(t, db, page("p1", "Ideas", at(0, 0)), dead)
	ps, err := db.Pages(ctx)
	if err != nil || len(ps) != 2 || ps[1].DeletedAt == nil {
		t.Fatalf("Pages = %+v, %v", ps, err)
	}
	if err := db.Update(ctx, func(tx *Tx) error {
		h, err := tx.MaxHLC()
		if err != nil || h.String() != gone {
			t.Errorf("Tx.MaxHLC = %v, %v; want %s", h, err, gone)
		}
		return err
	}); err != nil {
		t.Fatal(err)
	}
}
