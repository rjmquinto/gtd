package domain

// Status is an item's GTD workflow state.
type Status string

const (
	StatusInbox      Status = "inbox"
	StatusNextAction Status = "next_action"
	StatusWaitingFor Status = "waiting_for"
	StatusSomeday    Status = "someday"
	StatusReference  Status = "reference"
	StatusDone       Status = "done"
	StatusTrash      Status = "trash"
)

// Valid reports whether s is a recognised item status.
func (s Status) Valid() bool {
	switch s {
	case StatusInbox, StatusNextAction, StatusWaitingFor, StatusSomeday,
		StatusReference, StatusDone, StatusTrash:
		return true
	default:
		return false
	}
}

// Item is a single GTD item (a capture, a next action, a reference note, ...).
//
// CreatedAt and UpdatedAt are HLC-shaped strings (RFC3339Nano in M1; a real
// hybrid logical clock in M2). ServerSeq is the server-assigned change cursor.
type Item struct {
	Id           string
	Title        string
	Note         string
	Status       Status
	ProjectID    *string
	DelegatedTo  string
	SortKey      float64
	SourceItemID *string
	// M5/M10 scheduling fields. All are explicit-null on the wire. defer_date is
	// civil YYYY-MM-DD; occurrence_date is civil YYYY-MM-DDTHH:MM — either a
	// one-off ("this happens on") when rrule is nil, or the anchor of a repeat
	// when it is not; rrule is a canonical FREQ=… (mode 1) or AFTER=… (mode 2)
	// string; series_id is a soft grouping key (a UUIDv7), never a foreign key.
	DeferDate      *string
	Rrule          *string
	SeriesID       *string
	OccurrenceDate *string
	// OccurrenceMinutes is the occurrence's length in whole minutes, 1..1439;
	// NULL means no end. Meaningless without OccurrenceDate and inert in that
	// state (M17, U8).
	OccurrenceMinutes *int
	// PinAt and Pinned (M38) are the item's Next-pin marker: PinAt is the HLC
	// of its last pin or unpin (nil if never pinned) and Pinned says which.
	// The client's rule: the item with the greatest PinAt is the pin if it is
	// Pinned and in Next. The server stores both verbatim; ../store checks the
	// shape, because this package may not import internal/platform/hlc.
	PinAt       *string
	Pinned      bool
	CompletedAt *string
	CreatedAt   string
	UpdatedAt   string
	DeletedAt   *string
	ServerSeq   int64
}
