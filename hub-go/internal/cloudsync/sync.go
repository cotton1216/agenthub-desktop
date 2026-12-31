package cloudsync

import (
	"bytes"
	"context"
	"encoding/json"
	"errors"
	"log"
	"net/http"
	"sort"
	"strings"
	"sync"
	"time"
)

const (
	// maxSessionsPerRun 单次同步最多处理的脏会话数（Node 默认 60）。
	maxSessionsPerRun = 60
	// pushBatchSessions / pushBatchBytes 拆包上限（Node：15 个会话且 ≤8MB）。
	pushBatchSessions = 15
	pushBatchBytes    = 8 * 1024 * 1024
	// pullChangesLimit / pullRounds / messagePageLimit / messagePages 对齐 Node。
	pullChangesLimit = 200
	pullRounds       = 10
	messagePageLimit = 500
	messagePages     = 20
)

const (
	goPushStatePrefix     = "cloud_push_state_go:"
	legacyPushStatePrefix = "cloud_push_state:"
	pullCursorKey         = "cloud_pull_cursor"
)

// PushStats 推送阶段统计。
type PushStats struct {
	Candidates            int   `json:"candidates"`
	ScannedDirty          int   `json:"scannedDirty"`
	PushedSessions        int   `json:"pushedSessionsCount"`
	ChangedOnServer       int64 `json:"changedOnServer"`
	MessagesUpserted      int64 `json:"messagesUpsertedOnServer"`
	SkippedClean          int   `json:"skippedClean"`
	SkippedEmpty          int   `json:"skippedEmpty"`
	QueuedNextRun         int   `json:"queuedNextRun"`
	TotalMessagesPrepared int   `json:"totalMessagesPrepared"`
	Batches               int   `json:"batches"`
	EstimatedBytes        int64 `json:"estimatedBytes"`
	DryRun                bool  `json:"dryRun"`
}

// PullStats 拉取阶段统计。
type PullStats struct {
	PulledSessions int   `json:"pulledSessions"`
	Cursor         int64 `json:"cursor"`
	FallbackFull   bool  `json:"fallbackFull"`
	ChangesPending int   `json:"changesPending"`
	DryRun         bool  `json:"dryRun"`
}

// RunResult 一次同步的完整结果。
type RunResult struct {
	OK         bool       `json:"ok"`
	Busy       bool       `json:"busy,omitempty"`
	StartedAt  int64      `json:"startedAt"`
	FinishedAt int64      `json:"finishedAt,omitempty"`
	DryRun     bool       `json:"dryRun"`
	Push       *PushStats `json:"push,omitempty"`
	Pull       *PullStats `json:"pull,omitempty"`
	Error      string     `json:"error,omitempty"`
}

// RunOptions 控制一次同步。
type RunOptions struct {
	Direction   string // both|push|pull
	MaxSessions int
	FullPull    bool
	DryRun      bool
}

type pushState struct {
	GoV         int    `json:"goV"`
	QuickSig    string `json:"quickSig"`
	MaxSeq      int64  `json:"maxSeq"`
	PushedCount int    `json:"pushedCount"`
	PushedAt    int64  `json:"pushedAt"`
	Imported    bool   `json:"imported,omitempty"`
}

type legacyPushState struct {
	QuickSig    string `json:"quickSig"`
	MaxSeq      int64  `json:"maxSeq"`
	PushedCount int    `json:"pushedCount"`
}

type pullCursor struct {
	Since     int64 `json:"since"`
	UpdatedAt int64 `json:"updatedAt"`
}

type preparedSession struct {
	req         PushSession
	id          string
	quickSig    string
	maxSeq      int64
	pushedCount int
	imported    bool
	estBytes    int64
}

// Service 编排 push/pull 与定时调度，并发安全（同一时刻只跑一轮）。
type Service struct {
	cfg     *Config
	client  Client
	src     Source
	homeDir string
	log     *log.Logger

	mu      sync.Mutex
	running bool
	last    *RunResult

	stopOnce sync.Once
	stopCh   chan struct{}
	wg       sync.WaitGroup
}

// NewService 构造同步服务。
func NewService(cfg *Config, client Client, src Source, homeDir string, logger *log.Logger) *Service {
	if logger == nil {
		logger = log.Default()
	}
	return &Service{
		cfg:     cfg,
		client:  client,
		src:     src,
		homeDir: homeDir,
		log:     logger,
		stopCh:  make(chan struct{}),
	}
}

