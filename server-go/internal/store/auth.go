package store

import (
	"strings"
)

// Auth 是一次 Bearer 令牌鉴权后的身份上下文。
type Auth struct {
	AccountID   string `json:"accountId"`
	Label       string `json:"label,omitempty"`
	Role        string `json:"role"`
	Username    string `json:"username"`
	DisplayName string `json:"displayName"`
}

// PublicAccount 是对外返回的账号视图（不含密码哈希）。
type PublicAccount struct {
	AccountID   string `json:"accountId"`
	Username    string `json:"username"`
	DisplayName string `json:"displayName"`
	Role        string `json:"role"`
	Status      string `json:"status"`
	CreatedAt   int64  `json:"createdAt"`
	UpdatedAt   int64  `json:"updatedAt"`
	LastLoginAt int64  `json:"lastLoginAt"`
}

// TokenInfo 是令牌列表项（只回显前缀，绝不返回明文/完整哈希）。
type TokenInfo struct {
	TokenPrefix string `json:"tokenPrefix"`
	AccountID   string `json:"accountId"`
	Label       string `json:"label"`
	CreatedAt   int64  `json:"createdAt"`
	Revoked     bool   `json:"revoked"`
}

// CreateAccountInput 创建账号入参。
type CreateAccountInput struct {
	Username    string
	Password    string
	AccountID   string
	DisplayName string
	Role        string
}

// ---- 令牌 ----

// IssueToken 签发（或按 override 复用）一个令牌并落库；返回明文令牌（仅本次可见）。
func (s *Store) IssueToken(accountID, label, tokenOverride string) (string, error) {
	accountID = strings.TrimSpace(accountID)
	if !reAccountID.MatchString(accountID) {
		return "", fail(400, "accountId 只能包含字母数字 _ . @ -")
	}
	plain := tokenOverride
	if plain == "" {
		plain = newToken()
	}
	if len(plain) < 32 || len(plain) > 200 {
		return "", fail(400, "令牌长度不合法")
	}
	tokenHash := sha256HexString(plain)
	ts := s.nowMs()
	_, err := s.exec(s.db,
		`INSERT INTO cloud_tokens(token_hash,account_id,label,created_at,revoked)
		 VALUES(?,?,?,?,0)
		 ON CONFLICT(token_hash) DO UPDATE SET account_id=excluded.account_id,label=excluded.label,revoked=0`,
		tokenHash, accountID, clip(label, 120), ts)
	if err != nil {
		return "", err
	}
	return plain, nil
}

// Authenticate 校验 Bearer 令牌；无效/吊销/账号停用均返回 (nil,nil)。
func (s *Store) Authenticate(plain string) (*Auth, error) {
	plain = strings.TrimSpace(plain)
	if len(plain) < 32 || len(plain) > 200 {
		return nil, nil
	}
	tokenHash := sha256HexString(plain)
	row, err := s.queryMap(s.db,
		"SELECT token_hash,account_id,label FROM cloud_tokens WHERE token_hash=? AND revoked=0", tokenHash)
	if err != nil {
		return nil, err
	}
	if row == nil {
		return nil, nil
	}
	// 常数时间比对哈希，避免令牌哈希比较的计时差异。
	if !safeEqual(asString(row["token_hash"]), tokenHash) {
		return nil, nil
	}
	accountID := asString(row["account_id"])
	label := asString(row["label"])
	acc, err := s.getAccountByID(accountID)
	if err != nil {
		return nil, err
	}
	if acc == nil {
		return &Auth{AccountID: accountID, Label: label, Role: "user", Username: "", DisplayName: ""}, nil
	}
	if acc.Status != "active" {
		return nil, nil
	}
	return &Auth{
		AccountID:   acc.AccountID,
		Label:       label,
		Role:        acc.Role,
		Username:    acc.Username,
		DisplayName: acc.DisplayName,
	}, nil
}

