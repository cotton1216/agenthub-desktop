package sessioncollect

import (
	"context"
	"database/sql"
	"encoding/json"
	"fmt"
	"log"
	"os"
	"path/filepath"
	"sort"
	"strings"
	"sync"
	"time"

	"github.com/google/uuid"
)

// Collector 把 Codex rollout 采集进旧版 agenthub.sqlite。
type Collector struct {
	db          *sql.DB
	ownsDB      bool
	opts        Options
	homeDir     string
	codexHome   string
	sessionsDir string
	forkMapFile string
	log         *log.Logger
	now         func() time.Time

	sem chan struct{}

	stateMu    sync.Mutex
	stateCache codexState
	stateAt    time.Time

	targetedMu   sync.Mutex
	lastTargeted map[string]time.Time
}

// NewWithDB 复用 mobilehost.Store 的读写连接（不负责 Close）。
func NewWithDB(db *sql.DB, opts Options) (*Collector, error) {
	if db == nil {
		return nil, fmt.Errorf("sessioncollect: db is nil")
	}
	c := &Collector{db: db, opts: opts, sem: make(chan struct{}, 1), lastTargeted: map[string]time.Time{}}
	c.applyDefaults()
	if _, err := db.Exec(`PRAGMA busy_timeout=8000`); err != nil {
		return nil, err
	}
	if err := c.ensureSchemaIfMissing(); err != nil {
		return nil, err
	}
	return c, nil
}

// ensureSchemaIfMissing 只在全新库（连 mw_agent_session 都没有）时建表；
// 生产库由 Electron/历史版本建好，跳过 DDL 以避免与其它写者争写锁。
func (c *Collector) ensureSchemaIfMissing() error {
	var tableCount int
	err := c.db.QueryRow(`SELECT COUNT(*) FROM sqlite_master WHERE type='table' AND name='mw_agent_session'`).Scan(&tableCount)
	if err != nil {
		return err
	}
	if tableCount > 0 {
		return nil
	}
	return EnsureSchema(c.db)
}

// Open 打开独立的旧版库连接（主要用于离线工具/测试）。
func Open(path string, opts Options) (*Collector, error) {
	db, err := sql.Open("sqlite", path)
	if err != nil {
		return nil, err
	}
	db.SetMaxOpenConns(1)
	if _, err := db.Exec(`PRAGMA journal_mode=WAL`); err != nil {
		_ = db.Close()
		return nil, err
	}
	c, err := NewWithDB(db, opts)
	if err != nil {
		_ = db.Close()
		return nil, err
	}
	c.ownsDB = true
	return c, nil
}

// Close 仅关闭自有的数据库连接。
func (c *Collector) Close() error {
	if c.ownsDB && c.db != nil {
		return c.db.Close()
	}
	return nil
}

func (c *Collector) applyDefaults() {
	c.now = time.Now
	if c.opts.Logger != nil {
		c.log = c.opts.Logger
	} else {
		c.log = log.Default()
	}
	home := c.opts.HomeDir
	if home == "" {
		home = firstEnv("COMPERE_HOME", "AGENTHUB_HOME")
	}
	if home == "" {
		if h, err := os.UserHomeDir(); err == nil {
			home = filepath.Join(h, ".compere")
		}
	}
	c.homeDir = home

	codexHome := c.opts.CodexHome
	if codexHome == "" {
		codexHome = firstEnv("CODEX_HOME")
	}
	if codexHome == "" {
		if h, err := os.UserHomeDir(); err == nil {
			codexHome = filepath.Join(h, ".codex")
		}
	}
	c.codexHome = codexHome

	sessionsDir := c.opts.SessionsDir
	if sessionsDir == "" {
		sessionsDir = firstEnv("COMPERE_CODEX_SESSIONS", "AGENTHUB_CODEX_SESSIONS")
	}
	if sessionsDir == "" {
		sessionsDir = filepath.Join(codexHome, "sessions")
	}
	c.sessionsDir = sessionsDir

	forkMap := c.opts.ForkMapFile
	if forkMap == "" {
		forkMap = firstEnv("COMPERE_CODEX_FORK_MAP_FILE", "AGENTHUB_CODEX_FORK_MAP_FILE")
	}
	if forkMap == "" && home != "" {
		forkMap = filepath.Join(home, "codex-fork-branches.json")
	}
	c.forkMapFile = forkMap
}

// SessionsDir returns the resolved Codex rollout directory (startup log).
func (c *Collector) SessionsDir() string { return c.sessionsDir }

func firstEnv(keys ...string) string {
	for _, k := range keys {
		if v := strings.TrimSpace(os.Getenv(k)); v != "" {
			return v
		}
	}
	return ""
}

