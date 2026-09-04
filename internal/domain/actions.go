package domain

// This file holds the GTD "enforced single next action" and "stalled project"
// rules. Both are derived, never stored: the next action of a project is a
// min() over that project's live next_action items under ActionLess, so two
// devices that promote different actions offline still converge with no repair
// step. Pure — no DB, no HTTP. web/src/domain/actions.ts is a behaviour-
// identical port asserted against the same fixture table.

// ActionLess is the TOTAL order over a project's actions: SortKey ascending,
// then CreatedAt ascending (HLC strings compare byte-wise), then Id ascending.
// Id is a unique UUIDv7, so the order is total and identical on every device.
// Callers must keep SortKey finite (see ValidateItemDetail) or the SortKey
// comparison is not a strict weak order.
func ActionLess(a, b Item) bool {
	if a.SortKey != b.SortKey {
		return a.SortKey < b.SortKey
	}
	if a.CreatedAt != b.CreatedAt {
		return a.CreatedAt < b.CreatedAt
	}
	return a.Id < b.Id
}

// LeadingNextAction returns the id of the project's single next action: the
// first element, under ActionLess, of the live items whose Status is
// StatusNextAction. It returns "" when there is none.
//
// The caller has already scoped items to one project; this function does no
// ProjectID filtering, but it DOES skip tombstoned rows and any status other
// than next_action.
func LeadingNextAction(items []Item) string {
	lead := -1
	for i := range items {
		it := items[i]
		if it.DeletedAt != nil || it.Status != StatusNextAction {
			continue
		}
		if lead == -1 || ActionLess(it, items[lead]) {
			lead = i
		}
	}
	if lead == -1 {
		return ""
	}
	return items[lead].Id
}

// IsStalled reports whether an active project has no next action. A project in
// any other status is never stalled.
func IsStalled(p Project, items []Item) bool {
	if p.Status != ProjectActive {
		return false
	}
	return LeadingNextAction(items) == ""
}