// Status 返回可观测状态（配置脱敏 + 最近结果 + 是否运行中）。
func (s *Service) Status() map[string]any {
	s.mu.Lock()
	defer s.mu.Unlock()
	out := s.cfg.PublicMap()
	out["running"] = s.running
	out["lastResult"] = s.last
	return out
}

// Start 启动定时同步：启动 2s 后先跑一轮，之后按 intervalSec 轮询。
func (s *Service) Start(ctx context.Context) {
	interval := time.Duration(s.cfg.IntervalSec) * time.Second
	s.wg.Add(1)
	go func() {
		defer s.wg.Done()
		select {
		case <-ctx.Done():
			return
		case <-s.stopCh:
			return
		case <-time.After(2 * time.Second):
		}
		s.runScheduled(ctx)
		ticker := time.NewTicker(interval)
		defer ticker.Stop()
		for {
			select {
			case <-ctx.Done():
				return
			case <-s.stopCh:
				return
			case <-ticker.C:
				s.runScheduled(ctx)
			}
		}
	}()
}

// Stop 停止调度（不等待正在进行的 HTTP 请求，由 ctx 取消）。
func (s *Service) Stop() {
	s.stopOnce.Do(func() { close(s.stopCh) })
	s.wg.Wait()
}

func (s *Service) runScheduled(ctx context.Context) {
	if s.cfg.Enabled == false || !s.cfg.Configured() {
		return
	}
	if _, err := s.RunOnce(ctx, RunOptions{Direction: "both"}); err != nil {
		s.log.Printf("[cloud-sync] 自动同步异常: %v", err)
	}
}

// RunOnce 执行一轮同步。已有任务在跑时返回 busy 结果而不是并发执行。
func (s *Service) RunOnce(ctx context.Context, opts RunOptions) (*RunResult, error) {
	if opts.Direction == "" {
		opts.Direction = "both"
	}
	if opts.MaxSessions <= 0 {
		opts.MaxSessions = maxSessionsPerRun
	}
	s.mu.Lock()
	if s.running {
		s.mu.Unlock()
		return &RunResult{OK: false, Busy: true, StartedAt: nowMS()}, nil
	}
	s.running = true
	s.mu.Unlock()
	defer func() {
		s.mu.Lock()
		s.running = false
		s.mu.Unlock()
	}()

	result := &RunResult{OK: true, StartedAt: nowMS(), DryRun: opts.DryRun}
	var phaseErr error

	if opts.Direction == "push" || opts.Direction == "both" {
		if s.cfg.AutoPush || opts.Direction == "push" {
			stats, err := s.runPush(ctx, opts.MaxSessions, opts.DryRun)
			result.Push = stats
			if err != nil {
				phaseErr = err
				result.Error = err.Error()
				s.log.Printf("[cloud-sync] push 失败: %v", err)
			} else if !opts.DryRun {
				s.cfg.LastPushAt = nowMS()
			}
		}
	}

	if opts.Direction == "pull" || opts.Direction == "both" {
		if s.cfg.AutoPull || opts.Direction == "pull" {
			stats, err := s.runPull(ctx, opts.MaxSessions, opts.FullPull, opts.DryRun)
			result.Pull = stats
			if err != nil {
				if result.Error != "" {
					result.Error += "；"
				}
				result.Error += err.Error()
				phaseErr = err
				s.log.Printf("[cloud-sync] pull 失败: %v", err)
			} else if !opts.DryRun {
				s.cfg.LastPullAt = nowMS()
			}
		}
	}

	result.FinishedAt = nowMS()
	result.OK = result.Error == ""

	if !opts.DryRun {
		if raw, err := json.Marshal(map[string]any{
			"at":   result.FinishedAt,
			"push": result.Push,
			"pull": result.Pull,
		}); err == nil {
			s.cfg.LastResult = raw
		}
		s.cfg.LastError = result.Error
		if err := s.cfg.Save(s.homeDir); err != nil {
			s.log.Printf("[cloud-sync] 保存配置状态失败: %v", err)
		}
	}

	s.mu.Lock()
	s.last = result
	s.mu.Unlock()
	return result, phaseErr
}

// ---------------- push ----------------

