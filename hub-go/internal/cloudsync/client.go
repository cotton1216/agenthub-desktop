package cloudsync

import (
	"bytes"
	"context"
	"encoding/json"
	"fmt"
	"io"
	"net/http"
	"net/url"
	"strings"
	"time"
)

// ---- 线上协议 DTO（字段名与 server-go/internal/store/sessions.go 对齐，camelCase） ----

// PushDevice 推送设备身份。
type PushDevice struct {
	DeviceID string `json:"deviceId"`
	Name     string `json:"name"`
	Platform string `json:"platform"`
}

// PushMessage 推送的单条消息。服务端自行计算 hash，故不上传 hash。
type PushMessage struct {
	Seq        int64           `json:"seq"`
	Role       string          `json:"role"`
	Kind       string          `json:"kind"`
	Body       string          `json:"body"`
	At         int64           `json:"at"`
	ExternalID string          `json:"external_id,omitempty"`
	Meta       json.RawMessage `json:"meta,omitempty"`
	Blocks     json.RawMessage `json:"blocks,omitempty"`
}

// PushSession 推送的单个会话。
type PushSession struct {
	OriginID         string        `json:"originId"`
	AgentType        string        `json:"agentType"`
	Title            string        `json:"title"`
	Cwd              string        `json:"cwd"`
	Model            string        `json:"model,omitempty"`
	Effort           string        `json:"effort,omitempty"`
	SourceExternalID string        `json:"sourceExternalId,omitempty"`
	UpdatedAt        float64       `json:"updatedAt"`
	MessageCount     int64         `json:"messageCount"`
	Preview          string        `json:"preview"`
	Pinned           bool          `json:"pinned"`
	Unread           int64         `json:"unread"`
	LastReadSeq      int64         `json:"lastReadSeq"`
	FullSnapshot     bool          `json:"fullSnapshot"`
	Messages         []PushMessage `json:"messages"`
}

// PushRequest POST /cloud/v1/push 请求体。
type PushRequest struct {
	Device   PushDevice    `json:"device"`
	Sessions []PushSession `json:"sessions"`
}

// PushResult 推送结果。
type PushResult struct {
	OK               bool  `json:"ok"`
	SessionsUpserted int64 `json:"sessionsUpserted"`
	MessagesUpserted int64 `json:"messagesUpserted"`
	ServerTime       int64 `json:"serverTime"`
}

// Change 是 /cloud/v1/changes 的变更流水项。
type Change struct {
	ChangeID int64  `json:"changeId"`
	DeviceID string `json:"deviceId"`
	OriginID string `json:"originId"`
	Rev      int64  `json:"rev"`
	At       int64  `json:"at"`
}

// ChangesResponse GET /cloud/v1/changes。
type ChangesResponse struct {
	OK            bool     `json:"ok"`
	CursorExpired bool     `json:"cursorExpired"`
	Changes       []Change `json:"changes"`
	NextCursor    int64    `json:"nextCursor"`
	HasMore       bool     `json:"hasMore"`
	ServerTime    int64    `json:"serverTime"`
}

// CloudSession 是服务端会话列表/详情中的会话头（cwd 可能为 null）。
type CloudSession struct {
	Key              string  `json:"key"`
	DeviceID         string  `json:"deviceId"`
	DeviceName       string  `json:"deviceName"`
	Platform         string  `json:"platform"`
	OriginID         string  `json:"originId"`
	AgentType        string  `json:"agentType"`
	Title            string  `json:"title"`
	Cwd              *string `json:"cwd"`
	Model            string  `json:"model"`
	Effort           string  `json:"effort"`
	SourceExternalID string  `json:"sourceExternalId"`
	UpdatedAt        int64   `json:"updatedAt"`
	MessageCount     int64   `json:"messageCount"`
	Preview          string  `json:"preview"`
	Pinned           bool    `json:"pinned"`
	Unread           int64   `json:"unread"`
	LastReadSeq      int64   `json:"lastReadSeq"`
	Rev              int64   `json:"rev"`
	SyncedAt         int64   `json:"syncedAt"`
}

