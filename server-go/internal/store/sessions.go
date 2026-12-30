package store

import (
	"context"
	"encoding/json"
	"math"
	"os"
	"strconv"
	"strings"
)

// ---- 推送入参（HTTP 层直接解码到这些结构） ----

type PushDevice struct {
	DeviceID string `json:"deviceId"`
	Name     string `json:"name"`
	Platform string `json:"platform"`
}

type PushArtifact struct {
	Sha256 string  `json:"sha256"`
	Name   string  `json:"name"`
	Kind   string  `json:"kind"`
	Seq    float64 `json:"seq"`
}

type PushMessage struct {
	Seq         float64         `json:"seq"`
	Role        string          `json:"role"`
	Kind        string          `json:"kind"`
	Body        string          `json:"body"`
	At          float64         `json:"at"`
	ExternalID  string          `json:"external_id"`
	ExternalID2 string          `json:"externalId"`
	Meta        json.RawMessage `json:"meta"`
	Blocks      json.RawMessage `json:"blocks"`
}

type PushSession struct {
	OriginID          string         `json:"originId"`
	AgentType         string         `json:"agentType"`
	Title             string         `json:"title"`
	Cwd               *string        `json:"cwd"`
	Model             string         `json:"model"`
	Effort            string         `json:"effort"`
	SourceExternalID  string         `json:"sourceExternalId"`
	UpdatedAt         float64        `json:"updatedAt"`
	MessageCount      float64        `json:"messageCount"`
	Preview           string         `json:"preview"`
	Pinned            bool           `json:"pinned"`
	Unread            float64        `json:"unread"`
	LastReadSeq       float64        `json:"lastReadSeq"`
	FullSnapshot      bool           `json:"fullSnapshot"`
	ArtifactsComplete *bool          `json:"artifactsComplete"`
	Artifacts         []PushArtifact `json:"artifacts"`
	Messages          []PushMessage  `json:"messages"`
}

type PushInput struct {
	Device   PushDevice    `json:"device"`
	Sessions []PushSession `json:"sessions"`
}

// PushResult 推送结果。
type PushResult struct {
	OK               bool  `json:"ok"`
	SessionsUpserted int   `json:"sessionsUpserted"`
	MessagesUpserted int   `json:"messagesUpserted"`
	ServerTime       int64 `json:"serverTime"`
}

// Session 会话列表项（camelCase，与 Node mapSessionRow 对齐）。
type Session struct {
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
	ArtifactCount    int64   `json:"artifactCount"`
	Rev              int64   `json:"rev"`
	SyncedAt         int64   `json:"syncedAt"`
}

// Message 消息行；Meta/Blocks 为解析后的 JSON（保留数字字面量）。
type Message struct {
	Seq        int64  `json:"seq"`
	Role       string `json:"role"`
	Kind       string `json:"kind"`
	Body       string `json:"body"`
	At         int64  `json:"at"`
	ExternalID string `json:"externalId"`
	Meta       any    `json:"meta"`
	Blocks     any    `json:"blocks,omitempty"`
	Hash       string `json:"hash"`
	HTML       string `json:"html,omitempty"`
}

type MessagesResult struct {
	Session    *Session  `json:"session"`
	Messages   []Message `json:"messages"`
	MaxSeq     int64     `json:"maxSeq"`
	ServerTime int64     `json:"serverTime"`
}

type SessionListResult struct {
	Sessions   []Session `json:"sessions"`
	Total      int64     `json:"total"`
	Offset     int64     `json:"offset"`
	Limit      int64     `json:"limit"`
	ServerTime int64     `json:"serverTime"`
}

type Change struct {
	ChangeID int64  `json:"changeId"`
	DeviceID string `json:"deviceId"`
	OriginID string `json:"originId"`
	Rev      int64  `json:"rev"`
	At       int64  `json:"at"`
}

type ChangesResult struct {
	CursorExpired bool     `json:"cursorExpired"`
	Changes       []Change `json:"changes"`
	NextCursor    int64    `json:"nextCursor"`
	HasMore       bool     `json:"hasMore"`
	ServerTime    int64    `json:"serverTime"`
}

