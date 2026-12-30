package store

import (
	"strings"
)

// SendTask 是网页 → 桌面智能体的发信任务（account + device 双重隔离）。
type SendTask struct {
	ID          string `json:"id"`
	DeviceID    string `json:"deviceId"`
	OriginID    string `json:"originId"`
	Body        string `json:"body"`
	ClientMsgID string `json:"clientMsgId"`
	Status      string `json:"status"`
	Attempts    int64  `json:"attempts"`
	Result      string `json:"result"`
	Error       string `json:"error"`
	NotBefore   int64  `json:"notBefore"`
	CreatedAt   int64  `json:"createdAt"`
	ClaimedAt   int64  `json:"claimedAt"`
	FinishedAt  int64  `json:"finishedAt"`
	UpdatedAt   int64  `json:"updatedAt"`
}

type EnqueueSendInput struct {
	AccountID   string
	DeviceID    string
	OriginID    string
	Body        string
	ClientMsgID string
}

type EnqueueSendResult struct {
	Task    *SendTask `json:"task"`
	Deduped bool      `json:"deduped"`
}

type ClaimSendResult struct {
	Tasks      []SendTask `json:"tasks"`
	ServerTime int64      `json:"serverTime"`
}

type CompleteSendInput struct {
	AccountID string
	ID        string
	OK        bool
	Result    string
	Error     string
	Requeue   bool
}

type CompleteSendResult struct {
	OK       bool      `json:"ok"`
	Task     *SendTask `json:"task,omitempty"`
	Ignored  bool      `json:"ignored,omitempty"`
	Requeued bool      `json:"requeued,omitempty"`
}

var webSendTypes = map[string]bool{"codex": true, "doubao": true, "ruyi": true}

func mapSendTask(r map[string]any) *SendTask {
	if r == nil {
		return nil
	}
	return &SendTask{
		ID:          asString(r["id"]),
		DeviceID:    asString(r["device_id"]),
		OriginID:    asString(r["origin_id"]),
		Body:        asString(r["body"]),
		ClientMsgID: asString(r["client_msg_id"]),
		Status:      asString(r["status"]),
		Attempts:    asInt64(r["attempts"]),
		Result:      asString(r["result"]),
		Error:       asString(r["error"]),
		NotBefore:   asInt64(r["not_before"]),
		CreatedAt:   asInt64(r["created_at"]),
		ClaimedAt:   asInt64(r["claimed_at"]),
		FinishedAt:  asInt64(r["finished_at"]),
		UpdatedAt:   asInt64(r["updated_at"]),
	}
}

// EnqueueSendTask 网页发消息入队；同 clientMsgId 幂等去重。
func (s *Store) EnqueueSendTask(in EnqueueSendInput) (*EnqueueSendResult, error) {
	did := strings.TrimSpace(in.DeviceID)
	oid := strings.TrimSpace(in.OriginID)
	text := strings.TrimSpace(in.Body)
	cmid := strings.TrimSpace(in.ClientMsgID)
	if did == "" || oid == "" || len(did) > 64 || len(oid) > 200 {
		return nil, fail(400, "缺少有效的目标设备或会话标识")
	}
	if text == "" || utf16Len(text) > 20000 {
		return nil, fail(400, "消息内容需为 1~20000 字")
	}
	if !reClientMsgID.MatchString(cmid) {
		return nil, fail(400, "clientMsgId 格式无效")
	}

	sess, err := s.queryMap(s.db,
		"SELECT agent_type,title FROM cloud_sessions WHERE account_id=? AND device_id=? AND origin_id=?",
		in.AccountID, did, oid)
	if err != nil {
		return nil, err
	}
	if sess == nil {
		return nil, fail(404, "云端会话不存在或不属于当前账号")
	}
	if !webSendTypes[asString(sess["agent_type"])] {
		return nil, fail(400, "该类型会话暂不支持网页直接发消息（WorkBuddy 仅支持只读，或可在桌面端跨机恢复）")
	}

	existing, err := s.queryMap(s.db,
		"SELECT * FROM cloud_send_tasks WHERE account_id=? AND client_msg_id=?", in.AccountID, cmid)
	if err != nil {
		return nil, err
	}
	if existing != nil {
		return &EnqueueSendResult{Task: mapSendTask(existing), Deduped: true}, nil
	}

	ts := s.nowMs()
	id := randomHex(12)
	_, err = s.exec(s.db,
		`INSERT INTO cloud_send_tasks(id,account_id,device_id,origin_id,body,client_msg_id,status,attempts,not_before,result,error,created_at,claimed_at,finished_at,updated_at)
		 VALUES(?,?,?,?,?,?, 'queued',0,0,'','',?,0,0,?)`,
		id, in.AccountID, did, oid, text, cmid, ts, ts)
	if err != nil {
		return nil, err
	}
	row, err := s.queryMap(s.db, "SELECT * FROM cloud_send_tasks WHERE id=?", id)
	if err != nil {
		return nil, err
	}
	return &EnqueueSendResult{Task: mapSendTask(row), Deduped: false}, nil
}

