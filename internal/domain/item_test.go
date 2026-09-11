package domain

import (
	"reflect"
	"testing"
)

// TestItemHasNoDueDateField pins the M10 field removal: due_date is gone from
// the schema, the wire and this struct, and the four remaining M5/M10
// scheduling fields are exactly the ones that survive.
func TestItemHasNoDueDateField(t *testing.T) {
	typ := reflect.TypeOf(Item{})
	names := make(map[string]bool, typ.NumField())
	for i := 0; i < typ.NumField(); i++ {
		names[typ.Field(i).Name] = true
	}
	if names["DueDate"] {
		t.Fatal("domain.Item still has a DueDate field")
	}
	for _, want := range []string{"DeferDate", "Rrule", "SeriesID", "OccurrenceDate"} {
		if !names[want] {
			t.Fatalf("domain.Item is missing field %s", want)
		}
	}
}
