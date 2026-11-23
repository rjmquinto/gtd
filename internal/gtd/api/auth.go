package api

import (
	"context"
	"errors"
	"math"
	"net"
	"net/http"
	"strconv"
	"strings"

	"gitea.internal.joshquinto.com/josh/gtd/internal/platform/auth"
)

type ctxKey int

const tokenIDKey ctxKey = 0

// clientIP returns the caller's address: CF-Connecting-IP when present (the app
// sits behind a Cloudflare tunnel), otherwise the RemoteAddr host.
func clientIP(r *http.Request) string {
	if v := r.Header.Get("CF-Connecting-IP"); v != "" {
		return strings.TrimSpace(v)
	}
	host, _, err := net.SplitHostPort(r.RemoteAddr)
	if err != nil {
		return r.RemoteAddr
	}
	return host
}

// requireAuth rejects requests without a valid bearer token and stashes the
// token id in the request context.
func (s *server) requireAuth(next http.Handler) http.Handler {
	return http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		header := r.Header.Get("Authorization")
		plain, ok := strings.CutPrefix(header, "Bearer ")
		if !ok || strings.TrimSpace(plain) == "" {
			writeError(w, http.StatusUnauthorized, "missing bearer token")
			return
		}
		tok, err := s.auth.LookupToken(r.Context(), auth.HashToken(strings.TrimSpace(plain)))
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
		_ = s.auth.TouchToken(r.Context(), tok.ID)
		ctx := context.WithValue(r.Context(), tokenIDKey, tok.ID)
		next.ServeHTTP(w, r.WithContext(ctx))
	})
}

func tokenID(ctx context.Context) string {
	id, _ := ctx.Value(tokenIDKey).(string)
	return id
}

type loginReq struct {
	Username   string `json:"username"`
	Password   string `json:"password"`
	DeviceName string `json:"device_name"`
}

func (s *server) login(w http.ResponseWriter, r *http.Request) {
	var req loginReq
	if !decodeJSON(w, r, &req) {
		return
	}
	if req.Username == "" || req.Password == "" {
		writeError(w, http.StatusBadRequest, "username and password are required")
		return
	}

	userKey := "user:" + req.Username
	ipKey := "ip:" + clientIP(r)
	for _, key := range []string{userKey, ipKey} {
		if ok, retryAfter := s.limiter.Allowed(key); !ok {
			secs := int(math.Ceil(retryAfter.Seconds()))
			if secs < 1 {
				secs = 1
			}
			w.Header().Set("Retry-After", strconv.Itoa(secs))
			writeError(w, http.StatusTooManyRequests, "too many login attempts, try again later")
			return
		}
	}

	acct, err := s.auth.GetAccount(r.Context())
	valid := false
	if err == nil && req.Username == acct.Username {
		if match, verr := auth.Verify(acct.PasswordHash, req.Password); verr == nil && match {
			valid = true
		}
	}
	if !valid {
		s.limiter.RecordFailure(userKey)
		s.limiter.RecordFailure(ipKey)
		writeError(w, http.StatusUnauthorized, "invalid credentials")
		return
	}

	s.limiter.RecordSuccess(userKey)
	s.limiter.RecordSuccess(ipKey)

	plain, hash := auth.NewToken()
	id, err := s.auth.CreateToken(r.Context(), hash, req.DeviceName)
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

func (s *server) logout(w http.ResponseWriter, r *http.Request) {
	if err := s.auth.RevokeToken(r.Context(), tokenID(r.Context())); err != nil &&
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

func (s *server) listTokens(w http.ResponseWriter, r *http.Request) {
	toks, err := s.auth.ListTokens(r.Context())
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

func (s *server) revokeToken(w http.ResponseWriter, r *http.Request) {
	err := s.auth.RevokeToken(r.Context(), r.PathValue("id"))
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

func (s *server) revokeAllTokens(w http.ResponseWriter, r *http.Request) {
	if err := s.auth.RevokeAllTokens(r.Context()); err != nil {
		writeError(w, http.StatusInternalServerError, "internal error")
		return
	}
	w.WriteHeader(http.StatusNoContent)
}
