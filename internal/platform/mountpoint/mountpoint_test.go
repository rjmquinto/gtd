package mountpoint

import (
	"errors"
	"os"
	"path/filepath"
	"runtime"
	"strings"
	"testing"
)

// fake fakes st_dev, with no readable mount table (as off Linux).
func fake(t *testing.T, devs map[string]uint64) {
	t.Helper()
	fakeMountinfo(t, "", os.ErrNotExist)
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

func fakeMountinfo(t *testing.T, table string, err error) {
	t.Helper()
	old := readMountinfo
	t.Cleanup(func() { readMountinfo = old })
	readMountinfo = func() ([]byte, error) { return []byte(table), err }
}

const mountinfo = `22 1 0:21 / / rw,relatime - overlay overlay rw
41 22 8:1 /var/lib/docker/volumes/gtd_handoff/_data /handoff rw,relatime - ext4 /dev/sda1 rw
42 22 8:1 /srv/my\040notes /my\040dir rw,relatime - ext4 /dev/sda1 rw
`

// Under Docker's vfs driver a volume can share its parent's st_dev; the
// mount table still lists it.
func TestRequireTrustsTheMountTableOverStDev(t *testing.T) {
	devs := map[string]uint64{"/handoff": 1, "/my dir": 1, "/other": 1, "/": 1}
	fake(t, devs)
	fakeMountinfo(t, mountinfo, nil)
	if err := Require("/handoff", "HANDOFF_MOUNT"); err != nil {
		t.Fatalf("/handoff listed: %v", err)
	}
	if err := Require("/my dir", "HANDOFF_MOUNT"); err != nil {
		t.Fatalf("escaped path listed: %v", err)
	}
	if err := Require("/other", "HANDOFF_MOUNT"); err == nil || !strings.Contains(err.Error(), "not a mounted volume") {
		t.Fatalf("/other, neither listed nor on its own device: %v", err)
	}
}

func TestRequireFallsBackToStDevWhenTheTableHasNoEntry(t *testing.T) {
	fake(t, map[string]uint64{"/handoff": 2, "/": 1})
	fakeMountinfo(t, "22 1 0:21 / / rw - overlay overlay rw\n", nil)
	if err := Require("/handoff", "HANDOFF_MOUNT"); err != nil {
		t.Fatal(err)
	}
}

func TestUnescapeOctal(t *testing.T) {
	for in, want := range map[string]string{`/a\040b`: "/a b", `/t\011`: "/t\t", `/b\134c`: `/b\c`, `/plain`: "/plain", `/bad\04`: `/bad\04`} {
		if got := unescapeOctal(in); got != want {
			t.Errorf("unescapeOctal(%q) = %q, want %q", in, got, want)
		}
	}
}