// CloudMessage 是服务端返回的消息（Meta/Blocks 保留原始 JSON）。
type CloudMessage struct {
	Seq        int64           `json:"seq"`
	Role       string          `json:"role"`
	Kind       string          `json:"kind"`
	Body       string          `json:"body"`
	At         int64           `json:"at"`
	ExternalID string          `json:"externalId"`
	Meta       json.RawMessage `json:"meta"`
	Blocks     json.RawMessage `json:"blocks"`
	Hash       string          `json:"hash"`
}

// MessagesResponse GET /cloud/v1/messages。
type MessagesResponse struct {
	OK         bool           `json:"ok"`
	Session    *CloudSession  `json:"session"`
	Messages   []CloudMessage `json:"messages"`
	MaxSeq     int64          `json:"maxSeq"`
	ServerTime int64          `json:"serverTime"`
}

// SessionsListResponse GET /cloud/v1/sessions（cursorExpired 全量回退用）。
type SessionsListResponse struct {
	OK         bool           `json:"ok"`
	Sessions   []CloudSession `json:"sessions"`
	Total      int64          `json:"total"`
	Offset     int64          `json:"offset"`
	Limit      int64          `json:"limit"`
	ServerTime int64          `json:"serverTime"`
}

// MeResponse GET /cloud/v1/me（账号信息，字段做兼容解析）。
type MeResponse struct {
	OK        bool   `json:"ok"`
	AccountID string `json:"accountId"`
	Account   *struct {
		ID        string `json:"id"`
		AccountID string `json:"accountId"`
		Username  string `json:"username"`
	} `json:"account"`
}

// StatsResponse GET /cloud/v1/stats。
type StatsResponse struct {
	OK    bool `json:"ok"`
	Stats struct {
		Sessions   int64 `json:"sessions"`
		Messages   int64 `json:"messages"`
		Devices    int64 `json:"devices"`
		LastSyncAt int64 `json:"lastSyncAt"`
	} `json:"stats"`
}

// APIError 是云端返回的非 2xx 错误。
type APIError struct {
	Status    int
	Code      string
	Message   string
	Retryable bool
}

func (e *APIError) Error() string {
	if e.Code != "" {
		return fmt.Sprintf("云端接口错误 HTTP %d %s: %s", e.Status, e.Code, e.Message)
	}
	return fmt.Sprintf("云端接口错误 HTTP %d: %s", e.Status, e.Message)
}

// Client 是同步编排依赖的 HTTP 能力（测试可用 fake 实现）。
type Client interface {
	Me(ctx context.Context) (*MeResponse, error)
	Stats(ctx context.Context) (*StatsResponse, error)
	Push(ctx context.Context, req *PushRequest) (*PushResult, error)
	PullChanges(ctx context.Context, since int64, limit int) (*ChangesResponse, error)
	GetMessages(ctx context.Context, deviceID, originID string, fromSeq int64, limit int) (*MessagesResponse, error)
	ListSessions(ctx context.Context, query, agentType, deviceID string, limit, offset int) (*SessionsListResponse, error)
}

// HTTPClient 是 Client 的生产实现。
type HTTPClient struct {
	baseURL    string
	token      string
	httpClient *http.Client
}

// NewHTTPClient 构造带 Bearer 令牌的客户端。
func NewHTTPClient(cfg *Config) *HTTPClient {
	return &HTTPClient{
		baseURL: strings.TrimRight(cfg.ServerURL, "/"),
		token:   cfg.Token,
		httpClient: &http.Client{
			Timeout: 100 * time.Second,
		},
	}
}

