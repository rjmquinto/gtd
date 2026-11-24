package api

import (
	"net/http"
	"strings"

	"gitea.internal.joshquinto.com/josh/gtd/internal/gtd/domain"
	"gitea.internal.joshquinto.com/josh/gtd/internal/gtd/store"
)

func (s *server) listContexts(w http.ResponseWriter, r *http.Request) {
	cs, err := s.contexts.List(r.Context())
	if err != nil {
		writeError(w, http.StatusInternalServerError, "internal error")
		return
	}
	out := make([]contextDTO, 0, len(cs))
	for _, c := range cs {
		out = append(out, toContextDTO(c))
	}
	writeJSON(w, http.StatusOK, out)
}

type contextReq struct {
	Name *string `json:"name"`
}

func (s *server) createContext(w http.ResponseWriter, r *http.Request) {
	var req contextReq
	if !decodeJSON(w, r, &req) {
		return
	}
	if req.Name == nil {
		writeError(w, http.StatusBadRequest, "name is required")
		return
	}
	name := strings.TrimSpace(*req.Name)
	if err := domain.ValidateContext(name); err != nil {
		writeDomainError(w, err)
		return
	}
	created, err := s.contexts.Create(r.Context(), domain.Context{Name: name})
	if err != nil {
		writeDomainError(w, err)
		return
	}
	writeJSON(w, http.StatusCreated, toContextDTO(created))
}

func (s *server) patchContext(w http.ResponseWriter, r *http.Request) {
	var req contextReq
	if !decodeJSON(w, r, &req) {
		return
	}
	var patch store.ContextPatch
	if req.Name != nil {
		name := strings.TrimSpace(*req.Name)
		if err := domain.ValidateContext(name); err != nil {
			writeDomainError(w, err)
			return
		}
		patch.Name = &name
	}
	updated, err := s.contexts.Update(r.Context(), r.PathValue("id"), patch)
	if err != nil {
		writeDomainError(w, err)
		return
	}
	writeJSON(w, http.StatusOK, toContextDTO(updated))
}

func (s *server) deleteContext(w http.ResponseWriter, r *http.Request) {
	if err := s.contexts.SoftDelete(r.Context(), r.PathValue("id")); err != nil {
		writeDomainError(w, err)
		return
	}
	w.WriteHeader(http.StatusNoContent)
}
