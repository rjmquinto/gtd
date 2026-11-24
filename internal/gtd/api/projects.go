package api

import (
	"encoding/json"
	"net/http"
	"strings"

	"gitea.internal.joshquinto.com/josh/gtd/internal/gtd/domain"
	"gitea.internal.joshquinto.com/josh/gtd/internal/gtd/store"
)

func (s *server) listProjects(w http.ResponseWriter, r *http.Request) {
	var filter store.ProjectFilter
	if v := r.URL.Query().Get("status"); v != "" {
		st := domain.ProjectStatus(v)
		if !st.Valid() {
			writeError(w, http.StatusUnprocessableEntity, "unknown status: "+v)
			return
		}
		filter.Status = &st
	}
	projects, err := s.projects.List(r.Context(), filter)
	if err != nil {
		writeError(w, http.StatusInternalServerError, "internal error")
		return
	}
	out := make([]projectDTO, 0, len(projects))
	for _, p := range projects {
		out = append(out, toProjectDTO(p))
	}
	writeJSON(w, http.StatusOK, out)
}

type projectCreateReq struct {
	Title        *string `json:"title"`
	Outcome      *string `json:"outcome"`
	Note         *string `json:"note"`
	Status       *string `json:"status"`
	SourceItemID *string `json:"source_item_id"`
}

func (s *server) createProject(w http.ResponseWriter, r *http.Request) {
	var req projectCreateReq
	if !decodeJSON(w, r, &req) {
		return
	}
	if req.Title == nil {
		writeError(w, http.StatusBadRequest, "title is required")
		return
	}
	title := strings.TrimSpace(*req.Title)
	outcome := ""
	if req.Outcome != nil {
		outcome = strings.TrimSpace(*req.Outcome)
	}
	note := ""
	if req.Note != nil {
		note = strings.TrimSpace(*req.Note)
	}
	status := domain.ProjectActive
	if req.Status != nil {
		status = domain.ProjectStatus(*req.Status)
		if !status.Valid() {
			writeError(w, http.StatusUnprocessableEntity, "unknown status: "+*req.Status)
			return
		}
	}
	if err := domain.ValidateProject(title, outcome, note); err != nil {
		writeDomainError(w, err)
		return
	}
	created, err := s.projects.Create(r.Context(), domain.Project{
		Title:        title,
		Outcome:      outcome,
		Note:         note,
		Status:       status,
		SourceItemID: req.SourceItemID,
	})
	if err != nil {
		writeError(w, http.StatusInternalServerError, "internal error")
		return
	}
	writeJSON(w, http.StatusCreated, toProjectDTO(created))
}

func (s *server) getProject(w http.ResponseWriter, r *http.Request) {
	p, err := s.projects.Get(r.Context(), r.PathValue("id"))
	if err != nil {
		writeDomainError(w, err)
		return
	}
	writeJSON(w, http.StatusOK, toProjectDTO(p))
}

func (s *server) patchProject(w http.ResponseWriter, r *http.Request) {
	var raw map[string]json.RawMessage
	if !decodeJSON(w, r, &raw) {
		return
	}
	cur, err := s.projects.Get(r.Context(), r.PathValue("id"))
	if err != nil {
		writeDomainError(w, err)
		return
	}

	var patch store.ProjectPatch
	newTitle, newOutcome, newNote := cur.Title, cur.Outcome, cur.Note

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
	if rm, ok := raw["outcome"]; ok {
		var v string
		if err := json.Unmarshal(rm, &v); err != nil {
			writeError(w, http.StatusBadRequest, "outcome must be a string")
			return
		}
		v = strings.TrimSpace(v)
		newOutcome = v
		patch.Outcome = &v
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
	if patch.Title != nil || patch.Outcome != nil || patch.Note != nil {
		if err := domain.ValidateProject(newTitle, newOutcome, newNote); err != nil {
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
		st := domain.ProjectStatus(v)
		if !st.Valid() {
			writeError(w, http.StatusUnprocessableEntity, "unknown status: "+v)
			return
		}
		patch.Status = &st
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

	updated, err := s.projects.Update(r.Context(), cur.Id, patch)
	if err != nil {
		writeDomainError(w, err)
		return
	}
	writeJSON(w, http.StatusOK, toProjectDTO(updated))
}

func (s *server) deleteProject(w http.ResponseWriter, r *http.Request) {
	if err := s.projects.SoftDelete(r.Context(), r.PathValue("id")); err != nil {
		writeDomainError(w, err)
		return
	}
	w.WriteHeader(http.StatusNoContent)
}

func (s *server) listProjectItems(w http.ResponseWriter, r *http.Request) {
	id := r.PathValue("id")
	if _, err := s.projects.Get(r.Context(), id); err != nil {
		writeDomainError(w, err)
		return
	}
	items, err := s.projects.ListItems(r.Context(), id)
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
