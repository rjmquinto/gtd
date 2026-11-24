package domain

// ProjectStatus is a project's lifecycle state. Unlike item Status there is no
// transition machine — any value may move to any other.
type ProjectStatus string

const (
	ProjectActive  ProjectStatus = "active"
	ProjectSomeday ProjectStatus = "someday"
	ProjectDone    ProjectStatus = "done"
	ProjectDropped ProjectStatus = "dropped"
)

// Valid reports whether s is a recognised project status.
func (s ProjectStatus) Valid() bool {
	switch s {
	case ProjectActive, ProjectSomeday, ProjectDone, ProjectDropped:
		return true
	default:
		return false
	}
}

// Project is a desired outcome that needs more than one action. Items belong to
// a project via Item.ProjectID.
type Project struct {
	Id           string
	Title        string
	Outcome      string
	Note         string // M20: the planning description; Outcome stays short
	Status       ProjectStatus
	SourceItemID *string
	CompletedAt  *string
	CreatedAt    string
	UpdatedAt    string
	DeletedAt    *string
	ServerSeq    int64
}