func (s *Service) runPush(ctx context.Context, maxSessions int, dryRun bool) (*PushStats, error) {
	stats := &PushStats{DryRun: dryRun}
	candidates, err := s.src.ListCandidateSessions(ctx, nil)
	if err != nil {
		return nil, err
	}
	stats.Candidates = len(candidates)

	items := make([]preparedSession, 0, maxSessions)
	for _, row := range candidates {
		state, hasState, err := s.loadPushState(ctx, row.ID)
		if err != nil {
			return nil, err
		}
		sig := quickSigOf(row)
		if hasState && state.QuickSig == sig {
			stats.SkippedClean++
			continue
		}
		stats.ScannedDirty++
		if len(items) >= maxSessions {
			stats.QueuedNextRun++
			continue
		}

		rawMsgs, err := s.src.GetMessages(ctx, row.ID)
		if err != nil {
			return nil, err
		}
		msgs := prepareMessages(rawMsgs, s.cfg.RedactSecrets)
		if len(msgs) == 0 {
			stats.SkippedEmpty++
			continue
		}

		maxSeq, minSeq := int64(0), int64(0)
		for _, m := range msgs {
			if m.Seq > maxSeq {
				maxSeq = m.Seq
			}
			if minSeq == 0 || m.Seq < minSeq {
				minSeq = m.Seq
			}
		}
		continuous := len(msgs) == 0 || (maxSeq-minSeq+1 == int64(len(msgs)) && minSeq == 1)
		full := decideFullSnapshot(state, hasState, continuous, len(msgs))

		sendMsgs := msgs
		if !full {
			overlapFrom := max64(1, state.MaxSeq-12)
			sendMsgs = make([]PushMessage, 0, len(msgs))
			for _, m := range msgs {
				if m.Seq >= overlapFrom {
					sendMsgs = append(sendMsgs, m)
				}
			}
		}

		preview := RedactSecrets(row.Preview)
		preview = truncateRunes(preview, 600)
		req := PushSession{
			OriginID:         row.ID,
			AgentType:        row.AgentType,
			Title:            row.Title,
			Cwd:              derefString(row.Cwd),
			Model:            row.Model,
			Effort:           row.Effort,
			SourceExternalID: row.ExternalID,
			UpdatedAt:        updatedAtForPush(row.UpdatedAt),
			MessageCount:     row.MessageCount,
			Preview:          preview,
			Pinned:           row.Pinned,
			Unread:           row.Unread,
			LastReadSeq:      row.LastReadSeq,
			FullSnapshot:     full,
			Messages:         sendMsgs,
		}
		bodyBytes, _ := json.Marshal(sendMsgs)
		estBytes := int64(len(bodyBytes))*2 + 2000
		items = append(items, preparedSession{
			req:         req,
			id:          row.ID,
			quickSig:    sig,
			maxSeq:      maxSeq,
			pushedCount: len(msgs),
			imported:    hasState && state.Imported,
			estBytes:    estBytes,
		})
		stats.TotalMessagesPrepared += len(sendMsgs)
		stats.EstimatedBytes += estBytes
	}

	stats.PushedSessions = len(items)
	if dryRun {
		stats.Batches = countBatches(items)
		return stats, nil
	}

	// 按 15 会话 / 8MB 拆包，整批成功后才推进游标。
	var batch []preparedSession
	var batchBytes int64
	flush := func() error {
		if len(batch) == 0 {
			return nil
		}
		sessions := make([]PushSession, 0, len(batch))
		for _, it := range batch {
			sessions = append(sessions, it.req)
		}
		res, err := s.client.Push(ctx, &PushRequest{
			Device:   PushDevice{DeviceID: s.cfg.DeviceID, Name: s.cfg.DeviceName, Platform: s.cfg.Platform},
			Sessions: sessions,
		})
		if err != nil {
			return err
		}
		stats.Batches++
		stats.ChangedOnServer += res.SessionsUpserted
		stats.MessagesUpserted += res.MessagesUpserted
		for _, it := range batch {
			st := pushState{
				GoV:         1,
				QuickSig:    it.quickSig,
				MaxSeq:      it.maxSeq,
				PushedCount: it.pushedCount,
				PushedAt:    nowMS(),
			}
			raw, _ := json.Marshal(st)
			if err := s.src.SetSetting(ctx, goPushStatePrefix+it.id, string(raw)); err != nil {
				return err
			}
		}
		batch = nil
		batchBytes = 0
		return nil
	}

	for _, it := range items {
		if len(batch) > 0 && (len(batch) >= pushBatchSessions || batchBytes+it.estBytes > pushBatchBytes) {
			if err := flush(); err != nil {
				return stats, err
			}
		}
		batch = append(batch, it)
		batchBytes += it.estBytes
	}
	if err := flush(); err != nil {
		return stats, err
	}
	return stats, nil
}

