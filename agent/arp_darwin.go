//go:build darwin

package main

import (
	"fmt"
	"net"
	"syscall"
)

// nativeARP reads the kernel's IP→MAC table through the routing socket
// (sysctl NET_RT_FLAGS/RTF_LLINFO) — the same data `arp -an` prints, without
// depending on the arp binary, PATH or its output format. Read-only, no root.
func nativeARP() map[string]string {
	table := map[string]string{}
	rib, err := syscall.RouteRIB(syscall.NET_RT_FLAGS, syscall.RTF_LLINFO)
	if err != nil {
		return table
	}
	msgs, err := syscall.ParseRoutingMessage(rib)
	if err != nil {
		return table
	}
	for _, m := range msgs {
		rm, ok := m.(*syscall.RouteMessage)
		if !ok {
			continue
		}
		sas, err := syscall.ParseRoutingSockaddr(rm)
		if err != nil || len(sas) <= syscall.RTAX_GATEWAY {
			continue
		}
		dst, ok1 := sas[syscall.RTAX_DST].(*syscall.SockaddrInet4)
		link, ok2 := sas[syscall.RTAX_GATEWAY].(*syscall.SockaddrDatalink)
		if !ok1 || !ok2 || link.Alen != 6 {
			continue
		}
		start := int(link.Nlen)
		if start+6 > len(link.Data) {
			continue
		}
		var mac [6]byte
		for i := 0; i < 6; i++ {
			mac[i] = byte(link.Data[start+i])
		}
		table[net.IP(dst.Addr[:]).String()] = fmt.Sprintf("%02x:%02x:%02x:%02x:%02x:%02x", mac[0], mac[1], mac[2], mac[3], mac[4], mac[5])
	}
	return table
}