// RevokeToken 按明文令牌吊销。
func (s *Store) RevokeToken(plain string) (bool, error) {
	plain = strings.TrimSpace(plain)
	if plain == "" {
		return false, nil
	}
	res, err := s.exec(s.db, "UPDATE cloud_tokens SET revoked=1 WHERE token_hash=? AND revoked=0", sha256HexString(plain))
	if err != nil {
		return false, err
	}
	n, _ := res.RowsAffected()
	return n > 0, nil
}

// ListTokens 列出某账号的令牌（仅前缀）。
func (s *Store) ListTokens(accountID string) ([]TokenInfo, error) {
	rows, err := s.queryMaps(s.db,
		"SELECT token_hash,account_id,label,created_at,revoked FROM cloud_tokens WHERE account_id=? ORDER BY created_at DESC", accountID)
	if err != nil {
		return nil, err
	}
	out := make([]TokenInfo, 0, len(rows))
	for _, r := range rows {
		h := asString(r["token_hash"])
		prefix := h
		if len(prefix) > 10 {
			prefix = prefix[:10]
		}
		out = append(out, TokenInfo{
			TokenPrefix: prefix,
			AccountID:   asString(r["account_id"]),
			Label:       asString(r["label"]),
			CreatedAt:   asInt64(r["created_at"]),
			Revoked:     asInt64(r["revoked"]) != 0,
		})
	}
	return out, nil
}

// ---- 账号 ----

func mapAccountPublic(r map[string]any) *PublicAccount {
	if r == nil {
		return nil
	}
	return &PublicAccount{
		AccountID:   asString(r["account_id"]),
		Username:    asString(r["username"]),
		DisplayName: asString(r["display_name"]),
		Role:        asString(r["role"]),
		Status:      asString(r["status"]),
		CreatedAt:   asInt64(r["created_at"]),
		UpdatedAt:   asInt64(r["updated_at"]),
		LastLoginAt: asInt64(r["last_login_at"]),
	}
}

func (s *Store) getAccountByID(accountID string) (*PublicAccount, error) {
	r, err := s.queryMap(s.db, "SELECT * FROM cloud_accounts WHERE account_id=?", accountID)
	if err != nil {
		return nil, err
	}
	return mapAccountPublic(r), nil
}

func (s *Store) getAccountByUsername(username string) (map[string]any, error) {
	return s.queryMap(s.db, "SELECT * FROM cloud_accounts WHERE username=?", username)
}

func (s *Store) countAdmins() (int64, error) {
	r, err := s.queryMap(s.db, "SELECT COUNT(*) AS c FROM cloud_accounts WHERE role='admin' AND status='active'")
	if err != nil {
		return 0, err
	}
	return asInt64(r["c"]), nil
}

// normUsername 规范化并校验用户名（小写 trim）。
func normUsername(raw string) (string, error) {
	u := strings.ToLower(strings.TrimSpace(raw))
	if !reUsername.MatchString(u) {
		return "", fail(400, "用户名需为 2~64 位小写字母、数字或 _ . @ -")
	}
	return u, nil
}

// CreateAccount 创建账号（管理员调用）。
func (s *Store) CreateAccount(in CreateAccountInput) (*PublicAccount, error) {
	u, err := normUsername(in.Username)
	if err != nil {
		return nil, err
	}
	accID := strings.TrimSpace(in.AccountID)
	if accID == "" {
		accID = u
	}
	if !reAccountID.MatchString(accID) {
		return nil, fail(400, "accountId 只能包含字母数字 _ . @ -")
	}
	role := "user"
	switch in.Role {
	case "", "user":
		role = "user"
	case "admin":
		role = "admin"
	default:
		return nil, fail(400, "角色只能是 admin 或 user")
	}
	ph, err := hashPassword(in.Password)
	if err != nil {
		return nil, err
	}
	if exists, _ := s.getAccountByUsername(u); exists != nil {
		return nil, fail(409, "该用户名已存在")
	}
	if exists, _ := s.getAccountByID(accID); exists != nil {
		return nil, fail(409, "该数据账号已绑定其它登录名")
	}
	ts := s.nowMs()
	_, err = s.exec(s.db,
		`INSERT INTO cloud_accounts(account_id,username,password_hash,display_name,role,status,created_at,updated_at,last_login_at)
		 VALUES(?,?,?,?,?,?,?,?,0)`,
		accID, u, ph, clip(strings.TrimSpace(in.DisplayName), 80), role, "active", ts, ts)
	if err != nil {
		return nil, err
	}
	return s.getAccountByID(accID)
}