func countBatches(items []preparedSession) int {
	batches := 0
	n := 0
	var bytes int64
	for _, it := range items {
		if n > 0 && (n >= pushBatchSessions || bytes+it.estBytes > pushBatchBytes) {
			batches++
			n = 0
			bytes = 0
		}
		n++
		bytes += it.estBytes
	}
	if n > 0 {
		batches++
	}
	return batches
}

func decideFullSnapshot(state *pushState, hasState bool, continuous bool, collected int) bool {
	if !hasState || state.MaxSeq == 0 || !continuous {
		return true
	}
	if collected < state.PushedCount {
		// 首次从 Node 状态接管时，若只是集合口径差异（如未传图片附件），
		// 保守走增量窗口，避免全量快照的 DELETE 语义删掉云端已有消息。
		if state.Imported {
			return false
		}
		return true
	}
	return false
}

func (s *Service) loadPushState(ctx context.Context, sessionID string) (*pushState, bool, error) {
	if raw, err := s.src.GetSetting(ctx, goPushStatePrefix+sessionID); err != nil {
		return nil, false, err
	} else if strings.TrimSpace(raw) != "" {
		var st pushState
		if json.Unmarshal([]byte(raw), &st) == nil && st.QuickSig != "" {
			return &st, true, nil
		}
	}
	// 首次接管：只读导入旧 Node 游标，用于增量/全量判定，不回写 Node 键。
	if raw, err := s.src.GetSetting(ctx, legacyPushStatePrefix+sessionID); err != nil {
		return nil, false, err
	} else if strings.TrimSpace(raw) != "" {
		var ls legacyPushState
		if json.Unmarshal([]byte(raw), &ls) == nil && ls.QuickSig != "" {
			return &pushState{
				GoV: 1, QuickSig: ls.QuickSig, MaxSeq: ls.MaxSeq,
				PushedCount: ls.PushedCount, Imported: true,
			}, true, nil
		}
	}
	return nil, false, nil
}

// quickSigOf 对齐 Node JSON.stringify([title,cwd,preview,updated_at,message_count,pinned,unread,last_read_seq])。
// 注意：pinned 用库里的整数 0/1（不是布尔）；cwd/updated_at 的 NULL 保留为 null。
func quickSigOf(row SyncSession) string {
	arr := []any{
		row.Title, row.Cwd, row.Preview, row.UpdatedAt, row.MessageCount,
		boolInt(row.Pinned), row.Unread, row.LastReadSeq,
	}
	var buf bytes.Buffer
	enc := json.NewEncoder(&buf)
	enc.SetEscapeHTML(false)
	_ = enc.Encode(arr)
	return strings.TrimRight(buf.String(), "\n")
}

func derefString(p *string) string {
	if p == nil {
		return ""
	}
	return *p
}

// updatedAtForPush 对齐 Number(row.updated_at) || Date.now()。
func updatedAtForPush(p *float64) float64 {
	if p == nil || *p <= 0 {
		return float64(nowMS())
	}
	return *p
}

// prepareMessages 过滤/清洗/脱敏/去重/排序，对齐 collectSyncableMessages。
func prepareMessages(rows []SyncMessage, redactEnabled bool) []PushMessage {
	bySeq := map[int64]PushMessage{}
	order := make([]int64, 0, len(rows))
	for idx, m := range rows {
		if m.Kind == "progress" {
			continue
		}
		if m.Role != "user" && m.Role != "assistant" {
			continue
		}
		meta, hasImages := cleanMetaForSync(m.Meta)
		bodyRaw := m.Body
		if strings.TrimSpace(bodyRaw) == "" && !hasImages {
			continue
		}
		body := bodyRaw
		if redactEnabled {
			body = RedactSecrets(bodyRaw)
		}
		seq := m.Seq
		if seq < 1 {
			seq = int64(idx + 1)
		}
		kind := m.Kind
		if kind == "" {
			kind = "chat"
		}
		msg := PushMessage{
			Seq:        seq,
			Role:       m.Role,
			Kind:       kind,
			Body:       body,
			At:         m.At,
			ExternalID: m.ExternalID,
			Meta:       meta,
		}
		if _, exists := bySeq[seq]; !exists {
			order = append(order, seq)
		}
		bySeq[seq] = msg // 重复 seq 保留最后一条
	}
	seqs := make([]int64, 0, len(bySeq))
	for seq := range bySeq {
		seqs = append(seqs, seq)
	}
	sort.Slice(seqs, func(i, j int) bool { return seqs[i] < seqs[j] })
	out := make([]PushMessage, 0, len(seqs))
	for _, seq := range seqs {
		out = append(out, bySeq[seq])
	}
	return out
}

