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

func TestLiveBlocksOfOnePage(t *testing.T) {
	db := testDB(t)
	ctx := context.Background()
	gone := at(time.Second, 0)
	dead := block("b2", "p1", "gone", gone)
	dead.Block.DeletedAt = &gone
	apply(t, db, page("p1", "Ideas", at(0, 0)), block("b1", "p1", "live", at(0, 1)), dead, block("b3", "p2", "other", at(0, 2)))
	bs, err := db.LiveBlocks(ctx, "p1")
	if err != nil || len(bs) != 1 || bs[0].ID != "b1" {
		t.Fatalf("LiveBlocks = %+v, %v", bs, err)
	}
	if err := db.Update(ctx, func(tx *Tx) error {
		bs, err := tx.LiveBlocks("p2")
		if err != nil || len(bs) != 1 || bs[0].ID != "b3" {
			t.Errorf("Tx.LiveBlocks = %+v, %v", bs, err)
		}
		return err
	}); err != nil {
		t.Fatal(err)
	}
}

func TestTxMetaIsReadWrittenAndRolledBackWithTheTransaction(t *testing.T) {
	db := testDB(t)
	ctx := context.Background()
	boom := errors.New("boom")
	err := db.Update(ctx, func(tx *Tx) error {
		if _, ok, err := tx.GetMeta("handoff:x"); err != nil || ok {
			t.Errorf("GetMeta before = %v, %v", ok, err)
		}
		if err := tx.SetMeta("handoff:x", "a"); err != nil {
			return err
		}
		return boom
	})
	if !errors.Is(err, boom) {
		t.Fatalf("Update = %v", err)
	}
	err = db.Update(ctx, func(tx *Tx) error {
		if _, ok, err := tx.GetMeta("handoff:x"); err != nil || ok {
			t.Errorf("rolled-back meta row is stored: %v, %v", ok, err)
		}
		if err := tx.SetMeta("handoff:x", "a"); err != nil {
			return err
		}
		return tx.SetMeta("handoff:x", "b") // replaces
	})
	if err != nil {
		t.Fatal(err)
	}
	err = db.Update(ctx, func(tx *Tx) error {
		v, ok, err := tx.GetMeta("handoff:x")
		if err != nil || !ok || v != "b" {
			t.Errorf("GetMeta = %q, %v, %v", v, ok, err)
		}
		return nil
	})
	if err != nil {
		t.Fatal(err)
	}
}
