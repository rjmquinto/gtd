//go:build unix

package mountpoint

import (
	"fmt"
	"os"
	"syscall"
)

func deviceOf(path string) (uint64, error) {
	st, err := os.Stat(path)
	if err != nil {
		return 0, err
	}
	sys, ok := st.Sys().(*syscall.Stat_t)
	if !ok {
		return 0, fmt.Errorf("%s: no device number", path)
	}
	return uint64(sys.Dev), nil //nolint:unconvert // int32 on some platforms
}