// cleanMetaForSync 对齐 cleanMetaForSync；返回清洗后的 JSON 与是否保留了图片。
func cleanMetaForSync(raw string) (json.RawMessage, bool) {
	if strings.TrimSpace(raw) == "" {
		return nil, false
	}
	var meta map[string]any
	if err := json.Unmarshal([]byte(raw), &meta); err != nil || meta == nil {
		return nil, false
	}
	out := map[string]any{}
	if v, ok := meta["timeApprox"].(bool); ok {
		out["timeApprox"] = v
	}
	if v, ok := meta["status"].(string); ok && v != "" {
		out["status"] = truncateRunes(v, 30)
	}
	hasImages := false
	if images, ok := meta["images"].([]any); ok && len(images) > 0 {
		kept := make([]map[string]string, 0, len(images))
		for _, item := range images {
			img, ok := item.(map[string]any)
			if !ok {
				continue
			}
			src, _ := img["src"].(string)
			src = strings.TrimSpace(src)
			if !isSafeImageSrc(src) {
				continue
			}
			one := map[string]string{"src": src}
			if name, ok := img["name"].(string); ok && name != "" {
				one["name"] = truncateRunes(name, 160)
			}
			if mime, ok := img["mime"].(string); ok && mime != "" {
				one["mime"] = truncateRunes(mime, 60)
			}
			kept = append(kept, one)
		}
		if len(kept) > 0 {
			out["images"] = kept
			hasImages = true
		}
	}
	if steps, ok := meta["steps"].([]any); ok && len(steps) > 0 {
		out["stepsCount"] = len(steps)
	}
	if len(out) == 0 {
		return nil, false
	}
	b, err := json.Marshal(out)
	if err != nil {
		return nil, false
	}
	return json.RawMessage(b), hasImages
}

func isSafeImageSrc(src string) bool {
	lower := strings.ToLower(src)
	if strings.HasPrefix(lower, "https://") {
		return true
	}
	if len(src) == len("cloud-blob:")+64 && strings.HasPrefix(src, "cloud-blob:") {
		hex := src[len("cloud-blob:"):]
		for _, c := range hex {
			if !((c >= '0' && c <= '9') || (c >= 'a' && c <= 'f')) {
				return false
			}
		}
		return true
	}
	return false
}

// ---------------- pull ----------------

func (s *Service) runPull(ctx context.Context, maxSessions int, fullSync, dryRun bool) (*PullStats, error) {
	stats := &PullStats{DryRun: dryRun}
	cursor := int64(0)
	if !fullSync {
		if raw, err := s.src.GetSetting(ctx, pullCursorKey); err != nil {
			return nil, err
		} else if strings.TrimSpace(raw) != "" {
			var pc pullCursor
			if json.Unmarshal([]byte(raw), &pc) == nil {
				cursor = pc.Since
			}
		}
	}

	orderedChanges := make([]Change, 0)
	fallback := fullSync
	since := cursor
	if !fullSync {
		for round := 0; round < pullRounds; round++ {
			res, err := s.client.PullChanges(ctx, cursor, pullChangesLimit)
			if err != nil {
				return nil, err
			}
			if res.CursorExpired {
				fallback = true
				break
			}
			orderedChanges = append(orderedChanges, res.Changes...)
			cursor = res.NextCursor
			if !res.HasMore {
				break
			}
		}
	}
	stats.ChangesPending = len(orderedChanges)
	stats.FallbackFull = fallback

	if dryRun {
		stats.Cursor = cursor
		return stats, nil
	}

	if fallback {
		if err := s.pullFullFallback(ctx, maxSessions, stats); err != nil {
			return stats, err
		}
	} else {
		// 注意传原始 since（cursor 在多页循环里已推进到末页 nextCursor），
		// 安全游标只能从本次起点开始，按实际处理到的变更逐条推进。
		if err := s.pullChanges(ctx, orderedChanges, since, maxSessions, stats); err != nil {
			return stats, err
		}
	}

	raw, _ := json.Marshal(pullCursor{Since: stats.Cursor, UpdatedAt: nowMS()})
	if err := s.src.SetSetting(ctx, pullCursorKey, string(raw)); err != nil {
		return stats, err
	}
	return stats, nil
}