func (c *Collector) logf(format string, args ...any) {
	if c.log != nil {
		c.log.Printf("session-collect: "+format, args...)
	}
}

// ---------- 设置 ----------

func (c *Collector) getSetting(key string) string {
	var value string
	err := c.db.QueryRow(`SELECT value FROM mw_setting WHERE key=?`, key).Scan(&value)
	if err != nil {
		return ""
	}
	return value
}

func (c *Collector) setSetting(ctx context.Context, key, value string) error {
	_, err := c.db.ExecContext(ctx,
		`INSERT INTO mw_setting(key,value) VALUES(?,?)
		 ON CONFLICT(key) DO UPDATE SET value=excluded.value`, key, value)
	return err
}

// enabled 同时尊重桌面 Codex 同步开关与手机端总开关，缺省视为开启。
func (c *Collector) enabled() bool {
	if c.getSetting(EnabledKey) == "0" {
		return false
	}
	if c.getSetting(MobileEnabledKey) == "0" {
		return false
	}
	return true
}

func (c *Collector) autoInterval() time.Duration {
	if c.opts.Interval > 0 {
		return c.opts.Interval
	}
	raw := strings.TrimSpace(c.getSetting(IntervalKey))
	if raw == "" {
		return DefaultInterval
	}
	ms, err := parseInt64(raw)
	if err != nil {
		return DefaultInterval
	}
	switch ms {
	case 0:
		return DefaultInterval // 调度循环仍空转，但 tick 会跳过
	case 5000, 15000, 60000, 300000:
		return time.Duration(ms) * time.Millisecond
	default:
		if ms > 0 {
			return time.Duration(ms) * time.Millisecond
		}
		return DefaultInterval
	}
}

func (c *Collector) autoSyncPaused() bool {
	return strings.TrimSpace(c.getSetting(IntervalKey)) == "0"
}

func parseInt64(s string) (int64, error) {
	var n int64
	_, err := fmt.Sscanf(s, "%d", &n)
	return n, err
}

// ---------- 单飞与调度 ----------

func (c *Collector) acquire(ctx context.Context) error {
	select {
	case c.sem <- struct{}{}:
		return nil
	case <-ctx.Done():
		return ctx.Err()
	}
}

func (c *Collector) release() {
	select {
	case <-c.sem:
	default:
	}
}

// Run 启动后台定时采集，直到 ctx 取消。
func (c *Collector) Run(ctx context.Context) {
	select {
	case <-ctx.Done():
		return
	case <-time.After(2 * time.Second):
	}
	for {
		c.tick(ctx)
		interval := c.autoInterval()
		select {
		case <-ctx.Done():
			return
		case <-time.After(interval):
		}
	}
}

func (c *Collector) tick(ctx context.Context) {
	if c.autoSyncPaused() || !c.enabled() {
		return
	}
	select {
	case c.sem <- struct{}{}:
	default:
		return // 上一轮仍在跑
	}
	defer c.release()
	runCtx, cancel := context.WithTimeout(ctx, 5*time.Minute)
	defer cancel()
	if _, err := c.syncAllLocked(runCtx); err != nil {
		c.logf("后台同步失败: %v", err)
	}
}

// SyncAll 执行一次全量增量同步（手机「立即同步」）。
func (c *Collector) SyncAll(ctx context.Context) (map[string]any, error) {
	if err := c.acquire(ctx); err != nil {
		return nil, err
	}
	defer c.release()
	if !c.enabled() {
		return nil, &DisabledError{Reason: "会话同步已关闭，请在桌面端或手机端重新开启"}
	}
	return c.syncAllLocked(ctx)
}