type Artifact struct {
	Sha256       string `json:"sha256"`
	Name         string `json:"name"`
	Mime         string `json:"mime"`
	Size         int64  `json:"size"`
	Kind         string `json:"kind"`
	Seq          int64  `json:"seq"`
	UpdatedAt    int64  `json:"updatedAt"`
	DeviceID     string `json:"deviceId"`
	OriginID     string `json:"originId"`
	SessionTitle string `json:"sessionTitle"`
	Cwd          string `json:"cwd"`
	AgentType    string `json:"agentType"`
	DeviceName   string `json:"deviceName"`
}

type ArtifactListResult struct {
	OK         bool       `json:"ok"`
	Artifacts  []Artifact `json:"artifacts"`
	Total      int64      `json:"total"`
	Offset     int64      `json:"offset"`
	Limit      int64      `json:"limit"`
	ServerTime int64      `json:"serverTime"`
}

type ArtifactPreview struct {
	OK        bool   `json:"ok"`
	Kind      string `json:"kind"`
	Size      int64  `json:"size"`
	Mime      string `json:"mime"`
	HTML      string `json:"html,omitempty"`
	Text      string `json:"text,omitempty"`
	Truncated bool   `json:"truncated,omitempty"`
}

type Stats struct {
	Sessions      int64 `json:"sessions"`
	Messages      int64 `json:"messages"`
	Devices       int64 `json:"devices"`
	Artifacts     int64 `json:"artifacts"`
	BlobBytes     int64 `json:"blobBytes"`
	LastSyncAt    int64 `json:"lastSyncAt"`
	RawSources    int64 `json:"rawSources"`
	RawEvents     int64 `json:"rawEvents"`
	RawBytes      int64 `json:"rawBytes"`
	RawQuotaBytes int64 `json:"rawQuotaBytes"`
}

// ---- 推送 ----

type incomingArtifact struct {
	Sha256 string
	Name   string
	Mime   string
	Size   int64
	Kind   string
	Seq    int64
}