// LoginWithPassword 用户名密码登录；失败或停用返回 (nil,nil)。
func (s *Store) LoginWithPassword(username, password string) (*PublicAccount, error) {
	u := strings.ToLower(strings.TrimSpace(username))
	var row map[string]any
	if reUsername.MatchString(u) {
		r, err := s.getAccountByUsername(u)
		if err != nil {
			return nil, err
		}
		row = r
	}
	stored := ""
	if row != nil {
		stored = asString(row["password_hash"])
	}
	ok := verifyPassword(password, stored)
	if row == nil || !ok || asString(row["status"]) != "active" {
		return nil, nil
	}
	_, _ = s.exec(s.db, "UPDATE cloud_accounts SET last_login_at=? WHERE account_id=?", s.nowMs(), asString(row["account_id"]))
	return mapAccountPublic(row), nil
}

// BootstrapAdmin 首次初始化管理员；已有管理员时拒绝（409）。
func (s *Store) BootstrapAdmin(accountID, username, password, displayName string) (*PublicAccount, error) {
	var result *PublicAccount
	err := s.withTx(func(q queryer) error {
		admins, err := s.countAdminsTx(q)
		if err != nil {
			return err
		}
		if admins > 0 {
			return fail(409, "管理员已初始化，请由现有管理员创建账号")
		}
		u, err := normUsername(username)
		if err != nil {
			return err
		}
		accID := strings.TrimSpace(accountID)
		if !reAccountID.MatchString(accID) {
			return fail(400, "无效的目标账号")
		}
		ph, err := hashPassword(password)
		if err != nil {
			return err
		}
		ts := s.nowMs()
		byUser, _ := s.queryMap(q, "SELECT * FROM cloud_accounts WHERE username=?", u)
		byAcc, _ := s.queryMap(q, "SELECT * FROM cloud_accounts WHERE account_id=?", accID)
		if byUser != nil && asString(byUser["account_id"]) != accID {
			return fail(409, "该用户名已被其它数据账号占用")
		}
		target := byAcc
		if target == nil {
			target = byUser
		}
		if target != nil {
			_, err = s.exec(q,
				`UPDATE cloud_accounts SET username=?,password_hash=?,display_name=COALESCE(NULLIF(?,''),display_name),
				 role='admin',status='active',updated_at=? WHERE account_id=?`,
				u, ph, clip(strings.TrimSpace(displayName), 80), ts, asString(target["account_id"]))
			if err != nil {
				return err
			}
		} else {
			_, err = s.exec(q,
				`INSERT INTO cloud_accounts(account_id,username,password_hash,display_name,role,status,created_at,updated_at,last_login_at)
				 VALUES(?,?,?,?,?,?,?,?,0)`,
				accID, u, ph, clip(strings.TrimSpace(displayName), 80), "admin", "active", ts, ts)
			if err != nil {
				return err
			}
		}
		r, err := s.queryMap(q, "SELECT * FROM cloud_accounts WHERE account_id=?", accID)
		if err != nil {
			return err
		}
		result = mapAccountPublic(r)
		return nil
	})
	if err != nil {
		return nil, err
	}
	return result, nil
}