// ClaimSendTasks 桌面端认领待发任务；顺带清理过期/超时任务。
func (s *Store) ClaimSendTasks(accountID, deviceID string, limit int64) (*ClaimSendResult, error) {
	did := strings.TrimSpace(deviceID)
	if did == "" {
		return nil, fail(400, "缺少 deviceId")
	}
	ts := s.nowMs()
	lim := clamp64(limit, 1, 10, 3)
	result := &ClaimSendResult{Tasks: []SendTask{}, ServerTime: ts}

	err := s.withTx(func(q queryer) error {
		// 24h 未投递的 queued 过期。
		if _, err := s.exec(q,
			"UPDATE cloud_send_tasks SET status='failed',error='超过 24 小时未被目标电脑接收，消息已过期',finished_at=?,updated_at=? WHERE account_id=? AND status='queued' AND created_at<?",
			ts, ts, accountID, ts-86400000); err != nil {
			return err
		}
		// 20 分钟未回报的 running：前 3 次回队，否则失败。
		stale, err := s.queryMaps(q,
			"SELECT id,attempts FROM cloud_send_tasks WHERE account_id=? AND status='running' AND claimed_at<?",
			accountID, ts-20*60000)
		if err != nil {
			return err
		}
		for _, st := range stale {
			id := asString(st["id"])
			if asInt64(st["attempts"]) < 3 {
				if _, err := s.exec(q,
					"UPDATE cloud_send_tasks SET status='queued',not_before=?,claimed_at=0,updated_at=? WHERE id=? AND account_id=?",
					ts+30000, ts, id, accountID); err != nil {
					return err
				}
			} else {
				if _, err := s.exec(q,
					"UPDATE cloud_send_tasks SET status='failed',error='目标电脑执行超时未回报结果',finished_at=?,updated_at=? WHERE id=? AND account_id=?",
					ts, ts, id, accountID); err != nil {
					return err
				}
			}
		}
		rows, err := s.queryMaps(q,
			"SELECT * FROM cloud_send_tasks WHERE account_id=? AND device_id=? AND status='queued' AND not_before<=? ORDER BY created_at ASC LIMIT ?",
			accountID, did, ts, lim)
		if err != nil {
			return err
		}
		for _, r := range rows {
			id := asString(r["id"])
			res, err := s.exec(q,
				"UPDATE cloud_send_tasks SET status='running',claimed_at=?,attempts=attempts+1,updated_at=? WHERE id=? AND account_id=? AND status='queued'",
				ts, ts, id, accountID)
			if err != nil {
				return err
			}
			n, _ := res.RowsAffected()
			if n == 1 {
				row, err := s.queryMap(q, "SELECT * FROM cloud_send_tasks WHERE id=?", id)
				if err != nil {
					return err
				}
				if t := mapSendTask(row); t != nil {
					result.Tasks = append(result.Tasks, *t)
				}
			}
		}
		return nil
	})
	if err != nil {
		return nil, err
	}
	return result, nil
}

// CompleteSendTask 桌面端回报执行结果；requeue 时按 attempts 延迟重排。
func (s *Store) CompleteSendTask(in CompleteSendInput) (*CompleteSendResult, error) {
	row, err := s.queryMap(s.db,
		"SELECT * FROM cloud_send_tasks WHERE id=? AND account_id=?", strings.TrimSpace(in.ID), in.AccountID)
	if err != nil {
		return nil, err
	}
	if row == nil {
		return nil, fail(404, "发送任务不存在")
	}
	if asString(row["status"]) != "running" {
		return &CompleteSendResult{OK: true, Task: mapSendTask(row), Ignored: true}, nil
	}
	ts := s.nowMs()
	if in.Requeue && asInt64(row["attempts"]) < 15 {
		if _, err := s.exec(s.db,
			"UPDATE cloud_send_tasks SET status='queued',not_before=?,claimed_at=0,error='会话忙，稍后自动重试',updated_at=? WHERE id=? AND account_id=?",
			ts+12000, ts, in.ID, in.AccountID); err != nil {
			return nil, err
		}
		return &CompleteSendResult{OK: true, Requeued: true}, nil
	}
	finalOK := in.OK && !in.Requeue
	finalStatus := "failed"
	resultText := ""
	errText := clip(firstNonEmpty(in.Error, "目标电脑执行失败"), 1000)
	if finalOK {
		finalStatus = "completed"
		resultText = clip(in.Result, 12000)
		errText = ""
	}
	if _, err := s.exec(s.db,
		"UPDATE cloud_send_tasks SET status=?,result=?,error=?,finished_at=?,updated_at=? WHERE id=? AND account_id=?",
		finalStatus, resultText, errText, ts, ts, in.ID, in.AccountID); err != nil {
		return nil, err
	}
	updated, err := s.queryMap(s.db, "SELECT * FROM cloud_send_tasks WHERE id=?", in.ID)
	if err != nil {
		return nil, err
	}
	return &CompleteSendResult{OK: true, Task: mapSendTask(updated)}, nil
}

// ListSendTasks 网页端查看某会话/设备的发信任务。
func (s *Store) ListSendTasks(accountID, deviceID, originID string, limit int64) ([]SendTask, error) {
	conds := []string{"account_id=?"}
	args := []any{accountID}
	if deviceID != "" {
		conds = append(conds, "device_id=?")
		args = append(args, clip(deviceID, 64))
	}
	if originID != "" {
		conds = append(conds, "origin_id=?")
		args = append(args, clip(originID, 200))
	}
	lim := clamp64(limit, 1, 100, 30)
	rows, err := s.queryMaps(s.db,
		"SELECT * FROM cloud_send_tasks WHERE "+strings.Join(conds, " AND ")+" ORDER BY created_at DESC LIMIT ?",
		append(args, lim)...)
	if err != nil {
		return nil, err
	}
	out := make([]SendTask, 0, len(rows))
	for _, r := range rows {
		if t := mapSendTask(r); t != nil {
			out = append(out, *t)
		}
	}
	return out, nil
}

// PruneSendTasks 清理 7 天前已结束的任务。
func (s *Store) PruneSendTasks() error {
	cutoff := s.nowMs() - 7*86400000
	_, err := s.exec(s.db,
		"DELETE FROM cloud_send_tasks WHERE status IN ('completed','failed') AND finished_at>0 AND finished_at<?", cutoff)
	return err
}
