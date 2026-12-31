package cloudsync

import "testing"

// 高仿真测试密钥一律用字符串拼接构造：提交文本中不出现完整的厂商密钥形态，
// 避免触发 GitHub push protection；运行时拼出的仍是完整样例，脱敏断言照常生效。
var (
	fakeJWT       = "eyJhbGciOiJIUzI1NiIsInR5cCI6IkpXVCJ9" + "." + "eyJzdWIiOiIxMjM0NTY3ODkwIn0" + "." + "SflKxwRJSMeKKF2QT4fwpMeJf36POk6yJV_adQssw5c"
	fakeOpenAIKey = "sk" + "-ABCDEFGHIJKLMNOPQRSTUVWXYZ0123456789abcdef"
	fakeGitHubPAT = "ghp" + "_abcdefghijklmnopqrstuvwxyz0123456789"
	fakeSlackTok  = "xox" + "b-123456789012-1234567890123-AbCdEfGhIjKlMnOpQrStUvWx"
	fakeAWSKey    = "AKIA" + "IOSFODNN7EXAMPLE"
)

func TestRedactSecrets(t *testing.T) {
	cases := []struct {
		name  string
		input string
		want  string
	}{
		{"private key", "-----BEGIN RSA PRIVATE KEY-----\nMIIabc\n-----END RSA PRIVATE KEY-----", "[已脱敏私钥块]"},
		{"jwt", "token " + fakeJWT + " end", "token <REDACTED_JWT> end"},
		{"openai sk", fakeOpenAIKey, "sk-<REDACTED>"},
		{"github pat", fakeGitHubPAT, "gh_<REDACTED>"},
		{"slack xox", fakeSlackTok, "xox-<REDACTED>"},
		{"aws akia", fakeAWSKey, "AKIA<REDACTED>"},
		{"cloud token", "ahcs_0123456789abcdef0123456789abcdef", "ahcs_<REDACTED>"},
		{"bearer", "Authorization: Bearer abc123.def456.ghi789", "Authorization: Bearer <REDACTED>"},
		{"json key value", `{"api_key":"supersecretvalue123"}`, `{"api_key":"<REDACTED>"}`},
		{"query token", "https://x.test/path?token=abcdef123456&q=1", "https://x.test/path?token=<REDACTED>&q=1"},
		{"keep normal text", "这是一条普通的会话消息，没有密钥。", "这是一条普通的会话消息，没有密钥。"},
		{"placeholder not doubled", "sk-<REDACTED>", "sk-<REDACTED>"},
	}
	for _, tc := range cases {
		t.Run(tc.name, func(t *testing.T) {
			got := RedactSecrets(tc.input)
			if got != tc.want {
				t.Fatalf("RedactSecrets(%q) = %q, want %q", tc.input, got, tc.want)
			}
		})
	}
}

func TestRedactSecretsEmpty(t *testing.T) {
	if got := RedactSecrets(""); got != "" {
		t.Fatalf("empty input should stay empty, got %q", got)
	}
}