// PushSessions 批量 upsert 会话/消息/产物，并为真正变化的会话写变更流水。
func (s *Store) PushSessions(accountID string, in PushInput) (*PushResult, error) {
	if in.Sessions == nil {
		return nil, fail(400, "sessions 必须为数组")
	}
	if len(in.Sessions) > 50 {
		return nil, fail(413, "单次最多推送 50 个会话")
	}
	ts := s.nowMs()
	deviceID := clip(in.Device.DeviceID, 64)
	if !reSafeID.MatchString(deviceID) {
		return nil, fail(400, "device.deviceId 不合法")
	}
	deviceName := clip(in.Device.Name, 120)
	if deviceName == "" {
		deviceName = "未知设备"
	}
	platform := clip(in.Device.Platform, 40)

	result := &PushResult{OK: true, ServerTime: ts}

	err := s.withTx(func(q queryer) error {
		for _, sess := range in.Sessions {
			originID := clip(sess.OriginID, 200)
			if !reSafeID.MatchString(originID) {
				return fail(400, "session.originId 不合法")
			}
			agentType := sess.AgentType
			switch agentType {
			case "codex", "doubao", "ruyi", "workbuddy":
			default:
				agentType = clip(firstNonEmpty(agentType, "codex"), 20)
			}

			incomingMsgs := make([]*CleanMessage, 0, len(sess.Messages))
			var maxSeqIncoming int64
			var msgSigParts []string
			for _, m := range sess.Messages {
				cm, err := cleanMessage(m)
				if err != nil {
					return err
				}
				incomingMsgs = append(incomingMsgs, cm)
				if cm.Seq > maxSeqIncoming {
					maxSeqIncoming = cm.Seq
				}
				msgSigParts = append(msgSigParts, strconv.FormatInt(cm.Seq, 10)+":"+cm.Hash[:min(16, len(cm.Hash))])
			}
			msgSig := strings.Join(msgSigParts, ",")
			fullSnapshot := sess.FullSnapshot

			updatedAt := int64(math.Floor(sess.UpdatedAt))
			if sess.UpdatedAt == 0 || math.IsNaN(sess.UpdatedAt) {
				updatedAt = ts
			}
			if updatedAt < 0 {
				updatedAt = 0
			}

			preview := clip(sess.Preview, 1000)
			title := clip(sess.Title, 300)
			if title == "" {
				title = agentType + " 会话"
			}
			var cwd *string
			if sess.Cwd != nil && *sess.Cwd != "" {
				c := clip(*sess.Cwd, 500)
				cwd = &c
			}

			// 产物元数据：只接受本账号 blob 库真实存在的 sha，防止越权/悬空引用。
			hasArtifacts := sess.Artifacts != nil
			incomingArts := make([]incomingArtifact, 0)
			if hasArtifacts {
				for _, a := range sess.Artifacts {
					if len(incomingArts) >= 200 {
						break
					}
					sha := lowerHex(a.Sha256)
					if !reHex64.MatchString(sha) {
						continue
					}
					b := s.getBlobQ(q, accountID, sha)
					if b == nil {
						continue
					}
					kind := a.Kind
					switch kind {
					case "image", "markdown", "doc", "code", "other":
					default:
						kind = "other"
					}
					fallback := "附件"
					if kind == "image" {
						fallback = "图片"
					}
					name := cleanArtifactName(a.Name, fallback)
					seq := int64(0)
					if a.Seq > 0 {
						seq = int64(a.Seq)
					}
					incomingArts = append(incomingArts, incomingArtifact{
						Sha256: sha, Name: name, Mime: b.Mime, Size: b.Size, Kind: kind, Seq: seq,
					})
				}
			}
			artSig := ""
			if hasArtifacts {
				parts := make([]string, 0, len(incomingArts))
				for _, a := range incomingArts {
					parts = append(parts, a.Sha256+":"+a.Name)
				}
				sortStrings(parts)
				artSig = sha256HexString(strings.Join(parts, ","))
			}

			sigMsgCount := int64(sess.MessageCount)
			if sess.MessageCount == 0 {
				sigMsgCount = int64(len(incomingMsgs))
			}
			unread := int64(0)
			if sess.Unread > 0 {
				unread = int64(sess.Unread)
			}
			lastRead := int64(0)
			if sess.LastReadSeq > 0 {
				lastRead = int64(sess.LastReadSeq)
			}
			var cwdSig any
			if cwd != nil {
				cwdSig = *cwd
			} else {
				cwdSig = nil
			}
			snapshotSig := "inc:" + msgSig
			if fullSnapshot {
				snapshotSig = "full:" + strconv.FormatInt(maxSeqIncoming, 10) + ":" + msgSig
			}
			sigArr := []any{
				title, cwdSig, sess.Model, sess.Effort, sess.SourceExternalID,
				updatedAt, sigMsgCount, preview,
				boolToInt(sess.Pinned), unread, lastRead,
				snapshotSig,
				artSig,
			}
			sigBytes, _ := json.Marshal(sigArr)
			contentSig := sha256HexBytes(sigBytes)

			prev, err := s.queryMap(q,
				"SELECT rev,content_sig FROM cloud_sessions WHERE account_id=? AND device_id=? AND origin_id=?",
				accountID, deviceID, originID)
			if err != nil {
				return err
			}
			var rev int64
			changed := prev == nil || asString(prev["content_sig"]) != contentSig

			if fullSnapshot {
				if _, err := s.exec(q,
					"DELETE FROM cloud_messages WHERE account_id=? AND device_id=? AND origin_id=?",
					accountID, deviceID, originID); err != nil {
					return err
				}
				for _, m := range incomingMsgs {
					if err := upsertMessage(q, accountID, deviceID, originID, m); err != nil {
						return err
					}
					result.MessagesUpserted++
				}
			} else {
				for _, m := range incomingMsgs {
					existing, err := s.queryMap(q,
						"SELECT hash FROM cloud_messages WHERE account_id=? AND device_id=? AND origin_id=? AND seq=?",
						accountID, deviceID, originID, m.Seq)
					if err != nil {
						return err
					}
					if existing != nil && asString(existing["hash"]) == m.Hash {
						continue
					}
					if err := upsertMessage(q, accountID, deviceID, originID, m); err != nil {
						return err
					}
					result.MessagesUpserted++
					changed = true
				}
			}

			if hasArtifacts {
				replaceAll := fullSnapshot && (sess.ArtifactsComplete == nil || *sess.ArtifactsComplete != false)
				if replaceAll {
					if _, err := s.exec(q,
						"DELETE FROM cloud_artifacts WHERE account_id=? AND device_id=? AND origin_id=?",
						accountID, deviceID, originID); err != nil {
						return err
					}
				}
				for _, a := range incomingArts {
					if _, err := s.exec(q,
						`INSERT INTO cloud_artifacts(account_id,device_id,origin_id,sha256,name,mime,size,kind,seq,updated_at)
						 VALUES(?,?,?,?,?,?,?,?,?,?)
						 ON CONFLICT(account_id,device_id,origin_id,sha256) DO UPDATE SET
						   name=excluded.name,mime=excluded.mime,size=excluded.size,kind=excluded.kind,
						   seq=excluded.seq,updated_at=excluded.updated_at`,
						accountID, deviceID, originID, a.Sha256, a.Name, a.Mime, a.Size, a.Kind, a.Seq, ts); err != nil {
						return err
					}
				}
			}

			if prev != nil && asString(prev["content_sig"]) == contentSig {
				changed = false
			}

			if changed {
				if prev != nil {
					rev = asInt64(prev["rev"]) + 1
				} else {
					rev = 1
				}
				msgCount := int64(len(incomingMsgs))
				if !fullSnapshot {
					mxRow, err := s.queryMap(q,
						"SELECT COALESCE(MAX(seq),0) AS mx FROM cloud_messages WHERE account_id=? AND device_id=? AND origin_id=?",
						accountID, deviceID, originID)
					if err != nil {
						return err
					}
					rawCount := int64(0)
					if sess.MessageCount > 0 {
						rawCount = int64(sess.MessageCount)
					}
					msgCount = max64(asInt64(mxRow["mx"]), rawCount)
				}
				if _, err := s.exec(q,
					`INSERT INTO cloud_sessions(account_id,device_id,device_name,platform,origin_id,agent_type,title,cwd,model,effort,source_external_id,updated_at,message_count,preview,pinned,unread,last_read_seq,rev,content_sig,synced_at)
					 VALUES(?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)
					 ON CONFLICT(account_id,device_id,origin_id) DO UPDATE SET
					   device_name=excluded.device_name,platform=excluded.platform,agent_type=excluded.agent_type,title=excluded.title,
					   cwd=COALESCE(excluded.cwd,cloud_sessions.cwd),model=excluded.model,effort=excluded.effort,source_external_id=excluded.source_external_id,
					   updated_at=MAX(cloud_sessions.updated_at,excluded.updated_at),message_count=excluded.message_count,preview=excluded.preview,
					   pinned=excluded.pinned,unread=excluded.unread,last_read_seq=excluded.last_read_seq,rev=excluded.rev,content_sig=excluded.content_sig,synced_at=excluded.synced_at`,
					accountID, deviceID, deviceName, platform, originID, agentType, title, cwd,
					clip(sess.Model, 80), clip(sess.Effort, 30), clip(sess.SourceExternalID, 200),
					updatedAt, msgCount, preview, boolToInt(sess.Pinned), unread, lastRead, rev, contentSig, ts); err != nil {
					return err
				}
				if _, err := s.exec(q,
					"INSERT INTO cloud_changes(account_id,device_id,origin_id,rev,at) VALUES(?,?,?,?,?)",
					accountID, deviceID, originID, rev, ts); err != nil {
					return err
				}
				result.SessionsUpserted++
			}
		}
		return nil
	})
	if err != nil {
		return nil, err
	}
	return result, nil
}