// SyncSession 针对单个会话做定向同步（打开/下拉刷新详情）。force 跳过 3s 防抖。
func (c *Collector) SyncSession(ctx context.Context, sessionID string, force bool) (map[string]any, error) {
	sessionID = strings.TrimSpace(sessionID)
	if sessionID == "" {
		return map[string]any{"synced": false, "reason": "missing_id"}, nil
	}
	ext := sessionID
	if strings.HasPrefix(sessionID, ProviderCodex+":") {
		ext = strings.TrimPrefix(sessionID, ProviderCodex+":")
	}

	c.targetedMu.Lock()
	if !force {
		if last, ok := c.lastTargeted[sessionID]; ok && time.Since(last) < TargetedDebounce {
			c.targetedMu.Unlock()
			return map[string]any{"synced": false, "skipped": true, "reason": "debounced"}, nil
		}
	}
	c.lastTargeted[sessionID] = c.now()
	c.targetedMu.Unlock()

	if err := c.acquire(ctx); err != nil {
		return nil, err
	}
	defer c.release()

	// 会话行可能尚未入库（全新库/只做定向刷新）：此时直接用 id 中的 UUID 发现 rollout。
	var provider, externalID, sourcePath sql.NullString
	err := c.db.QueryRowContext(ctx,
		`SELECT provider,external_id,source_path FROM mw_agent_session WHERE id=?`, sessionID).
		Scan(&provider, &externalID, &sourcePath)
	if err != nil && err != sql.ErrNoRows {
		return nil, err
	}
	if err == nil && provider.String != ProviderCodex {
		return map[string]any{"synced": false, "reason": "unsupported", "provider": provider.String}, nil
	}
	if externalID.Valid && externalID.String != "" {
		ext = externalID.String
	}

	pool, _, _ := ListCodexSessionFiles(c.sessionsDir, MaxCodexPoolFiles)
	targetUUIDs := map[string]bool{strings.ToLower(ext): true}
	listing := make([]FileInfo, 0)
	for _, f := range pool {
		if CodexThreadIDFromPath(f.Path) == strings.ToLower(ext) {
			listing = append(listing, f)
		}
	}
	if len(listing) == 0 && sourcePath.Valid && sourcePath.String != "" {
		listing = ListSpecificCodexFiles(c.sessionsDir, []string{sourcePath.String})
	}
	if len(listing) == 0 {
		return map[string]any{"synced": false, "reason": "no_rollout_file", "externalId": ext}, nil
	}
	groups := c.buildGroups(listing, pool, targetUUIDs, true)
	state := c.loadState()
	forks := loadKnownForkIDs(c.forkMapFile)
	parserStale := c.getSetting(ParserVersionKey) != ParserVersion
	result := newResult()
	result.TotalFiles = len(listing)
	result.HandledFiles = len(listing)
	for _, g := range groups {
		if err := c.syncGroup(ctx, g, state, forks, parserStale, result); err != nil {
			result.Errors = append(result.Errors, err.Error())
		}
	}
	// 定向同步也固化 parser 版本，避免全新库在首次全量同步前每次刷新都重解析。
	if len(result.Errors) == 0 {
		_ = c.setSetting(ctx, ParserVersionKey, ParserVersion)
	}
	result.SyncedAt = c.now().UnixMilli()
	out := result.toMap()
	out["synced"] = result.SyncedCount > 0
	return out, nil
}

// ---------- 全量编排 ----------

func (c *Collector) stateTTL() time.Duration {
	if c.opts.StateTTL > 0 {
		return c.opts.StateTTL
	}
	return StateCacheTTL
}

func (c *Collector) loadState() codexState {
	c.stateMu.Lock()
	defer c.stateMu.Unlock()
	if c.stateCache.pins == nil || time.Since(c.stateAt) > c.stateTTL() {
		c.stateCache = loadCodexState(c.codexHome)
		c.stateAt = c.now()
	}
	return c.stateCache
}

func (c *Collector) buildGroups(listing, pool []FileInfo, targetUUIDs map[string]bool, targeted bool) []fileGroup {
	primary := map[string]bool{}
	listingUUIDs := map[string]bool{}
	for _, f := range listing {
		abs := absPath(f.Path)
		primary[abs] = true
		if u := CodexThreadIDFromPath(abs); u != "" {
			listingUUIDs[u] = true
		}
	}
	selected := map[string]FileInfo{}
	add := func(f FileInfo) {
		abs := absPath(f.Path)
		if _, ok := selected[abs]; !ok {
			f.Path = abs
			selected[abs] = f
		}
	}
	for _, f := range listing {
		add(f)
	}
	for _, f := range pool {
		abs := absPath(f.Path)
		uuid := CodexThreadIDFromPath(abs)
		include := primary[abs] || listingUUIDs[uuid] || (targeted && targetUUIDs[uuid])
		if include {
			add(f)
		}
	}
	byKey := map[string]*fileGroup{}
	for _, f := range selected {
		key := threadGroupKey(f)
		g, ok := byKey[key]
		if !ok {
			g = &fileGroup{key: key}
			byKey[key] = g
		}
		g.files = append(g.files, f)
	}
	groups := make([]fileGroup, 0, len(byKey))
	for _, g := range byKey {
		g.uuid = groupUUID(g.key, g.files)
		groups = append(groups, *g)
	}
	sort.Slice(groups, func(i, j int) bool { return groups[i].key < groups[j].key })
	return groups
}

