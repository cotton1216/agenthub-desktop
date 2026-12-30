package wsrelay

import (
	"encoding/json"
	"sort"
	"strconv"
	"strings"
	"time"

	"github.com/cotton1216/compere-desktop/server-go/internal/store"
)

// MobileCloudStore 是中继为已配对手机隧道提供的只读云端会话数据源。
// 中继只在桌面 host 已回 hello-ok/paired 后才允许使用，且始终按 host deviceId
// 反查云端账号，不接受手机端传入 accountId，避免越权读取其他账号。
type MobileCloudStore interface {
	AccountIDForDevice(deviceID string) (string, error)
	ListSessions(accountID, query, agentType, deviceID string, limit, offset int64) (*store.SessionListResult, error)
	GetMessages(accountID, deviceID, originID string, fromSeq, limit int64) (*store.MessagesResult, error)
}

const (
	mobileCloudListMethod   = "mwAgentSessions"
	mobileCloudDetailMethod = "mwAgentSession"

	mobileCloudPageSize   = int64(200)
	mobileCloudMaxPages   = 20
	mobileCloudRPCTimeout = 35 * time.Second
)

type mobileRPC struct {
	method string
	id     any
	params map[string]any
}

// SetMobileCloudStore 注入云端只读存储；未注入时中继保持纯透明隧道行为。
func (h *Hub) SetMobileCloudStore(reader MobileCloudStore) {
	h.mu.Lock()
	h.cloud = reader
	h.mu.Unlock()
}

func mobileRPCKey(id any) string {
	switch v := id.(type) {
	case nil:
		return ""
	case string:
		return v
	case float64:
		return strconv.FormatFloat(v, 'f', -1, 64)
	case json.Number:
		return v.String()
	default:
		b, err := json.Marshal(v)
		if err != nil {
			return ""
		}
		return string(b)
	}
}

// registerMobileRPC 仅登记两个只读会话查询。调用方必须在转发给 host 前调用。
func (h *Hub) registerMobileRPC(c *client, msg map[string]any) *mobileRPC {
	if h.cloud == nil || c == nil || !c.authed {
		return nil
	}
	method, _ := msg["method"].(string)
	if method != mobileCloudListMethod && method != mobileCloudDetailMethod {
		return nil
	}
	id, ok := msg["id"]
	if !ok || mobileRPCKey(id) == "" {
		return nil
	}
	params, _ := msg["params"].(map[string]any)
	if params == nil {
		params = map[string]any{}
	}
	req := &mobileRPC{method: method, id: id, params: params}
	key := mobileRPCKey(id)

	h.mu.Lock()
	defer h.mu.Unlock()
	if c.closed || c.pending == nil {
		return nil
	}
	c.pending[key] = req
	time.AfterFunc(mobileCloudRPCTimeout, func() {
		h.mu.Lock()
		defer h.mu.Unlock()
		if current := c.pending[key]; current == req {
			delete(c.pending, key)
		}
	})
	return req
}

func (h *Hub) removeMobileRPC(c *client, req *mobileRPC) {
	if c == nil || req == nil {
		return
	}
	h.mu.Lock()
	defer h.mu.Unlock()
	key := mobileRPCKey(req.id)
	if current := c.pending[key]; current == req {
		delete(c.pending, key)
	}
}

// inspectHostTunnelData 处理 host 回程帧：维护手机隧道认证状态，并取出需要云端兜底的 RPC 响应。
// 调用方必须持有 h.mu。
func (h *Hub) inspectHostTunnelData(c *client, data map[string]any) *mobileRPC {
	if c == nil || data == nil {
		return nil
	}
	switch asString(data["type"]) {
	case "hello-ok", "paired":
		c.authed = true
	case "auth-error":
		c.authed = false
	}
	if h.cloud == nil || asString(data["type"]) != "rpc-res" || c.pending == nil {
		return nil
	}
	key := mobileRPCKey(data["id"])
	req := c.pending[key]
	if req == nil {
		return nil
	}
	delete(c.pending, key)
	return req
}