func upsertMessage(q queryer, accountID, deviceID, originID string, m *CleanMessage) error {
	meta, blocks := any(nil), any(nil)
	if m.MetaJSON != nil {
		meta = *m.MetaJSON
	}
	if m.BlocksJSON != nil {
		blocks = *m.BlocksJSON
	}
	_, err := q.ExecContext(context.Background(),
		`INSERT INTO cloud_messages(account_id,device_id,origin_id,seq,role,kind,body,at,external_id,meta_json,blocks_json,hash)
		 VALUES(?,?,?,?,?,?,?,?,?,?,?,?)
		 ON CONFLICT(account_id,device_id,origin_id,seq) DO UPDATE SET
		   role=excluded.role,kind=excluded.kind,body=excluded.body,at=excluded.at,external_id=excluded.external_id,
		   meta_json=excluded.meta_json,blocks_json=excluded.blocks_json,hash=excluded.hash`,
		accountID, deviceID, originID, m.Seq, m.Role, m.Kind, m.Body, m.At, m.ExternalID, meta, blocks, m.Hash)
	return err
}

// ---- 查询 ----

func mapSessionRow(r map[string]any) *Session {
	if r == nil {
		return nil
	}
	s := &Session{
		Key:              asString(r["device_id"]) + ":" + asString(r["origin_id"]),
		DeviceID:         asString(r["device_id"]),
		DeviceName:       asString(r["device_name"]),
		Platform:         asString(r["platform"]),
		OriginID:         asString(r["origin_id"]),
		AgentType:        asString(r["agent_type"]),
		Title:            asString(r["title"]),
		Model:            asString(r["model"]),
		Effort:           asString(r["effort"]),
		SourceExternalID: asString(r["source_external_id"]),
		UpdatedAt:        asInt64(r["updated_at"]),
		MessageCount:     asInt64(r["message_count"]),
		Preview:          asString(r["preview"]),
		Pinned:           asBool(r["pinned"]),
		Unread:           asInt64(r["unread"]),
		LastReadSeq:      asInt64(r["last_read_seq"]),
		ArtifactCount:    asInt64(r["artifact_count"]),
		Rev:              asInt64(r["rev"]),
		SyncedAt:         asInt64(r["synced_at"]),
	}
	if v, ok := r["cwd"]; ok && v != nil {
		c := asString(v)
		s.Cwd = &c
	}
	return s
}