func (s *Store) countAdminsTx(q queryer) (int64, error) {
	r, err := s.queryMap(q, "SELECT COUNT(*) AS c FROM cloud_accounts WHERE role='admin' AND status='active'")
	if err != nil {
		return 0, err
	}
	return asInt64(r["c"]), nil
}

// EnsureAdminAccount 环境变量预置管理员（幂等）：不存在则创建，存在则确保 admin/active 并重置密码。
func (s *Store) EnsureAdminAccount(accountID, username, password, displayName string) (*PublicAccount, error) {
	u, err := normUsername(username)
	if err != nil {
		return nil, err
	}
	accID := strings.TrimSpace(accountID)
	if accID == "" {
		accID = u
	}
	if !reAccountID.MatchString(accID) {
		return nil, fail(400, "无效的预置账号 ID")
	}
	ph, err := hashPassword(password)
	if err != nil {
		return nil, err
	}
	ts := s.nowMs()
	existing, _ := s.getAccountByUsername(u)
	if existing == nil {
		existing, _ = s.GetAccountRow(accID)
	}
	if existing != nil {
		_, err = s.exec(s.db,
			"UPDATE cloud_accounts SET password_hash=?,role='admin',status='active',updated_at=? WHERE account_id=?",
			ph, ts, asString(existing["account_id"]))
		if err != nil {
			return nil, err
		}
		return s.getAccountByID(asString(existing["account_id"]))
	}
	_, err = s.exec(s.db,
		`INSERT INTO cloud_accounts(account_id,username,password_hash,display_name,role,status,created_at,updated_at,last_login_at)
		 VALUES(?,?,?,?,?,?,?,?,0)`,
		accID, u, ph, clip(strings.TrimSpace(displayName), 80), "admin", "active", ts, ts)
	if err != nil {
		return nil, err
	}
	return s.getAccountByID(accID)
}

// GetAccountRow 返回账号原始行（含 password_hash），供鉴权/改密内部使用。
func (s *Store) GetAccountRow(accountID string) (map[string]any, error) {
	return s.queryMap(s.db, "SELECT * FROM cloud_accounts WHERE account_id=?", strings.TrimSpace(accountID))
}

// CountAdmins 返回活跃管理员数量。
func (s *Store) CountAdmins() (int64, error) {
	return s.countAdminsTx(s.db)
}

// ListAccountsScoped 对齐 listAccounts：管理员看全部（created_at ASC, 500），普通账号只看自己。
func (s *Store) ListAccountsScoped(accountID string, isAdmin bool) ([]PublicAccount, bool, error) {
	var rows []map[string]any
	var err error
	if isAdmin {
		rows, err = s.queryMaps(s.db, "SELECT * FROM cloud_accounts ORDER BY created_at ASC LIMIT 500")
	} else {
		own, e := s.GetAccountRow(accountID)
		if e != nil {
			return nil, false, e
		}
		if own != nil {
			rows = []map[string]any{own}
		} else {
			rows = []map[string]any{}
		}
	}
	if err != nil {
		return nil, false, err
	}
	out := make([]PublicAccount, 0, len(rows))
	for _, r := range rows {
		if a := mapAccountPublic(r); a != nil {
			out = append(out, *a)
		}
	}
	adminCount, err := s.CountAdmins()
	if err != nil {
		return nil, false, err
	}
	return out, adminCount > 0, nil
}

// AdminUpdateAccountInput 管理员更新账号入参（指针字段表示未提供）。
type AdminUpdateAccountInput struct {
	ActorAccountID  string
	TargetAccountID string
	Password        string
	Role            *string
	Status          *string
	DisplayName     *string
	RevokeTokens    bool
}

