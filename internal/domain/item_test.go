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
	for _, want := range []string{"DeferDate", "Rrule", "SeriesID", "OccurrenceDate", "OccurrenceMinutes"} {
		if !names[want] {
			t.Fatalf("domain.Item is missing field %s", want)
		}
	}
}

// TestItemHasTheOccurrenceMinutesField pins the M17 addition: OccurrenceMinutes
// is a *int, and DueDate is still absent — the M10 pin extended, not replaced
// (D6).
func TestItemHasTheOccurrenceMinutesField(t *testing.T) {
	typ := reflect.TypeOf(Item{})
	var field reflect.StructField
	var found bool
	for i := 0; i < typ.NumField(); i++ {
		f := typ.Field(i)
		if f.Name == "DueDate" {
			t.Fatal("domain.Item still has a DueDate field")
		}
		if f.Name == "OccurrenceMinutes" {
			field, found = f, true
		}
	}
	if !found {
		t.Fatal("domain.Item is missing field OccurrenceMinutes")
	}
	if field.Type.String() != "*int" {
		t.Fatalf("OccurrenceMinutes has type %s, want *int", field.Type.String())
	}
}
