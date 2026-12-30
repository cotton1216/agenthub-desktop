package store

import (
	"crypto/rand"
	"crypto/sha256"
	"crypto/subtle"
	"encoding/base64"
	"encoding/hex"
	"regexp"
	"strings"
	"unicode/utf16"

	"golang.org/x/crypto/scrypt"
)

// 与 Node 版一致的校验正则。
var (
	reHex64       = regexp.MustCompile(`^[a-f0-9]{64}$`)
	reSafeID      = regexp.MustCompile(`^[A-Za-z0-9:_.-]{1,200}$`)
	reAccountID   = regexp.MustCompile(`^[A-Za-z0-9_.@-]{1,80}$`)
	reUsername    = regexp.MustCompile(`^[a-z0-9_.@-]{2,64}$`)
	reRawSourceID = regexp.MustCompile(`^raw:[A-Za-z0-9_-]{1,40}:[A-Za-z0-9]{8,80}$`)
	reClientMsgID = regexp.MustCompile(`^[A-Za-z0-9_.:-]{8,120}$`)
)

// Node scryptSync 默认参数：N=16384, r=8, p=1, keylen=32, maxmem=32MiB。
const (
	scryptN = 16384
	scryptR = 8
	scryptP = 1
	scryptK = 32
)

// DUMMY_SALT 用于用户不存在时仍跑一次 scrypt，避免时间侧信道泄露账号是否存在。
const dummySalt = "0123456789abcdef0123456789abcdef"

func sha256HexBytes(b []byte) string {
	sum := sha256.Sum256(b)
	return hex.EncodeToString(sum[:])
}

func sha256HexString(s string) string {
	return sha256HexBytes([]byte(s))
}

func randomBytes(n int) []byte {
	b := make([]byte, n)
	if _, err := rand.Read(b); err != nil {
		// crypto/rand 失败属于系统级故障，直接 panic 比静默降级安全。
		panic(err)
	}
	return b
}

func randomHex(nBytes int) string {
	return hex.EncodeToString(randomBytes(nBytes))
}

// newToken 生成 ahcs_ 前缀 + 24 随机字节的 base64url（无填充），与 Node 一致。
func newToken() string {
	return TokenPrefix + base64.RawURLEncoding.EncodeToString(randomBytes(24))
}

// safeEqual 常数时间比较两个字符串。
func safeEqual(a, b string) bool {
	return subtle.ConstantTimeCompare([]byte(a), []byte(b)) == 1
}

// utf16Len 对齐 JS String.length（UTF-16 码元数）。
func utf16Len(s string) int {
	return len(utf16.Encode([]rune(s)))
}

// clip 对齐 JS String(v ?? ”).slice(0, n)，按 UTF-16 码元截断。
func clip(s string, n int) string {
	if n <= 0 {
		return ""
	}
	units := utf16.Encode([]rune(s))
	if len(units) <= n {
		return s
	}
	return string(utf16.Decode(units[:n]))
}

// likeEscape 转义 LIKE 的通配符（配合 ESCAPE '\'）。
func likeEscape(s string) string {
	r := strings.NewReplacer(`\`, `\\`, `%`, `\%`, `_`, `\_`)
	return r.Replace(s)
}

// cleanArtifactName 对齐 cleanArtifactName：去路径分隔/控制字符，限长，回退默认名。
func cleanArtifactName(raw, fallback string) string {
	name := strings.TrimSpace(raw)
	var b strings.Builder
	for _, r := range name {
		if r == '/' || r == '\\' || r == ':' || r == '*' || r == '?' || r == '"' || r == '<' || r == '>' || r == '|' || r < 0x20 || r == 0x7f {
			b.WriteRune('_')
		} else {
			b.WriteRune(r)
		}
	}
	name = clip(strings.TrimSpace(b.String()), 180)
	if name == "" || name == "." || name == ".." {
		return fallback
	}
	return name
}

// hashPassword 生成 s1:<16字节salt hex>:<scrypt hex>。
// 注意：传给 scrypt 的盐是 salt 的 hex 字符串本身（UTF-8 字节），与 Node 一致。
func hashPassword(password string) (string, error) {
	if l := utf16Len(password); l < 8 || l > 128 {
		return "", fail(400, "密码长度需在 8~128 位之间")
	}
	salt := randomHex(16)
	digest, err := scrypt.Key([]byte(password), []byte(salt), scryptN, scryptR, scryptP, scryptK)
	if err != nil {
		return "", err
	}
	return "s1:" + salt + ":" + hex.EncodeToString(digest), nil
}

// verifyPassword 校验 s1: 哈希；对非 s1 或缺失哈希使用 dummy salt 完成一次 scrypt。
func verifyPassword(password, stored string) bool {
	parts := strings.Split(stored, ":")
	salt := dummySalt
	expectedHex := ""
	if len(parts) >= 3 && parts[0] == "s1" {
		salt = parts[1]
		expectedHex = parts[2]
	}
	actual, err := scrypt.Key([]byte(password), []byte(salt), scryptN, scryptR, scryptP, scryptK)
	if err != nil {
		return false
	}
	// 长度不匹配（含用户不存在、expected 为空）：再跑一次 dummy scrypt 保持耗时一致。
	if expectedHex == "" || len(expectedHex) != len(actual)*2 {
		if stored == "" {
			_, _ = scrypt.Key([]byte(password), []byte(dummySalt), scryptN, scryptR, scryptP, scryptK)
		}
		return false
	}
	expected, err := hex.DecodeString(expectedHex)
	if err != nil {
		return false
	}
	if len(expected) != len(actual) {
		return false
	}
	return subtle.ConstantTimeCompare(expected, actual) == 1
}
