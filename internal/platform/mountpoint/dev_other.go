//go:build !unix

package mountpoint

func deviceOf(string) (uint64, error) { return 0, errUnsupported }
