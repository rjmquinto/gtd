package domain

// ItemContext is a single item/context link row. Unlike the REST layer, which
// treats links as an embedded array on the item, sync carries each link as its
// own entity with its own sync columns.
type ItemContext struct {
	Id        string
	ItemID    string
	ContextID string
	CreatedAt string
	UpdatedAt string
	DeletedAt *string
	ServerSeq int64
}