func parseJSONPreserve(s string) any {
	if strings.TrimSpace(s) == "" {
		return nil
	}
	var v any
	dec := json.NewDecoder(strings.NewReader(s))
	dec.UseNumber()
	if err := dec.Decode(&v); err != nil {
		return nil
	}
	return v
}

func mapMessageRow(r map[string]any) Message {
	m := Message{
		Seq:        asInt64(r["seq"]),
		Role:       asString(r["role"]),
		Kind:       asString(r["kind"]),
		Body:       asString(r["body"]),
		At:         asInt64(r["at"]),
		ExternalID: asString(r["external_id"]),
		Hash:       asString(r["hash"]),
		Meta:       parseJSONPreserve(asString(r["meta_json"])),
	}
	if bj := asString(r["blocks_json"]); bj != "" {
		if blocks := parseJSONPreserve(bj); blocks != nil {
			if arr, ok := blocks.([]any); ok {
				m.Blocks = arr
			}
		}
	}
	return m
}

// ListSessions 会话列表（置顶优先，支持 agent/设备/关键词搜索与分页）。
func (s *Store) ListSessions(accountID, query, agentType, deviceID string, limit, offset int64) (*SessionListResult, error) {
	lim := clamp64(limit, 1, 200, 50)
	off := max64(0, offset)
	conds := []string{"account_id=?"}
	args := []any{accountID}
	if agentType != "" && agentType != "all" {
		conds = append(conds, "agent_type=?")
		args = append(args, clip(agentType, 20))
	}
	if deviceID != "" {
		conds = append(conds, "device_id=?")
		args = append(args, clip(deviceID, 64))
	}
	q := strings.TrimSpace(clip(query, 200))
	if q != "" {
		like := "%" + likeEscape(q) + "%"
		conds = append(conds, `(title LIKE ? ESCAPE '\' OR COALESCE(cwd,'') LIKE ? ESCAPE '\' OR origin_id LIKE ? ESCAPE '\' OR EXISTS(SELECT 1 FROM cloud_messages m WHERE m.account_id=cloud_sessions.account_id AND m.device_id=cloud_sessions.device_id AND m.origin_id=cloud_sessions.origin_id AND m.body LIKE ? ESCAPE '\' LIMIT 1))`)
		args = append(args, like, like, like, like)
	}
	where := strings.Join(conds, " AND ")

	totalRow, err := s.queryMap(s.db, "SELECT COUNT(*) AS c FROM cloud_sessions WHERE "+where, args...)
	if err != nil {
		return nil, err
	}
	total := asInt64(totalRow["c"])

	listArgs := append(append([]any{}, args...), lim, off)
	rows, err := s.queryMaps(s.db,
		`SELECT cloud_sessions.*, (SELECT COUNT(*) FROM cloud_artifacts a WHERE a.account_id=cloud_sessions.account_id AND a.device_id=cloud_sessions.device_id AND a.origin_id=cloud_sessions.origin_id) AS artifact_count
		 FROM cloud_sessions WHERE `+where+` ORDER BY pinned DESC, updated_at DESC LIMIT ? OFFSET ?`, listArgs...)
	if err != nil {
		return nil, err
	}
	sessions := make([]Session, 0, len(rows))
	for _, r := range rows {
		sessions = append(sessions, *mapSessionRow(r))
	}
	return &SessionListResult{Sessions: sessions, Total: total, Offset: off, Limit: lim, ServerTime: s.nowMs()}, nil
}

