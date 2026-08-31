package api

import (
	"encoding/json"
	"errors"
	"net/http"
	"strings"

	"gitea.internal.joshquinto.com/josh/gtd/internal/domain"
	"gitea.internal.joshquinto.com/josh/gtd/internal/store"
)

func (s *server) listItems(w http.ResponseWriter, r *http.Request) {
	var filter store.ItemFilter
	if v := r.URL.Query().Get("status"); v != "" {
		st := domain.Status(v)
		if !st.Valid() {
			writeError(w, http.StatusUnprocessableEntity, "unknown status: "+v)
			return
		}
		filter.Status = &st
	}
	if v := r.URL.Query().Get("project_id"); v != "" {
		filter.ProjectID = &v
	}
	items, err := s.items.List(r.Context(), filter)
	if err != nil {
		writeError(w, http.StatusInternalServerError, "internal error")
		return
	}
	dtos, err := s.itemDTOs(r.Context(), items)
	if err != nil {
		writeError(w, http.StatusInternalServerError, "internal error")
		return
	}
	writeJSON(w, http.StatusOK, dtos)
}

type itemCreateReq struct {
	Title        *string  `json:"title"`
	Note         *string  `json:"note"`
	ProjectID    *string  `json:"project_id"`
	Status       *string  `json:"status"`
	DelegatedTo  *string  `json:"delegated_to"`
	SortKey      *float64 `json:"sort_key"`
	SourceItemID *string  `json:"source_item_id"`
}

func (s *server) createItem(w http.ResponseWriter, r *http.Request) {
	var req itemCreateReq
	if !decodeJSON(w, r, &req) {
		return
	}
	if req.Title == nil {
		writeError(w, http.StatusBadRequest, "title is required")
		return
	}
	title := strings.TrimSpace(*req.Title)
	note := ""
	if req.Note != nil {
		note = strings.TrimSpace(*req.Note)
	}
	status := domain.StatusInbox
	if req.Status != nil {
		status = domain.Status(*req.Status)
		if !status.Valid() {
			writeError(w, http.StatusUnprocessableEntity, "unknown status: "+*req.Status)
			return
		}
	}
	if err := domain.ValidateItem(title, note); err != nil {
		writeDomainError(w, err)
		return
	}
	delegatedTo := ""
	if req.DelegatedTo != nil {
		delegatedTo = strings.TrimSpace(*req.DelegatedTo)
	}
	var sortKey float64
	if req.SortKey != nil {
		sortKey = *req.SortKey
	}
	if err := domain.ValidateItemDetail(delegatedTo, sortKey); err != nil {
		writeDomainError(w, err)
		return
	}
	if req.ProjectID != nil {
		if _, err := s.projects.Get(r.Context(), *req.ProjectID); err != nil {
			if errors.Is(err, domain.ErrNotFound) {
				writeError(w, http.StatusUnprocessableEntity, "unknown project_id")
				return
			}
			writeError(w, http.StatusInternalServerError, "internal error")
			return
		}
	}

	created, err := s.items.Create(r.Context(), domain.Item{
		Title:        title,
		Note:         note,
		Status:       status,
		ProjectID:    req.ProjectID,
		DelegatedTo:  delegatedTo,
		SortKey:      sortKey,
		SourceItemID: req.SourceItemID,
	})
	if err != nil {
		writeError(w, http.StatusInternalServerError, "internal error")
		return
	}
	dto, err := s.itemDTOWithContexts(r.Context(), created)
	if err != nil {
		writeError(w, http.StatusInternalServerError, "internal error")
		return
	}
	writeJSON(w, http.StatusCreated, dto)
}

func (s *server) getItem(w http.ResponseWriter, r *http.Request) {
	it, err := s.items.Get(r.Context(), r.PathValue("id"))
	if err != nil {
		writeDomainError(w, err)
		return
	}
	dto, err := s.itemDTOWithContexts(r.Context(), it)
	if err != nil {
		writeError(w, http.StatusInternalServerError, "internal error")
		return
	}
	writeJSON(w, http.StatusOK, dto)
}

