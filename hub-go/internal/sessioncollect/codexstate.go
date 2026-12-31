package sessioncollect

import (
	"database/sql"
	"net/url"
	"os"
	"path/filepath"
	"regexp"
	"strings"

	_ "modernc.org/sqlite"
)

var stateFileRe = regexp.MustCompile(`^state(?:_(\d+))?\.sqlite$`)

type codexState struct {
	pins         map[string]bool
	titlesByID   map[string]string
	titlesByPath map[string]string
}

func emptyCodexState() codexState {
	return codexState{
		pins:         map[string]bool{},
		titlesByID:   map[string]string{},
		titlesByPath: map[string]string{},
	}
}

func codexStateFile(codexHome string) string {
	entries, err := os.ReadDir(codexHome)
	if err != nil {
		return ""
	}
	best := ""
	bestVersion := -1
	for _, entry := range entries {
		if !entry.Type().IsRegular() {
			continue
		}
		m := stateFileRe.FindStringSubmatch(entry.Name())
		if m == nil {
			continue
		}
		version := 0
		if m[1] != "" {
			version = int(asInt64(m[1]))
		}
		if version > bestVersion {
			bestVersion = version
			best = filepath.Join(codexHome, entry.Name())
		}
	}
	return best
}

func openReadOnlySQLite(path string) *sql.DB {
	u := &url.URL{
		Scheme:   "file",
		Path:     path,
		RawQuery: "mode=ro&_pragma=busy_timeout(1500)",
	}
	db, err := sql.Open("sqlite", u.String())
	if err != nil {
		return nil
	}
	db.SetMaxOpenConns(1)
	if err := db.Ping(); err != nil {
		_ = db.Close()
		return nil
	}
	return db
}

func tableColumns(db *sql.DB, table string) map[string]bool {
	rows, err := db.Query("PRAGMA table_info(" + table + ")")
	if err != nil {
		return map[string]bool{}
	}
	defer rows.Close()
	cols := map[string]bool{}
	for rows.Next() {
		var cid int
		var name, ctype string
		var notnull, pk int
		var dflt any
		if err := rows.Scan(&cid, &name, &ctype, &notnull, &dflt, &pk); err == nil {
			cols[name] = true
		}
	}
	return cols
}

// loadCodexState 只读 Codex state_N.sqlite 的置顶与标题索引，以及 sqlite/codex.db 目录标题。
// 任何失败都降级为空集合，不影响 rollout 正文采集。
func loadCodexState(codexHome string) codexState {
	state := emptyCodexState()
	if strings.TrimSpace(codexHome) == "" {
		return state
	}
	stateFile := codexStateFile(codexHome)
	if stateFile == "" {
		return state
	}
	db := openReadOnlySQLite(stateFile)
	if db == nil {
		return state
	}
	defer db.Close()

	cols := tableColumns(db, "threads")
	if cols["id"] && cols["is_pinned"] {
		rows, err := db.Query("SELECT id,is_pinned FROM threads")
		if err == nil {
			for rows.Next() {
				var id string
				var pinned int64
				if err := rows.Scan(&id, &pinned); err == nil && id != "" {
					state.pins[id] = pinned != 0
				}
			}
			rows.Close()
		}
	}

	// 标题索引：threads(name/title) + local_thread_catalog(display_title)
	type titleEntry struct {
		id, path, name, rawTitle string
	}
	entries := make([]titleEntry, 0)
	if cols["id"] {
		nameExpr, titleExpr := "'' AS name", "'' AS title"
		if cols["name"] {
			nameExpr = "name"
		}
		if cols["title"] {
			titleExpr = "title"
		}
		rows, err := db.Query("SELECT id,rollout_path," + nameExpr + "," + titleExpr + " FROM threads")
		if err == nil {
			for rows.Next() {
				var id, rolloutPath, name, title sql.NullString
				if err := rows.Scan(&id, &rolloutPath, &name, &title); err == nil {
					resolvedPath := ""
					if rolloutPath.Valid && rolloutPath.String != "" {
						if filepath.IsAbs(rolloutPath.String) {
							resolvedPath = filepath.Clean(rolloutPath.String)
						} else {
							resolvedPath = filepath.Clean(filepath.Join(codexHome, rolloutPath.String))
						}
					}
					entries = append(entries, titleEntry{
						id:       id.String,
						path:     resolvedPath,
						name:     cleanHumanTitle(name.String),
						rawTitle: cleanHumanTitle(title.String),
					})
				}
			}
			rows.Close()
		}
	}

	catalogByID := map[string]string{}
	catalogFile := filepath.Join(codexHome, "sqlite", "codex.db")
	if _, err := os.Stat(catalogFile); err == nil {
		catDB := openReadOnlySQLite(catalogFile)
		if catDB != nil {
			defer catDB.Close()
			catCols := tableColumns(catDB, "local_thread_catalog")
			if catCols["thread_id"] && catCols["display_title"] {
				rows, err := catDB.Query("SELECT thread_id,display_title FROM local_thread_catalog")
				if err == nil {
					for rows.Next() {
						var id, title sql.NullString
						if err := rows.Scan(&id, &title); err == nil && id.String != "" {
							if t := cleanHumanTitle(title.String); t != "" {
								catalogByID[id.String] = t
							}
						}
					}
					rows.Close()
				}
			}
		}
	}

	for _, item := range entries {
		title := item.name
		if title == "" {
			title = item.rawTitle
		}
		if title == "" && item.id != "" {
			title = catalogByID[item.id]
		}
		if title == "" {
			continue
		}
		if item.id != "" {
			state.titlesByID[item.id] = title
		}
		if item.path != "" {
			state.titlesByPath[item.path] = title
		}
	}
	return state
}