func (c *Collector) syncAllLocked(ctx context.Context) (map[string]any, error) {
	if info, err := os.Stat(c.sessionsDir); err != nil || !info.IsDir() {
		return nil, fmt.Errorf("未找到 Codex 会话目录：%s", c.sessionsDir)
	}
	listing, total, truncated := ListCodexSessionFiles(c.sessionsDir, MaxCodexFiles)
	pool, _, _ := ListCodexSessionFiles(c.sessionsDir, MaxCodexPoolFiles)
	groups := c.buildGroups(listing, pool, nil, false)

	state := c.loadState()
	forks := loadKnownForkIDs(c.forkMapFile)
	parserStale := c.getSetting(ParserVersionKey) != ParserVersion

	result := newResult()
	result.TotalFiles = total
	result.Truncated = truncated
	result.HandledFiles = len(listing)

	if len(forks) > 0 {
		if n, err := c.purgeForks(ctx, forks); err != nil {
			return nil, err
		} else {
			result.ForkPurged = n
		}
	}

	for _, g := range groups {
		if err := c.syncGroup(ctx, g, state, forks, parserStale, result); err != nil {
			result.Errors = append(result.Errors, g.key+": "+err.Error())
		}
	}

	now := c.now().UnixMilli()
	_ = c.setSetting(ctx, LastSyncKey, fmt.Sprintf("%d", now))
	_ = c.setSetting(ctx, ParserVersionKey, ParserVersion)
	result.SyncedAt = now
	return result.toMap(), nil
}

func (c *Collector) purgeForks(ctx context.Context, forks map[string]bool) (int, error) {
	ids := make([]string, 0, len(forks))
	for id := range forks {
		ids = append(ids, id)
	}
	sort.Strings(ids)
	purged := 0
	for start := 0; start < len(ids); start += 200 {
		end := start + 200
		if end > len(ids) {
			end = len(ids)
		}
		chunk := ids[start:end]
		ph := placeholders(len(chunk))
		args := make([]any, 0, len(chunk))
		for _, id := range chunk {
			args = append(args, id)
		}
		var count int64
		err := c.withTx(ctx, func(tx *sql.Tx) error {
			rows, err := tx.QueryContext(ctx,
				`SELECT id FROM mw_agent_session WHERE provider='codex' AND LOWER(external_id) IN (`+ph+`)`, args...)
			if err != nil {
				return err
			}
			sessionIDs := make([]string, 0)
			for rows.Next() {
				var id string
				if err := rows.Scan(&id); err != nil {
					rows.Close()
					return err
				}
				sessionIDs = append(sessionIDs, id)
			}
			rows.Close()
			if len(sessionIDs) == 0 {
				return nil
			}
			idPh := placeholders(len(sessionIDs))
			idArgs := make([]any, 0, len(sessionIDs))
			for _, id := range sessionIDs {
				idArgs = append(idArgs, id)
			}
			if _, err := tx.ExecContext(ctx, `DELETE FROM mw_agent_message WHERE session IN (`+idPh+`)`, idArgs...); err != nil {
				return err
			}
			if _, err := tx.ExecContext(ctx, `DELETE FROM mw_agent_tool_block WHERE session IN (`+idPh+`)`, idArgs...); err != nil {
				return err
			}
			res, err := tx.ExecContext(ctx, `DELETE FROM mw_agent_session WHERE id IN (`+idPh+`)`, idArgs...)
			if err != nil {
				return err
			}
			n, _ := res.RowsAffected()
			count = n
			return nil
		})
		if err != nil {
			return purged, err
		}
		purged += int(count)
	}
	return purged, nil
}

// ---------- 单分组同步 ----------

type existingSession struct {
	id           string
	externalID   string
	title        string
	titleSource  string
	titleManual  int64
	signature    string
	pinned       int64
	pinManual    int64
	sourcePinned int64
}

func (c *Collector) loadExisting(ctx context.Context, g fileGroup) (*existingSession, error) {
	var row existingSession
	var err error
	if g.uuid != "" {
		err = c.db.QueryRowContext(ctx,
			`SELECT id,external_id,title,COALESCE(title_source,''),title_manual,source_signature,pinned,pin_manual,source_pinned
			 FROM mw_agent_session WHERE provider='codex' AND external_id=?`, g.uuid).Scan(
			&row.id, &row.externalID, &row.title, &row.titleSource, &row.titleManual, &row.signature,
			&row.pinned, &row.pinManual, &row.sourcePinned)
	} else {
		latest := latestFile(g.files)
		err = c.db.QueryRowContext(ctx,
			`SELECT id,external_id,title,COALESCE(title_source,''),title_manual,source_signature,pinned,pin_manual,source_pinned
			 FROM mw_agent_session WHERE provider='codex' AND source_path=?`, latest.Path).Scan(
			&row.id, &row.externalID, &row.title, &row.titleSource, &row.titleManual, &row.signature,
			&row.pinned, &row.pinManual, &row.sourcePinned)
	}
	if err == sql.ErrNoRows {
		return nil, nil
	}
	if err != nil {
		return nil, err
	}
	return &row, nil
}

