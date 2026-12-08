# 质量不良提报

面向示例精密制造的钉钉 H5 微应用。现有两张 AI 表格表单继续负责不良申报，本应用负责人工分级、技术复判、处置、复检、关闭和管理看板。

> 默认是**显式演示模式**：使用本地演示数据，不写钉钉。生产模式使用单实例 SQLite 持久化，并需要真实钉钉应用、安全的服务端密钥和同步凭证。

## 目标用户

| 用户 | 主要操作 |
|---|---|
| 检验员 / 车间申报人 | 在原钉钉表单申报；在应用查看本人单据和处理进度 |
| 质量工程师 | 查看待判单，确定 A/B/C 等级，填写判定依据并分派处理 |
| 技术复判人 | 对 A 级或技术争议单给出复判结论 |
| 责任部门 / 处理责任人 | 接收待办，填写处置、根因、临时与永久对策 |
| 品管复检人 | 登记复检结果；不合格退回处置 |
| 质量负责人 | 关闭、取消、重开；处理高风险和让步授权 |
| 管理层 | 查看未关闭、逾期、严重度、状态分布和关闭情况 |

## 一期范围

- 看板：总量、未关闭、已关闭、逾期，以及状态/严重度分布。
- 列表：关键字、状态、严重度筛选；移动端与桌面端可用。
- 详情：物料、工单、批次、缺陷、责任人、期限、处置与复检证据摘要。
- 动作：`assign → classify → review → dispose → reinspect → close`；另支持 `cancel/reopen`。历史未分配记录先补责任人与权限部门。
- 权限：服务端按角色和当前状态校验，前端按钮不是权限边界。
- 审计：每次动作记录操作者、前后状态、时间、原因和版本。

一期不重复建设申报表单，不承诺电子签、不可变审计、跨表事务或完整 8D/CAPA/SCAR。A/B/C 数值阈值仍须质量部批准；应用只执行人工判级。

## 状态机

```text
待分级 ──A/B──> 待技术复判 ──> 待处置
   └────C────────────────┘
待处置 ──> 处置中 ──> 待复检 ──合格──> 待关闭 ──> 已关闭
                     └─不合格─> 处置中
任意未关闭单 ──授权取消──> 已取消
已关闭 ──授权重开──> 处置中
```

关闭必须满足：已分级、处置已完成、最近一次复检合格且复检说明齐全、关闭说明齐全。复检不合格不得关闭。

## 技术结构

```text
app/
  page.tsx                 # 看板与单据列表
  ncr/[id]/                # 单据详情和动作入口
  api/health/              # 健康检查
  api/dashboard/           # 看板聚合
  api/ncr/                 # 列表、详情、动作 API
components/                # 前端组件
server/
  domain/ncr.ts            # 状态机、权限和关闭前置条件（纯函数）
  repositories/            # 演示、SQLite、用户目录适配
  services/                # 应用动作编排
  http/                    # 统一响应与错误
db/                        # 数据库结构参考
tests/                     # 领域和 API 测试
 docs/                     # 钉钉接入与部署说明
```

## 本地运行

要求 Node.js 22.12+。

```bash
cp .env.example .env.local
npm ci --legacy-peer-deps
npm test
npm run typecheck
npm run dev
```

打开 `http://127.0.0.1:3000`。`.env.local` 保持 `APP_MODE=demo`，页面会明确显示“演示模式，未写入钉钉”。

生产构建：

```bash
npm run build
npm start
```

## 数据与权限

- **AI 表格**：原始不良申报与现有 45 字段主台账，保留 `Base your_aitable_base_id / Table TBL_LEGACY` 的关联键。
- **SQLite**：应用状态、角色、动作审计、AI 表格来源快照、同步游标和通知回执；生产审计不能只依赖 AI 表格有限记录历史。数据库文件必须持久化并纳入备份。
- **浏览器**：不保存 AppSecret、access_token 或数据库凭证；仅持有 HttpOnly 会话 Cookie。
- **服务端**：从钉钉免登结果建立会话，再查应用角色；生产环境忽略一切客户端自报角色。

## 钉钉部署

完整步骤和开放能力见 [docs/DINGTALK.md](docs/DINGTALK.md)，官方接口依据见 [docs/OPENAPI-REFERENCES.md](docs/OPENAPI-REFERENCES.md)，实测结果与现场验收缺口见 [docs/VALIDATION.md](docs/VALIDATION.md)。真实上线前必须完成：创建企业内部 H5 微应用、配置可信域名和工作台首页、开通免登/通讯录/消息/AI 表格权限、配置 SQLite 持久化目录与服务端密钥、验证回调与通知、小范围灰度。

Docker Compose：

```bash
cp .env.example .env
# 填写 APP_BASE_URL 及真实钉钉配置；SQLite 文件保存在 qms-sqlite 卷
docker compose up --build -d
```

## AI 表格同步

