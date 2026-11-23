package domain

import (
	"encoding/json"
	"fmt"
	"strings"
	"unicode/utf8"

	"github.com/google/uuid"
)

// Template bounds (M23). They must equal the consts in
// web/src/domain/validate.ts — the seventh port pair.
const (
	MaxTemplateActions    = 50
	MaxTemplateActionCtxs = 20
)

// ProjectTemplate is a reusable project shape (M23): a name for the picker,
// an outcome and description to copy into the project, and an ORDERED list of
// actions. Actions is the stored JSON text, kept verbatim as the client sent
// it; ParseTemplateActions reads it. A template is one synced row, so the
// whole list is one last-writer-wins unit and an edit never half-merges.
//
// Applying a template is client-side and copies it: a project created from
// one never refers back to it, so editing or deleting a template touches no
// project.
type ProjectTemplate struct {
	Id        string
	Name      string
	Outcome   string
	Note      string
	Actions   string // JSON array of TemplateAction
	CreatedAt string
	UpdatedAt string
	DeletedAt *string
	ServerSeq int64
}

// TemplateAction is one action in a template: a title, Next or Waiting (with
// who), and contexts. No dates — a template is a kind of project, not a
// particular one. ContextIDs are soft references, like series_id: a deleted
// context is skipped when the template is applied, never a parent check.
type TemplateAction struct {
	Title       string   `json:"title"`
	Status      Status   `json:"status"`
	DelegatedTo string   `json:"delegated_to"`
	ContextIDs  []string `json:"context_ids"`
}

// ParseTemplateActions decodes a template's actions text. It is strict about
// shape (an array of objects with string fields) and ignores unknown keys,
// so a later client may add a field without a stale server rejecting it.
// Empty text is the empty list.
func ParseTemplateActions(s string) ([]TemplateAction, error) {
	if strings.TrimSpace(s) == "" {
		return []TemplateAction{}, nil
	}
	var raw []json.RawMessage
	if err := json.Unmarshal([]byte(s), &raw); err != nil {
		return nil, fmt.Errorf("%w: actions must be a JSON array", ErrValidation)
	}
	out := make([]TemplateAction, 0, len(raw))
	for i, r := range raw {
		// A null element would decode into the zero struct; reject it as a
		// shape error rather than as a blank title, so the message is honest.
		if strings.TrimSpace(string(r)) == "null" || len(r) == 0 || r[0] != '{' {
			return nil, fmt.Errorf("%w: action %d must be an object", ErrValidation, i+1)
		}
		var a TemplateAction
		if err := json.Unmarshal(r, &a); err != nil {
			return nil, fmt.Errorf("%w: action %d is malformed", ErrValidation, i+1)
		}
		out = append(out, a)
	}
	return out, nil
}

// ValidateProjectTemplate checks a template's name, outcome, note and actions
// text. Every failure wraps ErrValidation. The name is required text bounded
// like a project title (it fills the title on /projects/new); outcome and
// note are bounded like a project's. Each action needs a title, a status of
// next_action or waiting_for, a bounded delegated_to, and context ids that are
// UUID text.
func ValidateProjectTemplate(name, outcome, note, actions string) error {
	if err := checkRequiredText("name", name, maxTitleLen); err != nil {
		return err
	}
	if err := checkOptionalText("outcome", outcome); err != nil {
		return err
	}
	if err := checkOptionalText("note", note); err != nil {
		return err
	}
	list, err := ParseTemplateActions(actions)
	if err != nil {
		return err
	}
	if len(list) > MaxTemplateActions {
		return fmt.Errorf("%w: a template has at most %d actions", ErrValidation, MaxTemplateActions)
	}
	for i, a := range list {
		if err := checkRequiredText(fmt.Sprintf("action %d title", i+1), a.Title, maxTitleLen); err != nil {
			return err
		}
		if a.Status != StatusNextAction && a.Status != StatusWaitingFor {
			return fmt.Errorf("%w: action %d status must be next_action or waiting_for", ErrValidation, i+1)
		}
		if utf8.RuneCountInString(strings.TrimSpace(a.DelegatedTo)) > maxDelegatedLen {
			return fmt.Errorf("%w: action %d delegated_to must be at most %d characters", ErrValidation, i+1, maxDelegatedLen)
		}
		if len(a.ContextIDs) > MaxTemplateActionCtxs {
			return fmt.Errorf("%w: action %d has more than %d contexts", ErrValidation, i+1, MaxTemplateActionCtxs)
		}
		for _, id := range a.ContextIDs {
			if _, err := uuid.Parse(id); err != nil {
				return fmt.Errorf("%w: action %d context id must be UUID text", ErrValidation, i+1)
			}
		}
	}
	return nil
}
