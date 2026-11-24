package store

// Page is one page of the outline. A daily note is a page whose id is
// daily-YYYY-MM-DD and whose title is that date.
type Page struct {
	ID        string  `json:"id"`
	Title     string  `json:"title"`
	CreatedAt string  `json:"created_at"`
	UpdatedAt string  `json:"updated_at"`
	DeletedAt *string `json:"deleted_at"`
	ServerSeq int64   `json:"server_seq"`
}

// Block is one outline block. ParentID nil is a top-level block of its page.
// Order among siblings is (SortKey, ID): SortKey is a base-62 fractional
// index, so a block can be inserted between two others without renumbering.
type Block struct {
	ID        string  `json:"id"`
	PageID    string  `json:"page_id"`
	ParentID  *string `json:"parent_id"`
	SortKey   string  `json:"sort_key"`
	Text      string  `json:"text"`
	Collapsed int     `json:"collapsed"`
	CreatedAt string  `json:"created_at"`
	UpdatedAt string  `json:"updated_at"`
	DeletedAt *string `json:"deleted_at"`
	ServerSeq int64   `json:"server_seq"`
}

// Kind names a synced row kind on the wire.
type Kind string

const (
	KindPage  Kind = "page"
	KindBlock Kind = "block"
)

// Change is one row of either kind.
type Change struct {
	Kind  Kind
	Page  *Page
	Block *Block
}

// ID returns the row id.
func (c Change) ID() string {
	switch {
	case c.Page != nil:
		return c.Page.ID
	case c.Block != nil:
		return c.Block.ID
	}
	return ""
}

// UpdatedAt returns the row's HLC.
func (c Change) UpdatedAt() string {
	switch {
	case c.Page != nil:
		return c.Page.UpdatedAt
	case c.Block != nil:
		return c.Block.UpdatedAt
	}
	return ""
}

func (c Change) seq() int64 {
	switch {
	case c.Page != nil:
		return c.Page.ServerSeq
	case c.Block != nil:
		return c.Block.ServerSeq
	}
	return 0
}
