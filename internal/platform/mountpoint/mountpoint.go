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
	"path/filepath"
)

// errUnsupported: this platform cannot tell (no st_dev); Require passes.
var errUnsupported = errors.New("mount points cannot be checked on this platform")

// devOf returns the device a path lives on. A variable, so tests can fake
// a mount.
var devOf = deviceOf

// Require returns nil when path is a mount point: its device (st_dev)
// differs from its parent's. A Docker volume or bind mount is on another
// device than the container's root file system, so an unmounted path fails.
// envName names the setting in the error.
func Require(path, envName string) error {
	path = filepath.Clean(path)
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