func (s *Service) pullChanges(ctx context.Context, changes []Change, since int64, maxSessions int, stats *PullStats) error {
	type target struct{ deviceID, originID, key string }
	targets := make([]target, 0)
	seen := map[string]bool{}
	limit := maxSessions * 2
	if limit < 120 {
		limit = 120
	}
	for _, ch := range changes {
		key := ch.DeviceID + "\x00" + ch.OriginID
		if seen[key] {
			continue
		}
		if len(targets) >= limit {
			break
		}
		seen[key] = true
		targets = append(targets, target{ch.DeviceID, ch.OriginID, key})
	}
	processed := map[string]bool{}
	for _, t := range targets {
		ok, err := s.fetchAndStore(ctx, t.deviceID, t.originID)
		if err != nil {
			// 云端会话已被删除（changes 仍残留）时跳过并推进游标，避免永久卡住。
			if isNotFound(err) {
				processed[t.key] = true
				continue
			}
			return err
		}
		if ok {
			stats.PulledSessions++
			processed[t.key] = true
		}
	}
	// 游标只推进到第一个未处理变更之前，保证下一轮继续拉取（对齐 Node）。
	safeCursor := since
	for _, ch := range changes {
		key := ch.DeviceID + "\x00" + ch.OriginID
		if !processed[key] {
			break
		}
		safeCursor = ch.ChangeID
	}
	stats.Cursor = safeCursor
	return nil
}

func (s *Service) pullFullFallback(ctx context.Context, maxSessions int, stats *PullStats) error {
	offset := 0
	lastTotal := int64(1<<63 - 1)
	for stats.PulledSessions < maxSessions {
		res, err := s.client.ListSessions(ctx, "", "all", "", 100, offset)
		if err != nil {
			return err
		}
		batch := res.Sessions
		lastTotal = res.Total
		for _, sess := range batch {
			if stats.PulledSessions >= maxSessions {
				break
			}
			ok, err := s.fetchAndStore(ctx, sess.DeviceID, sess.OriginID)
			if err != nil {
				if isNotFound(err) {
					continue
				}
				return err
			}
			if ok {
				stats.PulledSessions++
			}
		}
		offset += len(batch)
		if len(batch) == 0 || int64(offset) >= lastTotal {
			break
		}
	}
	if int64(offset) >= lastTotal {
		cur := int64(0)
		for round := 0; round < 20; round++ {
			res, err := s.client.PullChanges(ctx, cur, 500)
			if err != nil {
				return err
			}
			cur = res.NextCursor
			if !res.HasMore {
				break
			}
		}
		stats.Cursor = cur
	} else {
		stats.Cursor = 0
	}
	return nil
}

func (s *Service) fetchAndStore(ctx context.Context, deviceID, originID string) (bool, error) {
	fromSeq := int64(0)
	var header *CloudSession
	all := make([]CloudMessage, 0)
	for page := 0; page < messagePages; page++ {
		out, err := s.client.GetMessages(ctx, deviceID, originID, fromSeq, messagePageLimit)
		if err != nil {
			return false, err
		}
		if out.Session == nil {
			return false, nil
		}
		header = out.Session
		all = append(all, out.Messages...)
		gotMax := int64(0)
		for _, m := range out.Messages {
			if m.Seq > gotMax {
				gotMax = m.Seq
			}
		}
		if len(out.Messages) == 0 || gotMax >= out.MaxSeq || len(out.Messages) < messagePageLimit {
			break
		}
		fromSeq = out.Messages[len(out.Messages)-1].Seq + 1
	}
	if header == nil {
		return false, nil
	}
	key, err := s.src.UpsertMirrorSession(ctx, *header)
	if err != nil {
		return false, err
	}
	if err := s.src.UpsertMirrorMessages(ctx, key, all, true); err != nil {
		return false, err
	}
	return true, nil
}

func nowMS() int64 {
	return time.Now().UnixMilli()
}

func isNotFound(err error) bool {
	var ae *APIError
	return errors.As(err, &ae) && ae.Status == http.StatusNotFound
}
