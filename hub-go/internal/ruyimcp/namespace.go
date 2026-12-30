package ruyimcp

import (
	"crypto/sha256"
	"encoding/hex"
)

// mcpNamespace matches the desktop catalog's ap_<sha256(serverId)[:24]> naming.
func mcpNamespace(serverID string) string {
	sum := sha256.Sum256([]byte(serverID))
	return "ap_" + hex.EncodeToString(sum[:])[:24]
}