// AdminUpdateAccount 管理员更新账号；禁止降级/停用自己的管理员账号。
func (s *Store) AdminUpdateAccount(in AdminUpdateAccountInput) (*PublicAccount, error) {
	acc := strings.TrimSpace(in.TargetAccountID)
	row, err := s.GetAccountRow(acc)
	if err != nil {
		return nil, err
	}
	if row == nil {
		return nil, fail(404, "账号不存在")
	}
	nextRole := asString(row["role"])
	if in.Role != nil {
		switch *in.Role {
		case "admin", "user":
			nextRole = *in.Role
		default:
			return nil, fail(400, "角色只能是 admin 或 user")
		}
	}
	nextStatus := asString(row["status"])
	if in.Status != nil {
		switch *in.Status {
		case "active", "disabled":
			nextStatus = *in.Status
		default:
			return nil, fail(400, "状态只能是 active 或 disabled")
		}
	}
	if acc == strings.TrimSpace(in.ActorAccountID) && (nextRole != "admin" || nextStatus != "active") {
		return nil, fail(400, "不能降级或停用自己的管理员账号")
	}
	ph := asString(row["password_hash"])
	if in.Password != "" {
		h, err := hashPassword(in.Password)
		if err != nil {
			return nil, err
		}
		ph = h
	}
	displayName := asString(row["display_name"])
	if in.DisplayName != nil {
		displayName = clip(strings.TrimSpace(*in.DisplayName), 80)
	}
	ts := s.nowMs()
	if _, err := s.exec(s.db,
		"UPDATE cloud_accounts SET password_hash=?,role=?,status=?,display_name=?,updated_at=? WHERE account_id=?",
		ph, nextRole, nextStatus, displayName, ts, acc); err != nil {
		return nil, err
	}
	if in.RevokeTokens {
		if _, err := s.exec(s.db, "UPDATE cloud_tokens SET revoked=1 WHERE account_id=?", acc); err != nil {
			return nil, err
		}
	}
	return s.getAccountByID(acc)
}

// AdminResetPasswordInput 管理员重置密码入参；RevokeTokens 为 nil 时默认 true。
type AdminResetPasswordInput struct {
	TargetAccountID string
	NewPassword     string
	RevokeTokens    *bool
}

// AdminResetAccountPassword 管理员重置某账号密码，默认吊销其全部令牌。
func (s *Store) AdminResetAccountPassword(in AdminResetPasswordInput) (*PublicAccount, error) {
	acc := strings.TrimSpace(in.TargetAccountID)
	row, err := s.GetAccountRow(acc)
	if err != nil {
		return nil, err
	}
	if row == nil {
		return nil, fail(404, "账号不存在")
	}
	ph, err := hashPassword(in.NewPassword)
	if err != nil {
		return nil, err
	}
	if _, err := s.exec(s.db, "UPDATE cloud_accounts SET password_hash=?,updated_at=? WHERE account_id=?", ph, s.nowMs(), acc); err != nil {
		return nil, err
	}
	revoke := true
	if in.RevokeTokens != nil {
		revoke = *in.RevokeTokens
	}
	if revoke {
		if _, err := s.exec(s.db, "UPDATE cloud_tokens SET revoked=1 WHERE account_id=?", acc); err != nil {
			return nil, err
		}
	}
	return s.getAccountByID(acc)
}

// ChangePassword 账号自助改密；无密码行（仅令牌/管理员初始化）返回 400。
func (s *Store) ChangePassword(accountID, oldPassword, newPassword string) error {
	row, err := s.GetAccountRow(accountID)
	if err != nil {
		return err
	}
	if row == nil {
		return fail(400, "当前账号尚未设置登录密码（可通过管理员初始化或令牌继续使用）")
	}
	if !verifyPassword(oldPassword, asString(row["password_hash"])) {
		return fail(400, "原密码不正确")
	}
	ph, err := hashPassword(newPassword)
	if err != nil {
		return err
	}
	_, err = s.exec(s.db, "UPDATE cloud_accounts SET password_hash=?,updated_at=? WHERE account_id=?", ph, s.nowMs(), accountID)
	return err
}