func latestFile(files []FileInfo) FileInfo {
	best := files[0]
	for _, f := range files[1:] {
		if f.MtimeMS > best.MtimeMS || (f.MtimeMS == best.MtimeMS && f.Path > best.Path) {
			best = f
		}
	}
	return best
}

func (c *Collector) syncGroup(ctx context.Context, g fileGroup, state codexState, forks map[string]bool, parserStale bool, result *Result) error {
	if g.uuid != "" && forks[g.uuid] {
		result.Skipped++
		return nil
	}

	signature := signatureOfFiles(g.files)
	latest := latestFile(g.files)
	latestMtime := latest.MtimeMS
	totalSize := int64(0)
	for _, f := range g.files {
		totalSize += f.Size
	}

	existing, err := c.loadExisting(ctx, g)
	if err != nil {
		return err
	}

	codexTitle := ""
	if g.uuid != "" {
		codexTitle = state.titlesByID[g.uuid]
	}
	if codexTitle == "" {
		for _, f := range g.files {
			if t := state.titlesByPath[absPath(f.Path)]; t != "" {
				codexTitle = t
				break
			}
		}
	}

	now := c.now().UnixMilli()

	// 签名未变：只补标题/置顶，不重解析、不重写消息。
	if existing != nil && !parserStale && existing.signature == signature {
		changed := false
		if codexTitle != "" {
			next := resolveTitleState(codexTitle, existing.title, existing.titleSource, existing.titleManual)
			if next.title != existing.title || next.source != existing.titleSource || next.manual != existing.titleManual {
				if _, err := c.db.ExecContext(ctx,
					`UPDATE mw_agent_session SET title=?,title_source=?,title_manual=?,synced_at=? WHERE id=?`,
					next.title, next.source, next.manual, now, existing.id); err != nil {
					return err
				}
				if next.title != existing.title {
					result.Renamed++
				}
				changed = true
			}
		}
		if g.uuid != "" {
			if sourcePinned, ok := state.pins[g.uuid]; ok {
				sp := int64(0)
				if sourcePinned {
					sp = 1
				}
				nextPinned := sp
				if existing.pinManual == 1 {
					nextPinned = existing.pinned
				}
				if existing.sourcePinned != sp || existing.pinned != nextPinned {
					if _, err := c.db.ExecContext(ctx,
						`UPDATE mw_agent_session SET source_pinned=?,pinned=? WHERE id=?`,
						sp, nextPinned, existing.id); err != nil {
						return err
					}
					result.PinUpdated++
					changed = true
				}
			}
		}
		if !changed {
			result.Skipped++
		}
		return nil
	}

	// 解析所有分段。
	segments := make([]segment, 0, len(g.files))
	for _, f := range g.files {
		var parsed *ParsedSession
		var parseErr error
		if f.Size > MaxCodexFileBytes {
			result.LargeTail++
			parsed, parseErr = ParseCodexSessionTail(f.Path, f, LargeCodexTailBytes)
		} else {
			parsed, parseErr = ParseCodexSessionFile(f.Path, f)
		}
		if parseErr != nil {
			if len(result.Errors) < 5 {
				result.Errors = append(result.Errors, filepath.Base(f.Path)+": "+parseErr.Error())
			}
			return nil // 与 Node 一致：该分组本轮跳过，不影响其它分组
		}
		segments = append(segments, segment{file: f, parsed: parsed})
	}
	parsed := mergeSegmentParses(segments)
	if len(parsed.Messages) == 0 && parsed.ExternalID == "" {
		result.Skipped++
		return nil
	}

	// 注意（与 Node 6be8570/主分支一致的已知边界）：文件名分组按文件名 UUID，而 id 取
	// session_meta.id。Codex 子代理 rollout 可能文件名是子线程 id、session_id 指向父线程，
	// 于是两个分组会写同一 session id，后处理组覆盖前者并导致该对分组每轮重写。
	// 待后续按 session_id/parent_thread_id 合并分组或纳入 fork 黑名单处理。
	id := ProviderCodex + ":" + parsed.ExternalID
	if codexTitle == "" {
		codexTitle = state.titlesByID[parsed.ExternalID]
	}

	// 标题状态机：上游改名覆盖；上游名不变时保留本地手动改名。
	var prevTitle, prevSource sql.NullString
	var prevManual sql.NullInt64
	_ = c.db.QueryRowContext(ctx,
		`SELECT title,COALESCE(title_source,''),title_manual FROM mw_agent_session WHERE id=?`, id).
		Scan(&prevTitle, &prevSource, &prevManual)
	prev := existingSession{title: prevTitle.String, titleSource: prevSource.String, titleManual: prevManual.Int64}
	titleState := resolveTitleState(firstNonEmptyString(codexTitle, parsed.Title), prev.title, prev.titleSource, prev.titleManual)

	sourcePinned := int64(0)
	if state.pins[parsed.ExternalID] {
		sourcePinned = 1
	}

	// 保留 local: 本地行（手机发送/回执/进度卡），按角色+正文去重、按时间归位。
	localRows := c.loadLocalRows(ctx, id)
	keptLocal := localRemainder(localRows, parsed.Messages, now)

	remoteRows := make([]mergedRow, 0, len(parsed.Messages))
	for _, m := range parsed.Messages {
		metaJSON := ""
		if m.Meta != nil {
			if b, err := json.Marshal(m.Meta); err == nil {
				metaJSON = string(b)
			}
		}
		at := m.At
		if at == 0 {
			at = now
		}
		remoteRows = append(remoteRows, mergedRow{
			Role: m.Role, Body: m.Text, At: at,
			ExternalID: m.ExternalID, Kind: "chat", MetaJSON: metaJSON,
		})
	}
	localMerged := make([]mergedRow, 0, len(keptLocal))
	for _, l := range keptLocal {
		at := l.At
		if at == 0 {
			at = now
		}
		ext := l.ExternalID
		if ext == "" {
			ext = LocalPrefix + uuid.NewString()
		}
		localMerged = append(localMerged, mergedRow{
			Role: l.Role, Body: l.Body, At: at,
			ExternalID: ext, Kind: nonEmptyString(l.Kind, "chat"), MetaJSON: l.Meta,
		})
	}
	mergedRows := mergeLocalInTime(remoteRows, localMerged)
	totalSeq := int64(len(mergedRows))

	isNew := true
	var one int
	if err := c.db.QueryRowContext(ctx, `SELECT 1 FROM mw_agent_session WHERE id=?`, id).Scan(&one); err == nil {
		isNew = false
	} else if err != sql.ErrNoRows {
		return err
	}
	recentActive := parsed.UpdatedAt > 0 && now-parsed.UpdatedAt <= RecentActiveMS
	initialReadSeq := int64(0)
	if isNew {
		lastRole := ""
		if len(mergedRows) > 0 {
			lastRole = mergedRows[len(mergedRows)-1].Role
		}
		if recentActive && lastRole == "assistant" {
			initialReadSeq = totalSeq - 1
		} else {
			initialReadSeq = totalSeq
		}
	}

	upsertSQL := `
INSERT INTO mw_agent_session(
  id,agent_type,provider,external_id,title,cwd,model_provider,originator,cli_version,source_path,
  source_mtime,source_size,started_at,updated_at,message_count,synced_at,pinned,pin_manual,source_pinned,
  last_read_seq,source_signature,title_manual,title_source
) VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)
ON CONFLICT(id) DO UPDATE SET
  agent_type=excluded.agent_type,provider=excluded.provider,external_id=excluded.external_id,
  title=excluded.title,cwd=excluded.cwd,title_manual=excluded.title_manual,title_source=excluded.title_source,
  model_provider=excluded.model_provider,originator=excluded.originator,cli_version=excluded.cli_version,
  source_path=excluded.source_path,source_mtime=excluded.source_mtime,source_size=excluded.source_size,
  source_signature=excluded.source_signature,started_at=excluded.started_at,updated_at=excluded.updated_at,
  message_count=excluded.message_count,synced_at=excluded.synced_at,source_pinned=excluded.source_pinned,
  pinned=CASE WHEN mw_agent_session.pin_manual=1 THEN mw_agent_session.pinned ELSE excluded.pinned END`

	err = c.withTx(ctx, func(tx *sql.Tx) error {
		_, err := tx.ExecContext(ctx, upsertSQL,
			id, ProviderCodex, ProviderCodex, parsed.ExternalID, titleState.title, nullString(parsed.Cwd),
			nullString(parsed.ModelProvider), nullString(parsed.Originator), nullString(parsed.CliVersion),
			latest.Path, latestMtime, totalSize, parsed.StartedAt, parsed.UpdatedAt, totalSeq, now,
			sourcePinned, 0, sourcePinned, initialReadSeq, signature, titleState.manual, titleState.source)
		if err != nil {
			return err
		}
		if _, err := tx.ExecContext(ctx, `DELETE FROM mw_agent_message WHERE session=?`, id); err != nil {
			return err
		}
		var seq int64
		for _, m := range mergedRows {
			seq++
			var meta any
			if strings.TrimSpace(m.MetaJSON) != "" {
				meta = m.MetaJSON
			}
			if _, err := tx.ExecContext(ctx,
				`INSERT INTO mw_agent_message(session,seq,role,body,at,external_id,kind,meta) VALUES(?,?,?,?,?,?,?,?)`,
				id, seq, m.Role, m.Body, m.At, nullString(m.ExternalID), m.Kind, meta); err != nil {
				return err
			}
		}
		if err := writeToolBlocks(ctx, tx, id, parsed.ToolEvents); err != nil {
			return err
		}
		updatedAt := parsed.UpdatedAt
		if updatedAt == 0 {
			updatedAt = now
		}
		if _, err := tx.ExecContext(ctx,
			`UPDATE mw_agent_session SET message_count=?, updated_at=MAX(COALESCE(updated_at,0),?) WHERE id=?`,
			seq, updatedAt, id); err != nil {
			return err
		}
		return nil
	})
	if err != nil {
		return err
	}
	result.SyncedCount++
	result.SyncedIDs = append(result.SyncedIDs, id)
	return nil
}