func (s *server) patchItem(w http.ResponseWriter, r *http.Request) {
	var raw map[string]json.RawMessage
	if !decodeJSON(w, r, &raw) {
		return
	}
	cur, err := s.items.Get(r.Context(), r.PathValue("id"))
	if err != nil {
		writeDomainError(w, err)
		return
	}

	var patch store.ItemPatch
	newTitle, newNote := cur.Title, cur.Note

	if rm, ok := raw["title"]; ok {
		var v string
		if err := json.Unmarshal(rm, &v); err != nil {
			writeError(w, http.StatusBadRequest, "title must be a string")
			return
		}
		v = strings.TrimSpace(v)
		newTitle = v
		patch.Title = &v
	}
	if rm, ok := raw["note"]; ok {
		var v string
		if err := json.Unmarshal(rm, &v); err != nil {
			writeError(w, http.StatusBadRequest, "note must be a string")
			return
		}
		v = strings.TrimSpace(v)
		newNote = v
		patch.Note = &v
	}
	if patch.Title != nil || patch.Note != nil {
		if err := domain.ValidateItem(newTitle, newNote); err != nil {
			writeDomainError(w, err)
			return
		}
	}

	if rm, ok := raw["status"]; ok {
		var v string
		if err := json.Unmarshal(rm, &v); err != nil {
			writeError(w, http.StatusBadRequest, "status must be a string")
			return
		}
		next := domain.Status(v)
		if !next.Valid() {
			writeError(w, http.StatusUnprocessableEntity, "unknown status: "+v)
			return
		}
		if next != cur.Status && !cur.Status.CanTransitionTo(next) {
			writeError(w, http.StatusUnprocessableEntity,
				"invalid status transition: "+string(cur.Status)+" -> "+string(next))
			return
		}
		patch.Status = &next
	}

	if rm, ok := raw["project_id"]; ok {
		if string(rm) == "null" {
			patch.ClearProjectID = true
		} else {
			var v string
			if err := json.Unmarshal(rm, &v); err != nil {
				writeError(w, http.StatusBadRequest, "project_id must be a string or null")
				return
			}
			if _, err := s.projects.Get(r.Context(), v); err != nil {
				if errors.Is(err, domain.ErrNotFound) {
					writeError(w, http.StatusUnprocessableEntity, "unknown project_id")
					return
				}
				writeError(w, http.StatusInternalServerError, "internal error")
				return
			}
			patch.ProjectID = &v
		}
	}

	if rm, ok := raw["delegated_to"]; ok {
		var v string
		if err := json.Unmarshal(rm, &v); err != nil {
			writeError(w, http.StatusBadRequest, "delegated_to must be a string")
			return
		}
		v = strings.TrimSpace(v)
		patch.DelegatedTo = &v
	}
	if rm, ok := raw["sort_key"]; ok {
		var v float64
		if err := json.Unmarshal(rm, &v); err != nil {
			writeError(w, http.StatusBadRequest, "sort_key must be a number")
			return
		}
		patch.SortKey = &v
	}
	if rm, ok := raw["source_item_id"]; ok {
		if string(rm) == "null" {
			patch.ClearSourceItemID = true
		} else {
			var v string
			if err := json.Unmarshal(rm, &v); err != nil {
				writeError(w, http.StatusBadRequest, "source_item_id must be a string or null")
				return
			}
			patch.SourceItemID = &v
		}
	}
	if patch.DelegatedTo != nil || patch.SortKey != nil {
		dt := cur.DelegatedTo
		if patch.DelegatedTo != nil {
			dt = *patch.DelegatedTo
		}
		sk := cur.SortKey
		if patch.SortKey != nil {
			sk = *patch.SortKey
		}
		if err := domain.ValidateItemDetail(dt, sk); err != nil {
			writeDomainError(w, err)
			return
		}
	}

	updated, err := s.items.Update(r.Context(), cur.Id, patch)
	if err != nil {
		writeDomainError(w, err)
		return
	}
	dto, err := s.itemDTOWithContexts(r.Context(), updated)
	if err != nil {
		writeError(w, http.StatusInternalServerError, "internal error")
		return
	}
	writeJSON(w, http.StatusOK, dto)
}

func (s *server) deleteItem(w http.ResponseWriter, r *http.Request) {
	if err := s.items.SoftDelete(r.Context(), r.PathValue("id")); err != nil {
		writeDomainError(w, err)
		return
	}
	w.WriteHeader(http.StatusNoContent)
}

func (s *server) linkContext(w http.ResponseWriter, r *http.Request) {
	err := s.links.Link(r.Context(), r.PathValue("id"), r.PathValue("context_id"))
	if err != nil {
		writeDomainError(w, err)
		return
	}
	w.WriteHeader(http.StatusNoContent)
}

func (s *server) unlinkContext(w http.ResponseWriter, r *http.Request) {
	err := s.links.Unlink(r.Context(), r.PathValue("id"), r.PathValue("context_id"))
	if err != nil {
		writeDomainError(w, err)
		return
	}
	w.WriteHeader(http.StatusNoContent)
}