func (c *HTTPClient) do(ctx context.Context, method, path string, query url.Values, body any, out any, timeout time.Duration) error {
	full := c.baseURL + path
	if len(query) > 0 {
		full += "?" + query.Encode()
	}
	var reader io.Reader
	if body != nil {
		buf, err := json.Marshal(body)
		if err != nil {
			return err
		}
		reader = bytes.NewReader(buf)
	}
	reqCtx, cancel := context.WithTimeout(ctx, timeout)
	defer cancel()
	req, err := http.NewRequestWithContext(reqCtx, method, full, reader)
	if err != nil {
		return err
	}
	if c.token != "" {
		req.Header.Set("Authorization", "Bearer "+c.token)
	}
	if body != nil {
		req.Header.Set("Content-Type", "application/json")
	}
	req.Header.Set("Accept", "application/json")

	resp, err := c.httpClient.Do(req)
	if err != nil {
		return &APIError{Status: 503, Message: "云端网络连接失败：" + err.Error(), Retryable: true}
	}
	defer resp.Body.Close()
	raw, _ := io.ReadAll(io.LimitReader(resp.Body, 96<<20))

	if resp.StatusCode < 200 || resp.StatusCode >= 300 {
		var errBody struct {
			Error   json.RawMessage `json:"error"`
			Code    string          `json:"code"`
			Message string          `json:"message"`
		}
		_ = json.Unmarshal(raw, &errBody)
		msg := ""
		code := errBody.Code
		if len(bytes.TrimSpace(errBody.Error)) > 0 {
			var s string
			if json.Unmarshal(errBody.Error, &s) == nil {
				msg = s
			} else {
				var obj struct {
					Message string `json:"message"`
					Code    string `json:"code"`
				}
				if json.Unmarshal(errBody.Error, &obj) == nil {
					msg = obj.Message
					if code == "" {
						code = obj.Code
					}
				}
			}
		}
		if msg == "" {
			msg = errBody.Message
		}
		if msg == "" {
			msg = fmt.Sprintf("HTTP %d", resp.StatusCode)
		}
		return &APIError{
			Status:    resp.StatusCode,
			Code:      code,
			Message:   msg,
			Retryable: resp.StatusCode >= 500 || resp.StatusCode == 408 || resp.StatusCode == 429,
		}
	}
	if out != nil && len(bytes.TrimSpace(raw)) > 0 {
		if err := json.Unmarshal(raw, out); err != nil {
			return fmt.Errorf("解析云端响应失败: %w", err)
		}
	}
	return nil
}

func (c *HTTPClient) Me(ctx context.Context) (*MeResponse, error) {
	var out MeResponse
	err := c.do(ctx, http.MethodGet, "/cloud/v1/me", nil, nil, &out, 20*time.Second)
	if err == nil && out.AccountID == "" && out.Account != nil {
		out.AccountID = firstNonEmpty(out.Account.AccountID, out.Account.ID)
	}
	return &out, err
}

func (c *HTTPClient) Stats(ctx context.Context) (*StatsResponse, error) {
	var out StatsResponse
	return &out, c.do(ctx, http.MethodGet, "/cloud/v1/stats", nil, nil, &out, 20*time.Second)
}

func (c *HTTPClient) Push(ctx context.Context, req *PushRequest) (*PushResult, error) {
	var out PushResult
	err := c.do(ctx, http.MethodPost, "/cloud/v1/push", nil, req, &out, 90*time.Second)
	return &out, err
}

func (c *HTTPClient) PullChanges(ctx context.Context, since int64, limit int) (*ChangesResponse, error) {
	q := url.Values{}
	q.Set("since", fmt.Sprintf("%d", since))
	q.Set("limit", fmt.Sprintf("%d", limit))
	var out ChangesResponse
	err := c.do(ctx, http.MethodGet, "/cloud/v1/changes", q, nil, &out, 30*time.Second)
	return &out, err
}

func (c *HTTPClient) GetMessages(ctx context.Context, deviceID, originID string, fromSeq int64, limit int) (*MessagesResponse, error) {
	q := url.Values{}
	q.Set("deviceId", deviceID)
	q.Set("originId", originID)
	q.Set("fromSeq", fmt.Sprintf("%d", fromSeq))
	q.Set("limit", fmt.Sprintf("%d", limit))
	var out MessagesResponse
	err := c.do(ctx, http.MethodGet, "/cloud/v1/messages", q, nil, &out, 60*time.Second)
	return &out, err
}

func (c *HTTPClient) ListSessions(ctx context.Context, query, agentType, deviceID string, limit, offset int) (*SessionsListResponse, error) {
	q := url.Values{}
	q.Set("query", query)
	q.Set("agentType", firstNonEmpty(agentType, "all"))
	q.Set("deviceId", deviceID)
	q.Set("limit", fmt.Sprintf("%d", limit))
	q.Set("offset", fmt.Sprintf("%d", offset))
	var out SessionsListResponse
	err := c.do(ctx, http.MethodGet, "/cloud/v1/sessions", q, nil, &out, 30*time.Second)
	return &out, err
}

func firstNonEmpty(values ...string) string {
	for _, v := range values {
		if strings.TrimSpace(v) != "" {
			return v
		}
	}
	return ""
}