func (h *Hub) resolveHostRPC(c *client, hostRes map[string]any, req *mobileRPC, mobile *Peer) {
	if c == nil || hostRes == nil || req == nil || mobile == nil {
		return
	}
	h.mu.Lock()
	closed := c.closed
	h.mu.Unlock()
	if closed {
		return
	}

	switch req.method {
	case mobileCloudListMethod:
		h.mergeCloudSessionList(c, hostRes, req, mobile)
	case mobileCloudDetailMethod:
		h.mergeCloudSessionDetail(c, hostRes, req, mobile)
	}
}

func (h *Hub) mergeCloudSessionList(c *client, hostRes map[string]any, req *mobileRPC, mobile *Peer) {
	sendOriginal := func() { _ = mobile.SendJSON(hostRes) }
	if _, hasError := hostRes["error"]; hasError {
		sendOriginal()
		return
	}
	data, ok := hostRes["data"].(map[string]any)
	if !ok {
		sendOriginal()
		return
	}
	hostRows, _ := data["sessions"].([]any)
	if hostRows == nil {
		hostRows = []any{}
	}

	accountID, err := h.cloud.AccountIDForDevice(c.deviceID)
	if err != nil || accountID == "" {
		h.logf("手机云端列表兜底跳过 deviceId=%s: account=%q err=%v", clip(c.deviceID, 8), accountID, err)
		sendOriginal()
		return
	}
	cloudSessions, err := h.listCloudSessions(accountID, req.params, c.deviceID)
	if err != nil {
		h.logf("手机云端列表查询失败 deviceId=%s: %v", clip(c.deviceID, 8), err)
		sendOriginal()
		return
	}

	hostByID := make(map[string]map[string]any, len(hostRows)*2)
	for _, rowAny := range hostRows {
		row, _ := rowAny.(map[string]any)
		if row == nil {
			continue
		}
		id := strings.ToLower(asString(row["id"]))
		if id == "" {
			continue
		}
		hostByID[id] = row
		if _, suffix, ok := strings.Cut(id, ":"); ok && suffix != "" {
			hostByID[suffix] = row
		}
	}

	merged := make([]any, 0, len(hostRows)+len(cloudSessions))
	merged = append(merged, hostRows...)
	added := 0
	updated := 0
	for _, session := range cloudSessions {
		hostRow := cloudSessionHostRow(session, hostByID)
		if hostRow == nil {
			merged = append(merged, cloudSessionToHost(session))
			added++
			continue
		}
		if mergeCloudSessionIntoHostRow(hostRow, session) {
			updated++
		}
	}
	if added == 0 && updated == 0 {
		sendOriginal()
		return
	}

	sortHostSessionRows(merged)
	data["sessions"] = merged
	data["cloudFallback"] = true
	data["cloudSessionsMerged"] = added
	data["cloudSessionsAdded"] = added
	data["cloudSessionsUpdated"] = updated
	_ = mobile.SendJSON(hostRes)
}

func cloudSessionHostRow(session store.Session, hostByID map[string]map[string]any) map[string]any {
	for _, id := range cloudSessionCandidates(session) {
		if row := hostByID[strings.ToLower(id)]; row != nil {
			return row
		}
	}
	return nil
}

func mergeCloudSessionIntoHostRow(row map[string]any, session store.Session) bool {
	changed := false
	cloudCount := session.MessageCount
	hostCount := int64Value(row["message_count"])
	if cloudCount > hostCount {
		row["message_count"] = cloudCount
		changed = true
	}
	cloudUpdated := session.UpdatedAt
	if cloudUpdated > int64Value(row["updated_at"]) {
		row["updated_at"] = cloudUpdated
		changed = true
	}
	if session.Preview != "" && (cloudCount >= hostCount || asString(row["preview"]) == "") {
		row["preview"] = session.Preview
		changed = true
	}
	if session.Title != "" && asString(row["title"]) == "" {
		row["title"] = session.Title
		changed = true
	}
	if session.Cwd != nil && *session.Cwd != "" && asString(row["cwd"]) == "" {
		row["cwd"] = *session.Cwd
		changed = true
	}
	if session.Pinned && !boolValue(row["pinned"]) {
		row["pinned"] = true
		changed = true
	}
	if session.Unread > int64Value(row["unread"]) {
		row["unread"] = session.Unread
		changed = true
	}
	if session.LastReadSeq > int64Value(row["last_read_seq"]) {
		row["last_read_seq"] = session.LastReadSeq
		changed = true
	}
	if changed {
		row["cloudSynced"] = true
		row["cloudSource"] = "cloud-sync"
	}
	return changed
}

