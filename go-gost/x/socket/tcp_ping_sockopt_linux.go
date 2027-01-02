//go:build linux

package socket

import "syscall"

// tcpPingDialControl disables kernel TCP SYN retransmissions (TCP_SYNCNT=1)
// during latency probes so a dropped SYN is reported immediately as packet loss
// rather than silently succeeding +1000ms or +3000ms later as a fake latency spike.
func tcpPingDialControl(_, _ string, c syscall.RawConn) error {
	_ = c.Control(func(fd uintptr) {
		_ = syscall.SetsockoptInt(int(fd), syscall.IPPROTO_TCP, syscall.TCP_SYNCNT, 1)
	})
	return nil
}
