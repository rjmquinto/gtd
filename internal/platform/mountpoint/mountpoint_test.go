package mountpoint

import (
	"errors"
	"os"
	"path/filepath"
	"runtime"
	"strings"
	"testing"
)

func fake(t *testing.T, devs map[string]uint64) {
	t.Helper()
	old := devOf
	t.Cleanup(func() { devOf = old })
	devOf = func(p string) (uint64, error) {
		d, ok := devs[p]
		if !ok {
			return 0, os.ErrNotExist
		}
		return d, nil
	}
}

func TestRequireAcceptsAMountedPath(t *testing.T) {
	fake(t, map[string]uint64{"/handoff": 2, "/": 1})
	if err := Require("/handoff/", "HANDOFF_MOUNT"); err != nil {
		t.Fatal(err)
	}
}

func TestRequireRefusesAPathOnItsParentsDevice(t *testing.T) {
	fake(t, map[string]uint64{"/handoff": 1, "/": 1})
	err := Require("/handoff", "HANDOFF_MOUNT")
	if err == nil || !strings.Contains(err.Error(), "not a mounted volume") || !strings.Contains(err.Error(), "HANDOFF_MOUNT=/handoff") {
		t.Fatalf("Require = %v", err)
	}
}

func TestRequireRefusesAMissingPath(t *testing.T) {
	fake(t, map[string]uint64{"/": 1})
	if err := Require("/handoff", "HANDOFF_MOUNT"); !errors.Is(err, os.ErrNotExist) {
		t.Fatalf("Require = %v", err)
	}
}

func TestRequireOnTheRealFileSystem(t *testing.T) {
	if runtime.GOOS != "linux" {
		t.Skip("st_dev semantics checked on Linux")
	}
	// A plain folder in the temp dir is on its parent's device.
	dir := filepath.Join(t.TempDir(), "handoff")
	if err := os.Mkdir(dir, 0o755); err != nil {
		t.Fatal(err)
	}
	if err := Require(dir, "HANDOFF_MOUNT"); err == nil {
		t.Fatal("a plain folder passed as a mount point")
	}
	// /proc is always its own mount on Linux.
	if err := Require("/proc", "HANDOFF_MOUNT"); err != nil {
		t.Fatalf("/proc: %v", err)
	}
}