// AccountIDForDevice 按桌面设备 ID 反查最近活跃的云端账号。
// 桌面云同步当前一个设备只绑定一个账号；中继隧道本身只持有 host deviceId，
// 因此用最近更新时间选择账号，避免把同设备历史账号的数据混给当前手机隧道。
func (s *Store) AccountIDForDevice(deviceID string) (string, error) {
	deviceID = clip(deviceID, 64)
	if deviceID == "" {
		return "", nil
	}
	row, err := s.queryMap(s.db,
		`SELECT account_id FROM cloud_sessions WHERE device_id=?
		 GROUP BY account_id ORDER BY MAX(updated_at) DESC LIMIT 1`, deviceID)
	if err != nil {
		return "", err
	}
	if row == nil {
		return "", nil
	}
	return asString(row["account_id"]), nil
}

// GetMessages 取某会话消息；会话不存在返回 (nil,nil)。
func (s *Store) GetMessages(accountID, deviceID, originID string, fromSeq, limit int64) (*MessagesResult, error) {
	lim := clamp64(limit, 1, 1000, 500)
	from := max64(0, fromSeq)
	deviceID = clip(deviceID, 64)
	originID = clip(originID, 200)
	sessRow, err := s.queryMap(s.db,
		"SELECT * FROM cloud_sessions WHERE account_id=? AND device_id=? AND origin_id=?",
		accountID, deviceID, originID)
	if err != nil {
		return nil, err
	}
	if sessRow == nil {
		return nil, nil
	}
	rows, err := s.queryMaps(s.db,
		"SELECT * FROM cloud_messages WHERE account_id=? AND device_id=? AND origin_id=? AND seq>=? ORDER BY seq ASC LIMIT ?",
		accountID, sessRow["device_id"], sessRow["origin_id"], from, lim)
	if err != nil {
		return nil, err
	}
	msgs := make([]Message, 0, len(rows))
	for _, r := range rows {
		msgs = append(msgs, mapMessageRow(r))
	}
	maxRow, err := s.queryMap(s.db,
		"SELECT COALESCE(MAX(seq),0) AS mx FROM cloud_messages WHERE account_id=? AND device_id=? AND origin_id=?",
		accountID, sessRow["device_id"], sessRow["origin_id"])
	if err != nil {
		return nil, err
	}
	artRow, err := s.queryMap(s.db,
		"SELECT COUNT(*) AS c FROM cloud_artifacts WHERE account_id=? AND device_id=? AND origin_id=?",
		accountID, sessRow["device_id"], sessRow["origin_id"])
	if err != nil {
		return nil, err
	}
	sess := mapSessionRow(sessRow)
	sess.ArtifactCount = asInt64(artRow["c"])
	return &MessagesResult{
		Session: sess, Messages: msgs,
		MaxSeq: asInt64(maxRow["mx"]), ServerTime: s.nowMs(),
	}, nil
}

// PullChanges 增量变更游标；游标过期（早于最早保留变更）时返回 cursorExpired。
func (s *Store) PullChanges(accountID string, since, limit int64) (*ChangesResult, error) {
	lim := clamp64(limit, 1, 500, 200)
	sc := max64(0, since)
	oldestRow, err := s.queryMap(s.db,
		"SELECT COALESCE(MIN(change_id),0) AS m FROM cloud_changes WHERE account_id=?", accountID)
	if err != nil {
		return nil, err
	}
	oldest := asInt64(oldestRow["m"])
	if sc > 0 && oldest > 0 && sc < oldest-1 {
		return &ChangesResult{CursorExpired: true, Changes: []Change{}, NextCursor: sc, HasMore: false, ServerTime: s.nowMs()}, nil
	}
	rows, err := s.queryMaps(s.db,
		"SELECT change_id,device_id,origin_id,rev,at FROM cloud_changes WHERE account_id=? AND change_id>? ORDER BY change_id ASC LIMIT ?",
		accountID, sc, lim)
	if err != nil {
		return nil, err
	}
	changes := make([]Change, 0, len(rows))
	for _, r := range rows {
		changes = append(changes, Change{
			ChangeID: asInt64(r["change_id"]), DeviceID: asString(r["device_id"]),
			OriginID: asString(r["origin_id"]), Rev: asInt64(r["rev"]), At: asInt64(r["at"]),
		})
	}
	next := sc
	if len(changes) > 0 {
		next = changes[len(changes)-1].ChangeID
	}
	return &ChangesResult{
		CursorExpired: false, Changes: changes, NextCursor: next,
		HasMore: len(changes) == int(lim), ServerTime: s.nowMs(),
	}, nil
}

