package store

import (
	"io"
	"os"
	"path/filepath"
)

// BlobMeta 是 blob 的数据库元数据 + 磁盘路径。
type BlobMeta struct {
	Sha256 string
	Path   string
	Size   int64
	Mime   string
}

// BlobPutResult 是写入结果；Deduped 表示该内容此前已存在（未重复写盘/计配额）。
type BlobPutResult struct {
	Sha256  string `json:"sha256"`
	Size    int64  `json:"size"`
	Mime    string `json:"mime"`
	Deduped bool   `json:"deduped"`
}

func (s *Store) blobPath(accountID, sha string) string {
	return filepath.Join(s.blobDir, sha256HexString(accountID)[:16], sha)
}

// GetBlob 按账号 + sha 取 blob；元数据或磁盘文件缺失均返回 nil。
func (s *Store) GetBlob(accountID, sha string) *BlobMeta {
	return s.getBlobQ(s.db, accountID, sha)
}

// getBlobQ 允许在事务连接 q 上查询，避免单连接池下事务内再取连接造成死锁。
func (s *Store) getBlobQ(q queryer, accountID, sha string) *BlobMeta {
	sha = lowerHex(sha)
	if !reHex64.MatchString(sha) {
		return nil
	}
	row, err := s.queryMap(q,
		"SELECT sha256,size,mime FROM cloud_blobs WHERE account_id=? AND sha256=?", accountID, sha)
	if err != nil || row == nil {
		return nil
	}
	p := s.blobPath(accountID, sha)
	st, err := os.Stat(p)
	if err != nil || st.IsDir() {
		return nil
	}
	return &BlobMeta{Sha256: sha, Path: p, Size: asInt64(row["size"]), Mime: asString(row["mime"])}
}

// PutBlob 校验内容哈希后落盘并登记；新内容受单文件 12MB 与账号 2GB 配额限制。
func (s *Store) PutBlob(accountID, sha, mime string, data []byte) (*BlobPutResult, error) {
	sha = lowerHex(sha)
	if !reHex64.MatchString(sha) {
		return nil, fail(400, "x-content-sha256 不合法")
	}
	if len(data) == 0 || int64(len(data)) > s.maxBlobBytes {
		return nil, fail(413, "附件大小需在 1 字节 ~ 12MB 之间")
	}
	if got := sha256HexBytes(data); got != sha {
		return nil, fail(400, "附件内容与 x-content-sha256 不一致")
	}
	if mime == "" {
		mime = "application/octet-stream"
	}
	mime = clip(mime, 160)

	used, err := s.blobBytes(accountID)
	if err != nil {
		return nil, err
	}
	existing, _ := s.queryMap(s.db,
		"SELECT size FROM cloud_blobs WHERE account_id=? AND sha256=?", accountID, sha)
	if existing == nil && used+int64(len(data)) > s.quotaBytesPerAccount {
		return nil, failCode(507, "blob_quota_exceeded", "云端附件配额已用满（2GB），请在桌面端清理旧附件或联系管理员")
	}

	p := s.blobPath(accountID, sha)
	if _, err := os.Stat(p); os.IsNotExist(err) {
		if err := os.MkdirAll(filepath.Dir(p), 0o700); err != nil {
			return nil, err
		}
		if err := os.WriteFile(p, data, 0o600); err != nil {
			return nil, err
		}
	}
	ts := s.nowMs()
	_, err = s.exec(s.db,
		`INSERT INTO cloud_blobs(account_id,sha256,size,mime,created_at)
		 VALUES(?,?,?,?,?)
		 ON CONFLICT(account_id,sha256) DO NOTHING`,
		accountID, sha, int64(len(data)), mime, ts)
	if err != nil {
		return nil, err
	}
	return &BlobPutResult{
		Sha256:  sha,
		Size:    int64(len(data)),
		Mime:    mime,
		Deduped: existing != nil,
	}, nil
}

func (s *Store) blobBytes(accountID string) (int64, error) {
	row, err := s.queryMap(s.db, "SELECT COALESCE(SUM(size),0) AS bytes FROM cloud_blobs WHERE account_id=?", accountID)
	if err != nil {
		return 0, err
	}
	return asInt64(row["bytes"]), nil
}

// OpenBlob 打开 blob 文件供流式下载；调用方负责 Close。
func (s *Store) OpenBlob(accountID, sha string) (*BlobMeta, io.ReadCloser, error) {
	meta := s.GetBlob(accountID, sha)
	if meta == nil {
		return nil, nil, fail(404, "附件不存在")
	}
	f, err := os.Open(meta.Path)
	if err != nil {
		return nil, nil, fail(404, "附件文件缺失")
	}
	return meta, f, nil
}

func lowerHex(s string) string {
	out := make([]byte, len(s))
	for i := 0; i < len(s); i++ {
		c := s[i]
		if c >= 'A' && c <= 'F' {
			c += 32
		}
		out[i] = c
	}
	return string(out)
}
