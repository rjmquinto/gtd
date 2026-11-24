// Package authhttp is the HTTP side of the shared auth library: the login,
// logout and device endpoints under /api/auth/, and the bearer-token
// middleware every app wraps its own routes in. Moved from gtd's api package
// in M28 with no change in behaviour: the same routes, the same status codes,
// the same {"error": msg} JSON and messages, the same per-user and per-IP
// login limiting.
package authhttp

import (
	"context"
	"encoding/json"
	"errors"
	"math"
	"net"
	"net/http"
	"strconv"
	"strings"

	"gitea.internal.joshquinto.com/josh/gtd/internal/platform/auth"
)

// Handlers serves /api/auth/* over one auth store and login limiter.
type Handlers struct {
	store   *auth.Store
	limiter *auth.Limiter
}

// New returns the auth handlers over store and limiter.
func New(store *auth.Store, limiter *auth.Limiter) *Handlers {
	return &Handlers{store: store, limiter: limiter}
}

// Mount registers the five /api/auth routes on mux. Login is public; the
// rest require a bearer token.
func (h *Handlers) Mount(mux *http.ServeMux) {
	mux.HandleFunc("POST /api/auth/login", h.login)
	mux.Handle("POST /api/auth/logout", h.RequireAuth(http.HandlerFunc(h.logout)))
	mux.Handle("GET /api/auth/tokens", h.RequireAuth(http.HandlerFunc(h.listTokens)))
	mux.Handle("DELETE /api/auth/tokens/{id}", h.RequireAuth(http.HandlerFunc(h.revokeToken)))
	mux.Handle("POST /api/auth/tokens/revoke-all", h.RequireAuth(http.HandlerFunc(h.revokeAllTokens)))
}

func writeJSON(w http.ResponseWriter, code int, v any) {
	w.Header().Set("Content-Type", "application/json; charset=utf-8")
	w.WriteHeader(code)
	_ = json.NewEncoder(w).Encode(v)
}

func writeError(w http.ResponseWriter, code int, msg string) {
	writeJSON(w, code, map[string]string{"error": msg})
}

func decodeJSON(w http.ResponseWriter, r *http.Request, dst any) bool {
	if err := json.NewDecoder(r.Body).Decode(dst); err != nil {
		writeError(w, http.StatusBadRequest, "malformed JSON body")
		return false
	}
	return true
}

type ctxKey int

const tokenIDKey ctxKey = 0

// ClientIP returns the caller's address: CF-Connecting-IP when present (the app
// sits behind a Cloudflare tunnel), otherwise the RemoteAddr host.
func ClientIP(r *http.Request) string {
	if v := r.Header.Get("CF-Connecting-IP"); v != "" {
		return strings.TrimSpace(v)
	}
	host, _, err := net.SplitHostPort(r.RemoteAddr)
	if err != nil {
		return r.RemoteAddr
	}
	return host
}

// RequireAuth rejects requests without a valid bearer token and stashes the
// token id in the request context.
func (h *Handlers) RequireAuth(next http.Handler) http.Handler {
	return http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		header := r.Header.Get("Authorization")
		plain, ok := strings.CutPrefix(header, "Bearer ")
		if !ok || strings.TrimSpace(plain) == "" {
			writeError(w, http.StatusUnauthorized, "missing bearer token")
			return
		}
		tok, err := h.store.LookupToken(r.Context(), auth.HashToken(strings.TrimSpace(plain)))
		if errors.Is(err, auth.ErrTokenNotFound) {
			writeError(w, http.StatusUnauthorized, "invalid or revoked token")
			return
		}
		if err != nil {
			writeError(w, http.StatusInternalServerError, "internal error")
			return
		}
		// M1: refresh last_used_at on every authenticated request. A real
		// throttle lands with the sync work in M2.
		_ = h.store.TouchToken(r.Context(), tok.ID)
		ctx := context.WithValue(r.Context(), tokenIDKey, tok.ID)
		next.ServeHTTP(w, r.WithContext(ctx))
	})
}