// PruneChanges 清理超过 maxAgeMs 的变更流水（默认 14 天）。
func (s *Store) PruneChanges(maxAgeMs int64) error {
	if maxAgeMs <= 0 {
		maxAgeMs = 14 * 24 * 3600 * 1000
	}
	_, err := s.exec(s.db, "DELETE FROM cloud_changes WHERE at < ?", s.nowMs()-maxAgeMs)
	return err
}

// ListArtifacts 产物库列表（按 kind/设备/会话/关键词过滤，分页）。
func (s *Store) ListArtifacts(accountID, query, kind, deviceID, originID string, limit, offset int64) (*ArtifactListResult, error) {
	lim := clamp64(limit, 1, 300, 100)
	off := max64(0, offset)
	conds := []string{"a.account_id=?"}
	args := []any{accountID}
	if kind != "" && kind != "all" {
		if kind == "doc" {
			conds = append(conds, "a.kind IN ('markdown','doc')")
		} else {
			conds = append(conds, "a.kind=?")
			args = append(args, clip(kind, 20))
		}
	}
	if deviceID != "" {
		conds = append(conds, "a.device_id=?")
		args = append(args, clip(deviceID, 64))
	}
	if originID != "" {
		conds = append(conds, "a.origin_id=?")
		args = append(args, clip(originID, 200))
	}
	q := strings.TrimSpace(clip(query, 200))
	if q != "" {
		like := "%" + likeEscape(q) + "%"
		conds = append(conds, `(a.name LIKE ? ESCAPE '\' OR COALESCE(s.title,'') LIKE ? ESCAPE '\' OR COALESCE(s.cwd,'') LIKE ? ESCAPE '\')`)
		args = append(args, like, like, like)
	}
	where := strings.Join(conds, " AND ")

	totalRow, err := s.queryMap(s.db,
		"SELECT COUNT(*) AS c FROM cloud_artifacts a LEFT JOIN cloud_sessions s ON s.account_id=a.account_id AND s.device_id=a.device_id AND s.origin_id=a.origin_id WHERE "+where, args...)
	if err != nil {
		return nil, err
	}
	total := asInt64(totalRow["c"])

	listArgs := append(append([]any{}, args...), lim, off)
	rows, err := s.queryMaps(s.db,
		`SELECT a.sha256,a.name,a.mime,a.size,a.kind,a.seq,a.updated_at,a.device_id,a.origin_id,
		        s.title AS session_title,s.cwd AS session_cwd,s.agent_type AS agent_type,s.device_name AS device_name
		 FROM cloud_artifacts a LEFT JOIN cloud_sessions s ON s.account_id=a.account_id AND s.device_id=a.device_id AND s.origin_id=a.origin_id
		 WHERE `+where+` ORDER BY a.updated_at DESC, a.seq DESC LIMIT ? OFFSET ?`, listArgs...)
	if err != nil {
		return nil, err
	}
	arts := make([]Artifact, 0, len(rows))
	for _, r := range rows {
		title := asString(r["session_title"])
		if title == "" {
			title = "（会话未同步标题）"
		}
		arts = append(arts, Artifact{
			Sha256: asString(r["sha256"]), Name: asString(r["name"]), Mime: asString(r["mime"]),
			Size: asInt64(r["size"]), Kind: asString(r["kind"]), Seq: asInt64(r["seq"]),
			UpdatedAt: asInt64(r["updated_at"]), DeviceID: asString(r["device_id"]), OriginID: asString(r["origin_id"]),
			SessionTitle: title, Cwd: asString(r["session_cwd"]), AgentType: asString(r["agent_type"]),
			DeviceName: asString(r["device_name"]),
		})
	}
	return &ArtifactListResult{OK: true, Artifacts: arts, Total: total, Offset: off, Limit: lim, ServerTime: s.nowMs()}, nil
}

