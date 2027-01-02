//go:build !linux

package socket

import "syscall"

func tcpPingDialControl(_, _ string, _ syscall.RawConn) error {
	return nil
}