func (c *Collector) loadLocalRows(ctx context.Context, sessionID string) []localRow {
	rows, err := c.db.QueryContext(ctx,
		`SELECT role,body,at,external_id,kind,meta FROM mw_agent_message
		 WHERE session=? AND external_id LIKE 'local:%' ORDER BY seq`, sessionID)
	if err != nil {
		return nil
	}
	defer rows.Close()
	out := make([]localRow, 0)
	for rows.Next() {
		var l localRow
		var at sql.NullInt64
		var ext, kind, meta sql.NullString
		if err := rows.Scan(&l.Role, &l.Body, &at, &ext, &kind, &meta); err != nil {
			continue
		}
		l.At = at.Int64
		l.ExternalID = ext.String
		l.Kind = kind.String
		l.Meta = meta.String
		out = append(out, l)
	}
	return out
}

func writeToolBlocks(ctx context.Context, tx *sql.Tx, sessionID string, events []ToolEvent) error {
	if _, err := tx.ExecContext(ctx, `DELETE FROM mw_agent_tool_block WHERE session=?`, sessionID); err != nil {
		return err
	}
	if len(events) == 0 {
		return nil
	}
	if len(events) > MaxCodexToolBlockWrite {
		events = events[len(events)-MaxCodexToolBlockWrite:]
	}
	var seq int64
	for _, ev := range events {
		if ev.Type != "tool-call" && ev.Type != "tool-result" {
			continue
		}
		seq++
		content := ev.Output
		name := ""
		if ev.Type == "tool-call" {
			content = ev.Input
			name = ev.Name
		}
		content = truncateRunes(content, MaxCodexToolContent, "")
		var callID, nameArg any
		if ev.CallID != "" {
			callID = ev.CallID
		}
		if name != "" {
			nameArg = name
		}
		isErr := 0
		if ev.IsError {
			isErr = 1
		}
		if _, err := tx.ExecContext(ctx,
			`INSERT INTO mw_agent_tool_block(session,seq,block_type,call_id,name,content,is_error,at)
			 VALUES(?,?,?,?,?,?,?,?)`,
			sessionID, seq, ev.Type, callID, nameArg, content, isErr, nullInt64(ev.At)); err != nil {
			return err
		}
	}
	return nil
}