// GetArtifactPreview 生成产物预览；renderMarkdown 由 HTTP 层注入（store 不依赖 Markdown 渲染器）。
func (s *Store) GetArtifactPreview(accountID, sha string, renderMarkdown func(string) string) (*ArtifactPreview, error) {
	sha = lowerHex(sha)
	if !reHex64.MatchString(sha) {
		return nil, nil
	}
	blob := s.GetBlob(accountID, sha)
	if blob == nil {
		return nil, nil
	}
	maxPreview := int64(2 * 1024 * 1024)
	isText := strings.HasPrefix(blob.Mime, "text/") ||
		blob.Mime == "application/json" || blob.Mime == "application/javascript" || blob.Mime == "application/xml"
	if !isText {
		return &ArtifactPreview{OK: true, Kind: "binary", Size: blob.Size, Mime: blob.Mime}, nil
	}
	f, err := os.Open(blob.Path)
	if err != nil {
		return &ArtifactPreview{OK: true, Kind: "binary", Size: blob.Size, Mime: blob.Mime}, nil
	}
	defer f.Close()
	buf := make([]byte, maxPreview)
	n, _ := f.Read(buf)
	raw := string(buf[:n])
	truncated := blob.Size > maxPreview
	if blob.Mime == "text/markdown" {
		html := ""
		if renderMarkdown != nil {
			html = renderMarkdown(raw)
		}
		return &ArtifactPreview{OK: true, Kind: "markdown", Size: blob.Size, Mime: blob.Mime, HTML: html, Truncated: truncated}, nil
	}
	return &ArtifactPreview{OK: true, Kind: "text", Size: blob.Size, Mime: blob.Mime, Text: raw, Truncated: truncated}, nil
}

// Stats 账号级统计。
func (s *Store) Stats(accountID string) (*Stats, error) {
	sess, _ := s.queryMap(s.db, "SELECT COUNT(*) AS c, COALESCE(MAX(synced_at),0) AS lastSync FROM cloud_sessions WHERE account_id=?", accountID)
	msg, _ := s.queryMap(s.db, "SELECT COUNT(*) AS c FROM cloud_messages WHERE account_id=?", accountID)
	dev, _ := s.queryMap(s.db, "SELECT COUNT(DISTINCT device_id) AS c FROM cloud_sessions WHERE account_id=?", accountID)
	art, _ := s.queryMap(s.db, "SELECT COUNT(*) AS c FROM cloud_artifacts WHERE account_id=?", accountID)
	blb, _ := s.queryMap(s.db, "SELECT COALESCE(SUM(size),0) AS bytes FROM cloud_blobs WHERE account_id=?", accountID)
	rs, _ := s.queryMap(s.db, "SELECT COUNT(*) AS c FROM cloud_raw_sources WHERE account_id=?", accountID)
	re, _ := s.queryMap(s.db, "SELECT COUNT(*) AS c, COALESCE(SUM(LENGTH(payload)),0) AS bytes FROM cloud_raw_events WHERE account_id=?", accountID)
	return &Stats{
		Sessions: asInt64(sess["c"]), Messages: asInt64(msg["c"]), Devices: asInt64(dev["c"]),
		Artifacts: asInt64(art["c"]), BlobBytes: asInt64(blb["bytes"]), LastSyncAt: asInt64(sess["lastSync"]),
		RawSources: asInt64(rs["c"]), RawEvents: asInt64(re["c"]), RawBytes: asInt64(re["bytes"]),
		RawQuotaBytes: s.rawQuotaBytes,
	}, nil
}

// ---- 小工具 ----

func boolToInt(b bool) int64 {
	if b {
		return 1
	}
	return 0
}

func max64(a, b int64) int64 {
	if a > b {
		return a
	}
	return b
}

func min64(a, b int64) int64 {
	if a < b {
		return a
	}
	return b
}

func clamp64(v, lo, hi, def int64) int64 {
	if v <= 0 {
		return def
	}
	if v < lo {
		return lo
	}
	if v > hi {
		return hi
	}
	return v
}