func (h *Hub) listCloudSessions(accountID string, params map[string]any, deviceID string) ([]store.Session, error) {
	query := stringParam(params, "query")
	agentType := stringParam(params, "agentType")
	unreadOnly := boolParam(params, "unreadOnly")
	pinnedOnly := boolParam(params, "pinnedOnly")
	hideEmpty := boolParam(params, "hideEmpty")

	out := make([]store.Session, 0)
	for page := int64(0); page < mobileCloudMaxPages; page++ {
		offset := page * mobileCloudPageSize
		result, err := h.cloud.ListSessions(accountID, query, agentType, deviceID, mobileCloudPageSize, offset)
		if err != nil {
			return nil, err
		}
		if result == nil {
			break
		}
		for _, session := range result.Sessions {
			if unreadOnly && session.Unread <= 0 {
				continue
			}
			if pinnedOnly && !session.Pinned {
				continue
			}
			if hideEmpty && session.MessageCount <= 0 {
				continue
			}
			out = append(out, session)
		}
		if int64(len(result.Sessions)) < mobileCloudPageSize || offset+mobileCloudPageSize >= result.Total {
			break
		}
	}
	return out, nil
}

func cloudSessionCandidates(session store.Session) []string {
	ids := []string{session.OriginID}
	if !strings.Contains(session.OriginID, ":") && session.AgentType != "" {
		ids = append(ids, session.AgentType+":"+session.OriginID)
	}
	return ids
}

func cloudSessionToHost(session store.Session) map[string]any {
	cwd := ""
	if session.Cwd != nil {
		cwd = *session.Cwd
	}
	return map[string]any{
		"id":             session.OriginID,
		"agent_type":     session.AgentType,
		"provider":       session.AgentType,
		"external_id":    strings.TrimPrefix(session.OriginID, session.AgentType+":"),
		"title":          session.Title,
		"cwd":            cwd,
		"model":          session.Model,
		"effort":         session.Effort,
		"model_provider": "",
		"originator":     "",
		"cli_version":    "",
		"started_at":     session.UpdatedAt,
		"updated_at":     session.UpdatedAt,
		"message_count":  session.MessageCount,
		"synced_at":      session.SyncedAt,
		"pinned":         session.Pinned,
		"pin_manual":     0,
		"source_pinned":  session.Pinned,
		"last_read_seq":  session.LastReadSeq,
		"title_manual":   0,
		"title_source":   "cloud",
		"unread":         session.Unread,
		"preview":        session.Preview,
		"snippet":        session.Preview,
		"cloudOnly":      true,
		"cloudSource":    "cloud-sync",
		"cloudDeviceId":  session.DeviceID,
	}
}

func sortHostSessionRows(rows []any) {
	sort.SliceStable(rows, func(i, j int) bool {
		a, _ := rows[i].(map[string]any)
		b, _ := rows[j].(map[string]any)
		if a == nil || b == nil {
			return false
		}
		ap := boolValue(a["pinned"])
		bp := boolValue(b["pinned"])
		if ap != bp {
			return ap
		}
		au := int64Value(a["updated_at"])
		bu := int64Value(b["updated_at"])
		if au != bu {
			return au > bu
		}
		return asString(a["id"]) < asString(b["id"])
	})
}

