# Hub 英文命名决定：Compere（2026-12-28）

## 结论

- 产品英文名：**Compere**
- 读音：/ˈkɒmpeə(r)/，重音在首音节；中文音译可用「康培」
- 标语候选：
  - `Compere — cue the next, pass it on.`
  - `Compere: one stage, many voices.`
  - `Compere — call the cue, hand off the act.`
- 旧名 `AgentHub` / `AgentHub Desktop` 在迁移期内保留为兼容名，不立刻全局替换。

## 取名依据

按「**两音节 + 一个具体动作 + 一物两义（指挥 | 传递）**」筛选：

- **报幕（compere）**：一句话开演，全场听号令 —— 对应总调度、assign / approve / rework 拍板；
- **请下一位上场**：报幕员的另一件事是把节目一个个请上台 —— 对应交接（offer / accept / return）与回执。

词源：拉丁 `com-`（一起）+ `pater`（父辈）→ 法语 `compère`（同伴、搭档）→ 英语 `compere`（主持、报幕）。词里自带「共事者」的意思，不只是一个比喻。

## 命名方案

| 用途 | 定名 | 备注 |
|---|---|---|
| GitHub 组织 | `compere`（备选 `compere-hq` / `compere-labs` / `compere-io`） | 个人用户名 `compere` 已被占，需建组织 |
| 主仓库（现 `agenthub-desktop`） | `compere-desktop` | 桌面端 + 本机后台 + 手机 H5 |
| 中继仓库 | `compere-relay` | 现公网中继 |
| npm 主包 | `compere` | 空号，可直接注册 |
| npm 派生包 | `compere-desktop`、`compere-cli`、`compere-relay`、`create-compere`、`@compere/cli`、`@compere/desktop` | 全部空号 |
| 主域名 | `compere.dev` | 空闲；备选/跳转 `compere.so`（也空闲） |
| 线上中继 | `relay.compere.dev` | 例：`wss://relay.compere.dev/ws/host` |
| 本机数据目录 | `~/.compere` | 旧 `~/.agenthub` 保留迁移逻辑 |
| 环境变量前缀 | `COMPERE_*` | 迁移期保留 `AGENTHUB_*` 作为兼容别名 |

## 占用核查（2026-12-28 实测）

- npm：`compere` 未注册（404）；`compere-desktop`、`compere-cli`、`compere-relay`、`create-compere`、`@compere/cli`、`@compere/desktop` 均空号。
- GitHub：用户 `compere` 已被占（200）；组织 `compere`、`compere-hq`、`compere-labs`、`compere-io` 均空缺。
- 域名（RDAP / whois）：`compere.dev`、`compere.so` 未注册；`compere.com` 已注册（registrar：joker.com）、`compere.io`、`compere.app` 已注册。
- 商标库未核查，正式发布前需人工确认。

## 改名落地步骤（未执行）

1. 建 GitHub 组织 `compere`，新建仓库 `compere-desktop` / `compere-relay` 并推送。
2. 注册 npm 包名 `compere`、`compere-desktop`、`compere-cli`、`@compere/cli`。
3. 注册 `compere.dev`（`compere.so` 可一并占位做跳转），把 `relay.compere.dev` 指到公网中继。
4. 代码侧改名（单独开工作树）：应用显示名、仓库与包名、数据目录默认值 `~/.agenthub → ~/.compere`（首启迁移）、环境变量 `AGENTHUB_* → COMPERE_*`（保留旧名兼容）、中继默认地址、bundle/应用 ID、门户文案与图标。
5. 旧名兼容期至少保留一个版本，并在修复记录 / 更新记录中说明迁移方式。

## 已否决候选（备查）

按淘汰顺序记录，避免以后重复讨论：

- 初筛否决：Keel、Quay、Loom、Rudder（首轮同批，语义或识别度不如 Baton）
- 第二轮：Fulcrum、Trellis、Shuttle、Conductor、Muster、Weft、Atrium、Splice、Pivot（「文艺」方向被否）
- 第三轮：Gavel、Coupler、Cue、Signet、Spindle、Pulley、Clarion、Latch
- 第四轮：Cairn、Tandem、Wharf、Tally、Rein、Flint、Meld、Spool
- 第五轮：Marshal、Convoy、Bugle、Relay、Herald、Piston（另 Quarterback 语义最准但三音节）
- 第六轮：Docket、Steward、Dossier、Maestro、Bosun、Capstan（语义可，域名空间也较干净，但被 Fanfare / Compere 压过）
- 第七轮：Fanfare（语义好，但 npm `@fanfare-io/*` 在运营且 `fanfare.io` 为同名公司、`fanfare.com/.dev/.app/.io/.ai` 均已占）
- 第八轮：Emcee、Pylon、Turnstile、Saddle、Tiller、Carrier、Usher（Emcee 与 Compere 同义但 npm/.dev/.io 已占）
- 最终选择 **Compere**：双义完整、两音节，且 npm `.dev/.so` GitHub 组织均干净。