func TokenID(ctx context.Context) string {
	id, _ := ctx.Value(tokenIDKey).(string)
	return id
}

type loginReq struct {
	Username   string `json:"username"`
	Password   string `json:"password"`
	DeviceName string `json:"device_name"`
}

func (h *Handlers) login(w http.ResponseWriter, r *http.Request) {
	var req loginReq
	if !decodeJSON(w, r, &req) {
		return
	}
	if req.Username == "" || req.Password == "" {
		writeError(w, http.StatusBadRequest, "username and password are required")
		return
	}

	userKey := "user:" + req.Username
	ipKey := "ip:" + ClientIP(r)
	for _, key := range []string{userKey, ipKey} {
		if ok, retryAfter := h.limiter.Allowed(key); !ok {
			secs := int(math.Ceil(retryAfter.Seconds()))
			if secs < 1 {
				secs = 1
			}
			w.Header().Set("Retry-After", strconv.Itoa(secs))
			writeError(w, http.StatusTooManyRequests, "too many login attempts, try again later")
			return
		}
	}

	acct, err := h.store.GetAccount(r.Context())
	valid := false
	if err == nil && req.Username == acct.Username {
		if match, verr := auth.Verify(acct.PasswordHash, req.Password); verr == nil && match {
			valid = true
		}
	}
	if !valid {
		h.limiter.RecordFailure(userKey)
		h.limiter.RecordFailure(ipKey)
		writeError(w, http.StatusUnauthorized, "invalid credentials")
		return
	}

	h.limiter.RecordSuccess(userKey)
	h.limiter.RecordSuccess(ipKey)

	plain, hash := auth.NewToken()
	id, err := h.store.CreateToken(r.Context(), hash, req.DeviceName)
	if err != nil {
		writeError(w, http.StatusInternalServerError, "internal error")
		return
	}
	writeJSON(w, http.StatusOK, map[string]string{
		"token":       plain,
		"device_name": req.DeviceName,
		"id":          id,
	})
}

func (h *Handlers) logout(w http.ResponseWriter, r *http.Request) {
	if err := h.store.RevokeToken(r.Context(), TokenID(r.Context())); err != nil &&
		!errors.Is(err, auth.ErrTokenNotFound) {
		writeError(w, http.StatusInternalServerError, "internal error")
		return
	}
	w.WriteHeader(http.StatusNoContent)
}

type tokenDTO struct {
	ID         string  `json:"id"`
	DeviceName string  `json:"device_name"`
	CreatedAt  string  `json:"created_at"`
	LastUsedAt *string `json:"last_used_at"`
}

func (h *Handlers) listTokens(w http.ResponseWriter, r *http.Request) {
	toks, err := h.store.ListTokens(r.Context())
	if err != nil {
		writeError(w, http.StatusInternalServerError, "internal error")
		return
	}
	out := make([]tokenDTO, 0, len(toks))
	for _, t := range toks {
		out = append(out, tokenDTO{
			ID:         t.ID,
			DeviceName: t.DeviceName,
			CreatedAt:  t.CreatedAt,
			LastUsedAt: t.LastUsedAt,
		})
	}
	writeJSON(w, http.StatusOK, out)
}

func (h *Handlers) revokeToken(w http.ResponseWriter, r *http.Request) {
	err := h.store.RevokeToken(r.Context(), r.PathValue("id"))
	if errors.Is(err, auth.ErrTokenNotFound) {
		writeError(w, http.StatusNotFound, "not found")
		return
	}
	if err != nil {
		writeError(w, http.StatusInternalServerError, "internal error")
		return
	}
	w.WriteHeader(http.StatusNoContent)
}

func (h *Handlers) revokeAllTokens(w http.ResponseWriter, r *http.Request) {
	if err := h.store.RevokeAllTokens(r.Context()); err != nil {
		writeError(w, http.StatusInternalServerError, "internal error")
		return
	}
	w.WriteHeader(http.StatusNoContent)
}
