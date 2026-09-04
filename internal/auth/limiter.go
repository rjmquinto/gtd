package auth

import (
	"sync"
	"time"
)

const (
	limiterThreshold = 5               // consecutive failures before locking
	limiterBaseDelay = 1 * time.Second // first lock duration
	limiterMaxDelay  = 5 * time.Minute // cap
	limiterStaleAge  = 1 * time.Hour   // drop entries untouched this long
)

type limiterEntry struct {
	failures int
	lockedAt time.Time
	seen     time.Time
}

// Limiter is an in-memory login throttle keyed by an arbitrary string (the
// caller uses "user:<name>" and "ip:<addr>"). After limiterThreshold
// consecutive failures a key is locked with exponential backoff.
type Limiter struct {
	mu  sync.Mutex
	now func() time.Time // swappable for tests
	m   map[string]*limiterEntry
}

// NewLimiter returns a ready Limiter.
func NewLimiter() *Limiter {
	return &Limiter{now: time.Now, m: make(map[string]*limiterEntry)}
}

// Allowed reports whether an attempt for key may proceed. When locked it
// returns false and the remaining wait.
func (l *Limiter) Allowed(key string) (bool, time.Duration) {
	l.mu.Lock()
	defer l.mu.Unlock()
	e := l.m[key]
	if e == nil {
		return true, 0
	}
	e.seen = l.now()
	if e.failures < limiterThreshold {
		return true, 0
	}
	until := e.lockedAt.Add(l.backoff(e.failures))
	if remaining := until.Sub(l.now()); remaining > 0 {
		return false, remaining
	}
	return true, 0
}

// RecordFailure registers a failed attempt for key.
func (l *Limiter) RecordFailure(key string) {
	l.mu.Lock()
	defer l.mu.Unlock()
	e := l.m[key]
	if e == nil {
		e = &limiterEntry{}
		l.m[key] = e
	}
	e.failures++
	e.lockedAt = l.now()
	e.seen = l.now()
}

// RecordSuccess clears all throttle state for key.
func (l *Limiter) RecordSuccess(key string) {
	l.mu.Lock()
	defer l.mu.Unlock()
	delete(l.m, key)
}

// Cleanup drops entries not seen within limiterStaleAge.
func (l *Limiter) Cleanup() {
	l.mu.Lock()
	defer l.mu.Unlock()
	cutoff := l.now().Add(-limiterStaleAge)
	for k, e := range l.m {
		if e.seen.Before(cutoff) {
			delete(l.m, k)
		}
	}
}

// backoff returns the lock duration for a given failure count:
// base * 2^(failures-threshold), capped at limiterMaxDelay.
func (l *Limiter) backoff(failures int) time.Duration {
	d := limiterBaseDelay
	for i := 0; i < failures-limiterThreshold; i++ {
		d *= 2
		if d >= limiterMaxDelay {
			return limiterMaxDelay
		}
	}
	return d
}