- 现有“车间不良反馈表”和“检验不良反馈表”继续负责录入，施工表新增 `应用同步修改时间 Eet4nbu`。
- `POST /api/jobs/sync-aitable` 使用 Cron 密钥（`x-cron-secret`，托管网关会剥掉 `Authorization`），只读 AI 表格，不回写。
- 请求体：`mode` = `full` / `incremental`；`scope` = `ncr`(不良单) / `inspection`(5 张检验表) / `tables`(11 张表镜像) / `all`；`tables` 还支持 `tableIds`、`timeBudgetMs`（默认 30 秒）、`concurrency`（默认 1）。
- `GET /api/sync/status` 向质量负责人/管理员返回来源数、历史待核、缺失、数据问题和游标。
- 看板可见时每30秒读取 SQLite；远端同步频率由服务器调度器控制。修改时间字段实测为日期级筛选，同日记录依靠内容 hash 幂等，不能按秒级小增量估算调用量。
- 真实验收已完成505条历史初始化，第二次全量为 `inserted=0 / updated=0 / unchanged=505`。

### 谁在按点调用同步（2026-11-26 补）

托管平台有 cron，内网本机没有。**迁到内网后必须由服务自己调度**，否则同步会静默停摆——11-18 到 11-26 就停过 8 天，补回 96 条不良单 / 906 条检验记录 / 1001 行表镜像。

调度器是 `scripts/sync-scheduler.mjs`，由 `scripts/start.mjs` 在 `APP_MODE=production` 时启动：

| scope | 频率 | 单轮耗时 | 备注 |
|---|---|---|---|
| `ncr` | 10 分钟 | 8~10 秒 | 不良单，最关键 |
| `inspection` | 30 分钟 | ~29 秒 | 5 张检验表 |
| `tables` | 30 分钟 | 45 秒预算 | 11 张表轮转，跑不完进 `remaining` |

- 失败后 60 秒自动重试一次（钉钉接口偶发 `DINGTALK_NETWORK_ERROR`）。
- 日志在 `data/sync-cron.log`，每次一行，含读取/新增/更新/未变条数。
- **只有 `node scripts/start.mjs` 启动才有调度器**；直接用 `next start` 起服务不会同步。总启动器和守护都走前者。
- 判断同步是否还活着，别看 `last_error`（可能是旧文案），**看 `sync_checkpoint.updated_at` 是不是今天的**。
- 完整事故记录见 `docs/CHANGE-2026-11-26.md`。

### 表镜像为什么要分批

钉钉记录列表接口的 `maxResults` 上限是 100（传 500 直接 400），11 张表共约 5.2 千行 ≈ 53 次分页请求；托管沙箱到钉钉的出口一次分页要 2~3 秒，整轮全量根本塞不进一个请求（实测整轮 80 秒以上，网关会先 504）。

因此 `scope=tables` 按时间预算切分：跑满预算就不开新表，把没跑的表放进 `tables.remaining`。排期顺序是「最久没同步的表优先」，所以同一条命令连续调 4 次就能轮完 11 张表（实测 4 次覆盖全部，单次 36~55 秒）。定时任务的写法见下。

## 表格式视图（多维表格式）

- `GET /api/tables` 列出 base 下全部表；`GET /api/tables/{tableId}?limit=` 取字段定义 + 记录（默认 2000 行、上限 5000）。
- 单元格只允许改「单选」和「人员」两类字段（覆盖状态与责任人）：`PATCH /api/tables/{tableId}/records/{recordId}`，落库到 `record_override`，**不写回钉钉**；清空即恢复源表值。
- 镜像数据放 `mirror_record`，**不共用** `source_record`：后者是不良单同步的台账（content_hash 相同即「已导入」），两个写入方共用会互相改 hash，导致不良单同步天天重算。

## 存储自检与恢复

- 默认日志模式是 `DELETE`（`QMS_SQLITE_JOURNAL=wal` 可切回 WAL）：托管卷上 WAL 的 `-shm` 三件套一旦对不上，整库报 `database disk image is malformed`，所有读库接口一起 500。
- `/api/health` 的 `storage` 段会真开一次库，报出实际路径、`quick_check` 结论、表数、文件大小与降级原因；接口报 `STORAGE_UNAVAILABLE` 时这里能看到根因。
- 目录不可写时自动退到临时目录（`QMS_FALLBACK_DIR`，默认系统临时目录），并尽量把已有库文件复制过去，避免整站不可用。
- 库文件确已损坏：`POST /api/jobs/storage-recover`（Cron 密钥）。坏文件改名另存为 `*.corrupt-<时间戳>`（不删除，留证），建空库，随后需重跑同步补数据。


公网部署由 HTTPS 反向代理暴露应用，SQLite 数据卷不暴露公网。WorkBuddy 托管预览不携带本地密钥，真实免登须等托管环境支持服务端密钥注入后再启用。