func (h *Hub) mergeCloudSessionDetail(c *client, hostRes map[string]any, req *mobileRPC, mobile *Peer) {
	sendOriginal := func() { _ = mobile.SendJSON(hostRes) }
	if hostRes["error"] != nil && !isNotFoundRPCRes(hostRes) {
		sendOriginal()
		return
	}
	sessionID := stringParam(req.params, "id")
	if sessionID == "" {
		sendOriginal()
		return
	}
	accountID, err := h.cloud.AccountIDForDevice(c.deviceID)
	if err != nil || accountID == "" {
		h.logf("手机云端详情兜底跳过 deviceId=%s: account=%q err=%v", clip(c.deviceID, 8), accountID, err)
		sendOriginal()
		return
	}

	fromSeq := int64Param(req.params, "fromSeq")
	var result *store.MessagesResult
	var foundOrigin string
	for _, originID := range cloudOriginCandidates(sessionID) {
		cloudResult, err := h.getCloudMessages(accountID, c.deviceID, originID, fromSeq)
		if err != nil {
			h.logf("手机云端详情查询失败 origin=%s: %v", clip(originID, 12), err)
			sendOriginal()
			return
		}
		if cloudResult != nil && cloudResult.Session != nil {
			result = cloudResult
			foundOrigin = originID
			break
		}
	}
	if result == nil || result.Session == nil {
		sendOriginal()
		return
	}

	hostData, _ := hostRes["data"].(map[string]any)
	if isNotFoundRPCRes(hostRes) || hostData == nil {
		h.sendCloudOnlySessionDetail(hostRes, sessionID, foundOrigin, result, fromSeq, mobile)
		return
	}

	hostMessages, _ := hostData["messages"].([]any)
	seen := make(map[string]bool, len(hostMessages)+len(result.Messages))
	hostMaxSeq := int64Value(hostData["maxSeq"])
	for _, item := range hostMessages {
		msg, _ := item.(map[string]any)
		if msg == nil {
			continue
		}
		seen[cloudMessageKey(msg)] = true
		if seq := int64Value(msg["seq"]); seq > hostMaxSeq {
			hostMaxSeq = seq
		}
	}

	cloudMessages := cloudMessagesToHost(result.Messages)
	added := make([]any, 0, len(cloudMessages))
	for _, item := range cloudMessages {
		msg, _ := item.(map[string]any)
		if msg == nil {
			continue
		}
		key := cloudMessageKey(msg)
		if seen[key] {
			continue
		}
		hostMaxSeq++
		msg["seq"] = hostMaxSeq
		added = append(added, msg)
		seen[key] = true
	}
	if len(added) == 0 {
		sendOriginal()
		return
	}

	mergedMessages := make([]any, 0, len(hostMessages)+len(added))
	mergedMessages = append(mergedMessages, hostMessages...)
	mergedMessages = append(mergedMessages, added...)
	hostTotal := int64Value(hostData["totalMessages"])
	if hostTotal <= 0 {
		hostTotal = int64(len(hostMessages))
	}
	hostTotal += int64(len(added))
	hostData["messages"] = mergedMessages
	hostData["totalMessages"] = hostTotal
	hostData["maxSeq"] = hostMaxSeq
	if int64Value(hostData["minSeq"]) <= 0 && len(hostMessages) > 0 {
		if first, ok := hostMessages[0].(map[string]any); ok {
			hostData["minSeq"] = int64Value(first["seq"])
		}
	}

	if sessionRow, ok := hostData["session"].(map[string]any); ok {
		mergeCloudSessionIntoHostRow(sessionRow, *result.Session)
		sessionRow["cloudMerged"] = true
	} else {
		sessionRow := cloudSessionToHost(*result.Session)
		sessionRow["id"] = sessionID
		hostData["session"] = sessionRow
	}
	hostData["cloudFallback"] = true
	hostData["cloudMerged"] = true
	hostData["cloudMessagesAdded"] = len(added)
	hostData["cloudSource"] = "cloud-sync"
	hostData["cloudOriginId"] = foundOrigin
	_ = mobile.SendJSON(hostRes)
}

func (h *Hub) sendCloudOnlySessionDetail(hostRes map[string]any, sessionID, foundOrigin string, result *store.MessagesResult, fromSeq int64, mobile *Peer) {
	minSeq := int64(0)
	if len(result.Messages) > 0 {
		minSeq = result.Messages[0].Seq
	}
	totalMessages := result.Session.MessageCount
	if totalMessages <= 0 {
		totalMessages = int64(len(result.Messages))
	}
	sessionRow := cloudSessionToHost(*result.Session)
	// 手机端以请求 ID 作为当前会话 key；云端 origin 若带/不带 agent 前缀也不能让 UI 跳变。
	sessionRow["id"] = sessionID
	data := map[string]any{
		"session":          sessionRow,
		"messages":         cloudMessagesToHost(result.Messages),
		"totalMessages":    totalMessages,
		"maxSeq":           result.MaxSeq,
		"minSeq":           minSeq,
		"incremental":      fromSeq > 0,
		"historyRewritten": false,
		"toolBlocksCount":  0,
		"cloudOnly":        true,
		"cloudSource":      "cloud-sync",
		"cloudOriginId":    foundOrigin,
	}
	_ = mobile.SendJSON(map[string]any{
		"type": "rpc-res",
		"id":   hostRes["id"],
		"data": data,
	})
}

