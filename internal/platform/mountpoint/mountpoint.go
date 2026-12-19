// Package mountpoint refuses a path that is not a mounted volume (M37).
//
// The Docker image declares no VOLUME for the shared GTD hand-off folder,
// and sets HANDOFF_MOUNT=/handoff: gtdd and stratad then call Require, so a
// container started without the handoff volume refuses to start instead of
// writing (or reading) references in a folder the other app cannot see.
package mountpoint

import (
	"errors"
	"fmt"
	"os"
	"path/filepath"
	"strconv"
	"strings"
)

// errUnsupported: this platform cannot tell (no st_dev); Require passes.
var errUnsupported = errors.New("mount points cannot be checked on this platform")

// devOf returns the device a path lives on, and readMountinfo the
// process's mount table (Linux). Variables, so tests can fake a mount.
var (
	devOf         = deviceOf
	readMountinfo = func() ([]byte, error) { return os.ReadFile("/proc/self/mountinfo") }
)

// listedMount reports whether path is a mount point in /proc/self/mountinfo
// (its fifth field, with \NNN octal escapes); false when it is not, or the
// table cannot be read (not Linux, no /proc).
func listedMount(path string) bool {
	b, err := readMountinfo()
	if err != nil {
		return false
	}
	for _, line := range strings.Split(string(b), "\n") {
		fs := strings.Fields(line)
		if len(fs) >= 5 && filepath.Clean(unescapeOctal(fs[4])) == path {
			return true
		}
	}
	return false
}

// unescapeOctal undoes mountinfo's \NNN octal escapes (for a space, a tab,
// a newline or a backslash in a path).
func unescapeOctal(s string) string {
	if !strings.Contains(s, `\`) {
		return s
	}
	var b strings.Builder
	for i := 0; i < len(s); i++ {
		if s[i] == '\\' && i+4 <= len(s) {
			if n, err := strconv.ParseUint(s[i+1:i+4], 8, 8); err == nil {
				b.WriteByte(byte(n))
				i += 3
				continue
			}
		}
		b.WriteByte(s[i])
	}
	return b.String()
}

// Require returns nil when path is a mount point: listed as one in
// /proc/self/mountinfo (Linux; symlinks in path resolved first), or else
// on another device (st_dev) than its parent. The table comes first because
// some storage drivers (Docker's vfs) can give a volume its parent's
// st_dev; st_dev is the fallback where the table cannot be read. A Docker
// volume or bind mount is listed, so an unmounted path fails. envName
// names the setting in the error.
func Require(path, envName string) error {
	path = filepath.Clean(path)
	real := path
	if r, err := filepath.EvalSymlinks(path); err == nil {
		real = r
	}
	if listedMount(real) {
		return nil
	}
	d, err := devOf(path)
	if errors.Is(err, errUnsupported) {
		return nil
	}
	if err != nil {
		return fmt.Errorf("%s=%s: %w", envName, path, err)
	}
	pd, err := devOf(filepath.Dir(path))
	if err != nil {
		return fmt.Errorf("%s=%s: %w", envName, path, err)
	}
	if d == pd {
		return fmt.Errorf("%s is not a mounted volume (%s=%s): mount the shared handoff volume there (compose.yml mounts handoff:%s on gtdd and strata); refusing to start, so no reference is handed off into a folder the other app cannot see", path, envName, path, path)
	}
	return nil
}
