package domain

// Context is a GTD context — a place, tool, or situation ("@home", "@phone")
// an item's next action requires.
type Context struct {
	Id        string
	Name      string
	CreatedAt string
	UpdatedAt string
	DeletedAt *string
	ServerSeq int64
}