// ---------- 本地行保留与时间归位 ----------

type localRow struct {
	Role       string
	Body       string
	At         int64
	ExternalID string
	Kind       string
	Meta       string
}

type mergedRow struct {
	Role       string
	Body       string
	At         int64
	ExternalID string
	Kind       string
	MetaJSON   string
}

type titleState struct {
	title  string
	source string
	manual int64
}

func resolveTitleState(incoming, current, source string, manual int64) titleState {
	incoming = strings.TrimSpace(incoming)
	current = strings.TrimSpace(current)
	source = strings.TrimSpace(source)
	if incoming == "" {
		return titleState{title: current, source: source, manual: manual}
	}
	if current == "" {
		return titleState{title: incoming, source: incoming, manual: 0}
	}
	if incoming != source {
		return titleState{title: incoming, source: incoming, manual: 0}
	}
	return titleState{title: current, source: source, manual: manual}
}

// localRemainder 对齐 Node localRemainder：多重集去重、turn-live 前缀模糊去重、30 分钟幽灵清理。
func localRemainder(existing []localRow, incoming []ChatMessage, now int64) []localRow {
	counts := map[string]int{}
	for _, m := range incoming {
		key := m.Role + "\x00" + strings.TrimSpace(m.Text)
		counts[key]++
	}
	rest := make([]localRow, 0)
	for _, m := range existing {
		key := m.Role + "\x00" + strings.TrimSpace(m.Body)
		if counts[key] > 0 {
			counts[key]--
			continue
		}
		rest = append(rest, m)
	}

	used := make([]bool, len(incoming))
	next := make([]localRow, 0, len(rest))
	for _, m := range rest {
		isTurnLive := m.Kind == "chat" && strings.HasPrefix(m.ExternalID, LocalPrefix+"turn-live-")
		normLocal := stripWhitespace(m.Body)
		prefix := firstNRunes(normLocal, 24)
		matched := false
		if isTurnLive && runeLen(prefix) >= 8 {
			for j, in := range incoming {
				if used[j] || in.Role != m.Role {
					continue
				}
				nIn := stripWhitespace(in.Text)
				if strings.HasPrefix(nIn, prefix) ||
					(runeLen(nIn) >= 8 && strings.HasPrefix(normLocal, firstNRunes(nIn, 24))) {
					used[j] = true
					matched = true
					break
				}
			}
		}
		if !matched {
			next = append(next, m)
		}
	}

	out := make([]localRow, 0, len(next))
	for _, m := range next {
		isTurnLocal := strings.HasPrefix(m.ExternalID, LocalPrefix+"turn-live-") ||
			strings.HasPrefix(m.ExternalID, LocalPrefix+"turn-user-")
		if m.Kind == "chat" && isTurnLocal && m.At > 0 && now-m.At > LocalTurnGhostMS {
			continue
		}
		out = append(out, m)
	}
	return out
}

