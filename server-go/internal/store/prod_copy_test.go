package store

import (
	"encoding/json"
	"os"
	"path/filepath"
	"testing"
)

// TestProductionCopySmoke 仅在设置 AH_CLOUD_COPY 时运行：
// 指向一份从线上只读复制的 cloud-sync.sqlite（含 -wal/-shm），
// 验证 Go 存储层能直接打开 Node 版写入的真实数据库、扫描全部关键表，
// 并可用 ~/.compere/cloud-sync.json 里的真实令牌完成鉴权。
//
//	AH_CLOUD_COPY=/tmp/ah-cloud-copy/cloud-sync.sqlite \
//	AH_CLOUD_TOKEN_FILE=$HOME/.compere/cloud-sync.json \
//	go test ./internal/store/ -run TestProductionCopySmoke -v
func TestProductionCopySmoke(t *testing.T) {
	dbPath := os.Getenv("AH_CLOUD_COPY")
	if dbPath == "" {
		t.Skip("跳过：未设置 AH_CLOUD_COPY（生产库副本路径）")
	}
	dir := filepath.Dir(dbPath)
	s, err := Open(Config{
		FilePath: dbPath,
		BlobDir:  filepath.Join(dir, "blobs"),
	})
	if err != nil {
		t.Fatalf("Go 打开生产副本失败: %v", err)
	}
	defer s.Close()

	st, err := s.Stats("oymy")
	if err != nil {
		t.Fatalf("stats: %v", err)
	}
	t.Logf("STATS sessions=%d messages=%d devices=%d artifacts=%d blobBytes=%d rawSources=%d rawEvents=%d lastSync=%d",
		st.Sessions, st.Messages, st.Devices, st.Artifacts, st.BlobBytes, st.RawSources, st.RawEvents, st.LastSyncAt)
	if st.Messages < 30000 || st.Sessions < 1000 {
		t.Fatalf("副本数据量异常偏小: %+v", st)
	}

	list, err := s.ListSessions("oymy", "", "", "", 30, 0)
	if err != nil {
		t.Fatalf("list sessions: %v", err)
	}
	if list.Total < 1000 || len(list.Sessions) == 0 {
		t.Fatalf("会话列表异常: total=%d len=%d", list.Total, len(list.Sessions))
	}
	t.Logf("LIST total=%d returned=%d first=%q agent=%s device=%s pinned=%v art=%d",
		list.Total, len(list.Sessions), list.Sessions[0].Title, list.Sessions[0].AgentType,
		list.Sessions[0].DeviceID, list.Sessions[0].Pinned, list.Sessions[0].ArtifactCount)

	// 扫描前 30 个会话的消息，覆盖 meta_json/blocks_json 真实行。
	readMsgs := 0
	for i := 0; i < len(list.Sessions) && i < 30; i++ {
		ss := list.Sessions[i]
		mr, err := s.GetMessages("oymy", ss.DeviceID, ss.OriginID, 0, 1000)
		if err != nil {
			t.Fatalf("getMessages %s/%s: %v", ss.DeviceID, ss.OriginID, err)
		}
		if mr != nil {
			readMsgs += len(mr.Messages)
			if len(mr.Messages) > 0 && i == 0 {
				b, _ := json.Marshal(mr.Messages[0])
				t.Logf("FIRST_MSG keys sample: %s", truncate(string(b), 400))
			}
		}
	}
	if readMsgs == 0 {
		t.Fatal("前 30 个会话未读到任何消息")
	}
	t.Logf("READ_MESSAGES_OK count=%d", readMsgs)

	ch, err := s.PullChanges("oymy", 0, 5)
	if err != nil {
		t.Fatalf("pullChanges: %v", err)
	}
	t.Logf("CHANGES cursor=%d returned=%d hasMore=%v expired=%v", ch.NextCursor, len(ch.Changes), ch.HasMore, ch.CursorExpired)

	arts, err := s.ListArtifacts("oymy", "", "", "", "", 5, 0)
	if err != nil {
		t.Fatalf("list artifacts: %v", err)
	}
	t.Logf("ARTIFACTS total=%d returned=%d", arts.Total, len(arts.Artifacts))

	// 真实令牌跨运行时鉴权（不打印令牌明文）。
	tokenFile := os.Getenv("AH_CLOUD_TOKEN_FILE")
	if tokenFile == "" {
		tokenFile = filepath.Join(os.Getenv("HOME"), ".compere", "cloud-sync.json")
	}
	if raw, err := os.ReadFile(tokenFile); err == nil {
		var cfg struct {
			Token     string `json:"token"`
			AccountID string `json:"accountId"`
		}
		if err := json.Unmarshal(raw, &cfg); err != nil {
			t.Fatalf("parse token file: %v", err)
		}
		if cfg.Token != "" {
			auth, err := s.Authenticate(cfg.Token)
			if err != nil {
				t.Fatalf("authenticate real token: %v", err)
			}
			if auth == nil {
				t.Fatal("真实令牌在 Go 存储上鉴权失败（sha256/哈希不一致？）")
			}
			t.Logf("AUTH_OK account=%s role=%s label=%q", auth.AccountID, auth.Role, auth.Label)
			if cfg.AccountID != "" && auth.AccountID != cfg.AccountID {
				t.Fatalf("账号不一致: token=%s auth=%s", cfg.AccountID, auth.AccountID)
			}
			if bad, _ := s.Authenticate(cfg.Token + "x"); bad != nil {
				t.Fatal("被篡改令牌不应通过")
			}
		}
	} else {
		t.Logf("跳过真实令牌校验（无 %s）", tokenFile)
	}
}

func truncate(s string, n int) string {
	if len(s) <= n {
		return s
	}
	return s[:n] + "…"
}