func cloudMessageKey(msg map[string]any) string {
	if externalID := asString(msg["external_id"]); externalID != "" {
		return "ext:" + strings.ToLower(strings.TrimSpace(externalID))
	}
	return "body:" + asString(msg["role"]) + ":" + strings.TrimSpace(asString(msg["body"]))
}

func (h *Hub) getCloudMessages(accountID, deviceID, originID string, fromSeq int64) (*store.MessagesResult, error) {
	if fromSeq > 0 {
		return h.cloud.GetMessages(accountID, deviceID, originID, fromSeq, mobileCloudPageSize)
	}

	var all []store.Message
	var session *store.Session
	maxSeq := int64(0)
	for page := int64(0); page < mobileCloudMaxPages; page++ {
		result, err := h.cloud.GetMessages(accountID, deviceID, originID, fromSeq, mobileCloudPageSize)
		if err != nil {
			return nil, err
		}
		if result == nil {
			return nil, nil
		}
		if session == nil {
			session = result.Session
		}
		all = append(all, result.Messages...)
		maxSeq = result.MaxSeq
		if int64(len(result.Messages)) < mobileCloudPageSize {
			break
		}
		nextFrom := result.MaxSeq + 1
		if nextFrom <= fromSeq {
			break
		}
		fromSeq = nextFrom
	}
	return &store.MessagesResult{Session: session, Messages: all, MaxSeq: maxSeq, ServerTime: nowMs()}, nil
}

func cloudOriginCandidates(sessionID string) []string {
	ids := []string{sessionID}
	if idx := strings.Index(sessionID, ":"); idx > 0 && idx < len(sessionID)-1 {
		if suffix := sessionID[idx+1:]; suffix != "" {
			ids = append(ids, suffix)
		}
	}
	return ids
}

func cloudMessagesToHost(messages []store.Message) []any {
	out := make([]any, 0, len(messages))
	for _, message := range messages {
		row := map[string]any{
			"id":          message.ExternalID,
			"seq":         message.Seq,
			"role":        message.Role,
			"kind":        message.Kind,
			"body":        message.Body,
			"at":          message.At,
			"external_id": message.ExternalID,
		}
		if message.Meta != nil {
			row["meta"] = message.Meta
		}
		if message.Blocks != nil {
			row["blocks"] = message.Blocks
		}
		out = append(out, row)
	}
	return out
}

func isNotFoundRPCRes(res map[string]any) bool {
	if int64Value(res["status"]) == 404 {
		return true
	}
	message := strings.ToLower(asString(res["error"]))
	return strings.Contains(message, "不存在") ||
		strings.Contains(message, "not found") ||
		strings.Contains(message, "已清空")
}

func stringParam(params map[string]any, key string) string {
	if params == nil {
		return ""
	}
	return asString(params[key])
}

func boolParam(params map[string]any, key string) bool {
	if params == nil {
		return false
	}
	return boolValue(params[key])
}

func int64Param(params map[string]any, key string) int64 {
	if params == nil {
		return 0
	}
	return int64Value(params[key])
}

func boolValue(v any) bool {
	switch x := v.(type) {
	case bool:
		return x
	case float64:
		return x != 0
	case json.Number:
		n, _ := x.Int64()
		return n != 0
	case string:
		return x == "1" || strings.EqualFold(x, "true")
	default:
		return false
	}
}

func int64Value(v any) int64 {
	switch x := v.(type) {
	case int:
		return int64(x)
	case int64:
		return x
	case float64:
		return int64(x)
	case json.Number:
		n, _ := x.Int64()
		return n
	case string:
		n, _ := strconv.ParseInt(strings.TrimSpace(x), 10, 64)
		return n
	default:
		return 0
	}
}