func mergeLocalInTime(remote []mergedRow, locals []mergedRow) []mergedRow {
	out := make([]mergedRow, len(remote))
	copy(out, remote)
	sorted := append([]mergedRow(nil), locals...)
	sort.SliceStable(sorted, func(i, j int) bool { return sorted[i].At < sorted[j].At })
	for _, local := range sorted {
		insertAt := len(out)
		for i := len(out) - 1; i >= 0; i-- {
			if out[i].At > local.At {
				insertAt = i
			} else {
				break
			}
		}
		out = append(out, mergedRow{})
		copy(out[insertAt+1:], out[insertAt:])
		out[insertAt] = local
	}
	return out
}

// ---------- 事务与小工具 ----------

func (c *Collector) withTx(ctx context.Context, fn func(tx *sql.Tx) error) error {
	var lastErr error
	backoff := 100 * time.Millisecond
	for attempt := 0; attempt < 6; attempt++ {
		tx, err := c.db.BeginTx(ctx, nil)
		if err != nil {
			lastErr = err
			if !isBusyError(err) {
				return err
			}
			if waitErr := waitBackoff(ctx, backoff); waitErr != nil {
				return waitErr
			}
			backoff *= 2
			continue
		}
		if err := fn(tx); err != nil {
			_ = tx.Rollback()
			lastErr = err
			if !isBusyError(err) {
				return err
			}
			if waitErr := waitBackoff(ctx, backoff); waitErr != nil {
				return waitErr
			}
			backoff *= 2
			continue
		}
		if err := tx.Commit(); err != nil {
			lastErr = err
			if !isBusyError(err) {
				return err
			}
			if waitErr := waitBackoff(ctx, backoff); waitErr != nil {
				return waitErr
			}
			backoff *= 2
			continue
		}
		return nil
	}
	return lastErr
}

func waitBackoff(ctx context.Context, d time.Duration) error {
	t := time.NewTimer(d)
	defer t.Stop()
	select {
	case <-ctx.Done():
		return ctx.Err()
	case <-t.C:
		return nil
	}
}

func isBusyError(err error) bool {
	if err == nil {
		return false
	}
	msg := strings.ToLower(err.Error())
	return strings.Contains(msg, "database is locked") ||
		strings.Contains(msg, "sqlite_busy") ||
		strings.Contains(msg, "sqlite_locked") ||
		strings.Contains(msg, "database table is locked")
}

func placeholders(n int) string {
	parts := make([]string, n)
	for i := range parts {
		parts[i] = "?"
	}
	return strings.Join(parts, ",")
}

func nullString(s string) any {
	if strings.TrimSpace(s) == "" {
		return nil
	}
	return s
}

func nullInt64(v int64) any {
	if v == 0 {
		return nil
	}
	return v
}

func nonEmptyString(s, fallback string) string {
	if strings.TrimSpace(s) != "" {
		return s
	}
	return fallback
}

func firstNRunes(s string, n int) string {
	r := []rune(s)
	if len(r) <= n {
		return s
	}
	return string(r[:n])
}

func runeLen(s string) int { return len([]rune(s)) }
