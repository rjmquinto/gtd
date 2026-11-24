package domain

// activeStatuses are the "live" item states an item flows between freely.
var activeStatuses = map[Status]bool{
	StatusInbox:      true,
	StatusNextAction: true,
	StatusWaitingFor: true,
	StatusSomeday:    true,
	StatusReference:  true,
}

// CanTransitionTo reports whether an item may move from status s to status t.
//
// Rules:
//   - s == t is always allowed (no-op).
//   - any active state -> any other active state is allowed.
//   - any state -> trash is allowed.
//   - trash -> inbox is allowed; trash -> anything else is rejected.
//   - any active state -> done is allowed.
//   - done -> next_action (reopen) and done -> trash are allowed; done ->
//     anything else is rejected.
func (s Status) CanTransitionTo(t Status) bool {
	if !s.Valid() || !t.Valid() {
		return false
	}
	if s == t {
		return true
	}
	if t == StatusTrash {
		return true
	}
	switch s {
	case StatusTrash:
		return t == StatusInbox
	case StatusDone:
		return t == StatusNextAction
	default: // active state
		return activeStatuses[t] || t == StatusDone
	}
}
