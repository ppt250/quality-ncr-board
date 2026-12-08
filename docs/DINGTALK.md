# 钉钉接入、工作流与部署方案

## 1. 应用定位

“质量不良提报”是企业内部钉钉 H5 微应用，不替换现有 AI 表格申报入口。现有施工表继续作为原始不良主台账，应用补齐角色动作、状态前置校验、审计和待办看板。

### 当前租户注册状态（2026-11-16）

- 组织：示例精密制造有限公司。
- 企业内部应用已创建并读回验证，`unifiedAppId=<YOUR_UNIFIED_APP_ID>`。
- 当前版本状态为 `INIT`，尚未创建版本或正式发布；H5 首页尚未配置。
- `qyapi_base` 已授权；`Contact.User.Read`、`qyapi_get_member` 尚未授权。
- AppSecret 仅保存在被 Git 忽略的本地 `.env.local`，不得进入文档、前端包或聊天记录。

- Base：`your_aitable_base_id`（质量部总表，下挂 11 张数据表）
- **不良单同步源：`TBL_MAIN`（质量不良情况统计，正式表，只读）**
- 施工表 `TBL_LEGACY`（CES质量不良情况统计（施工中））已停止作为同步源
- **检验批同步源（只读）**：`TBL_FIRST` 首检 / `TBL_FINISHED` 成品 / `TBL_BLANK` 毛坯 / `TBL_OUTSOURCED` 外协 / `TBL_SEMI_FINISHED` 半成品

### 2026-11-18 数据源变更（必须知道）

一期在施工表施工，边界是「正式表不改」。但实测发现：施工表 505 条记录的申报日期**全部落在 2026-11-16 一天**，是批量导入的冻结副本，之后不再进新记录；正式表 530 条、日期从 2026-09-12 连续到今天，每天都在增长。

「不改」指的是不写回。**只读同步不违反这条边界**，所以同步源切到正式表：

- 正式表没有「应用同步修改时间」字段，因此不做基于修改时间的增量，同步自动升级为全量（530 条 / 6 页）。`sync` 返回里会带 `upgradedFrom` 如实标注。
- 正式表字段与施工表共用同一套字段 ID（`4AMmmtF` 单据编号、`U3MDZmS` 申报日期、`TKEGO2B` 不良数量等），映射无需改。
- 施工表上原有的「质量部建议变更」工作流不受影响，仍在施工表上跑；应用侧字段监听是独立通道。

### 检验批数据口径

五张检验表字段结构一致：`FLD_INSPECTED_ON` 日期、`FLD_STATUS` 状态、`FLD_SUBMITTED_QTY` 送检数量。**不读「是否合格」公式字段**——公式值可能不随记录返回，而「状态」是检验员直接填的单选，语义更稳。

`状态` 的实测取值不止两种，四类结论必须分开记：

| 源表取值 | 结论 | 说明 |
|---|---|---|
| 合格 | `PASS` | |
| 不合格 | `FAIL` | |
| 退回 | `FAIL` | 毛坯表用「退回」表示拒收 |
| 让步接收 / 让步 / 特采 | `CONCESSION` | 带偏差放行，既不算合格也不算不合格 |
| 空 / 其他 | `UNKNOWN` | 不计入任何比率分母 |

- 不合格率 = 不合格 /（合格 + 不合格）
- 让步率 = 让步 /（合格 + 不合格 + 让步）
- 映射口径已通过全量真实历史数据与服务端状态聚合对账验证一致（具体经营统计数值略）。

## 2. 功能范围与目标用户

| 模块 | 功能 | 目标用户 |
|---|---|---|
| 工作台 | 未关闭、逾期、已关闭、状态与严重度分布 | 质量、技术、部门负责人、管理层 |
| 单据列表 | 按关键字、状态、严重度筛选；按数据范围隔离 | 全部登录用户 |
| 质量判定 | A/B/C 人工分级及事实依据 | 质量工程师 |
| 技术复判 | A/B 级技术意见；保留复判人和时间 | 技术复判人 |
| 责任处置 | 处置方式、说明、证据、根因与对策 | 责任部门负责人 |
| 品管复检 | 复检数量、证据、合格/不合格；不合格退回 | 检验员 |
| 质量关闭 | 关闭、取消、重开；A级/让步需授权证据 | 质量负责人 |
| 通知 | 状态变化后写 outbox，提交成功后异步发送 | 当前责任人、质量人员 |
| 审计 | 操作者、动作、版本、前后状态、时间、payload | 质量负责人、审计员 |

一期不做完整文控、计量、审核、SPC、供应商门户和8D/CAPA/SCAR流程，不承诺电子签或不可变审计。

## 3. 现有工作流与应用触发条件

### 3.1 现有“质量部建议变更”留痕工作流

实测工作流 `G-FLOW-103CB15962A3212C3A44000L`：

1. 触发器：施工表 `TBL_LEGACY` 的 `质量部建议` 字段 `FLD_QUALITY_ADVICE` 被新增或修改。
2. 原动作：把 `rowUpdateTime` 写入 `品质填写时间 Wdq7rxZ`，把 `rowUpdater` 写入 `品质填写人 7UgzNRd`。
3. 旧版流程监听同一字段，写 `质量部建议修改人 9H0WLAa` 和 `质量部建议修改时间 K4OewGr`。
4. 当前目标流程虽为 `RUNNING`，最近5次均因“权益额度不足”进入 `break`，不能作为业务保障。

应用接收该事件时，把首次处置与最后修改分开：

- 首次字段为空才写 `qualityFirstHandlerId/qualityFirstHandledAt`。
- 每次有效事件更新 `qualityLastModifiedBy/qualityLastModifiedAt`。
- `eventId` 优先作为幂等键；没有 eventId 时对记录、时间、操作人和内容做 SHA-256 去重。
- 事件不直接改 NCR 状态，避免旧工作流与应用动作相互覆盖。

### 3.2 应用内主动作（一期主通道，不依赖工作流额度）

| 触发条件 | 动作 | 执行步骤 |
|---|---|---|
| 任意未关闭单 | `assign` | 质量角色确认钉钉userId和实际权限部门 → 留痕；未分配单不得直接处置 |
| 状态=`PENDING_CLASSIFICATION` | `classify` | 验证质量角色和数据范围 → 校验依据 → 保存严重度 → C进待处置，A/B进技术复判 → 写审计与outbox |
| 状态=`PENDING_TECH_REVIEW` | `review` | 验证技术角色 → 保存复判意见 → 转待处置 → 写审计与通知 |
| 状态=`PENDING_DISPOSITION/IN_DISPOSITION` | `dispose` | 验证责任部门权限 → 校验处置说明和证据 → 转待复检 |
| 状态=`PENDING_REINSPECTION` | `reinspect` | 验证检验员权限 → 校验数量与证据 → PASS进待关闭，FAIL退回处置中 |
| 状态=`PENDING_CLOSE` | `close` | 验证质量负责人 → 再查最近复检PASS与证据 → A级/让步查授权证据 → 关闭并保留首次关闭时间 |
| 未关闭单 | `cancel` | 质量负责人填原因 → 已取消；不计入已关闭 |
| 已关闭单 | `reopen` | 质量负责人填原因 → 保留首次关闭和历史证据 → 重新进入处置 |

所有写动作在同一后端事务中执行“读当前版本 → 权限校验 → 状态迁移 → 乐观锁保存 → 审计 → outbox”。通知在事务提交后异步派发，失败不回滚质量动作。普通失败最多自动重试5次；超时等远程结果未知的情况标记 `UNKNOWN`，停止自动重试并先对账，避免重复通知。调度器应保持单实例运行，消息按 at-least-once 风险治理。

### 3.3 可选的 AI 表格回调通道

应用提供 `POST /api/integrations/dingtalk/quality-suggestion`，采用应用自定义 HMAC 签名和5分钟时间窗防重放。

**待租户验证**：AI 表格 `HttpRequest` 是否支持所需自定义认证头和原始请求体。未验证前，这条通道不得列为已上线能力；应用内动作不依赖它。

### 3.4 AI 表格全量与增量同步（已开发并本机实测）

- 原生表单继续使用现有“车间不良反馈表”“检验不良反馈表”；同步专用字段为 `应用同步修改时间 Eet4nbu`。
- `POST /api/jobs/sync-aitable` 由 `CRON_SECRET` 保护，`full` 用于初始化和全量对账，`incremental` 使用修改时间游标。接口只读 AI 表格，绝不回写。
- 来源记录保存在 `source_record`，游标在 `sync_checkpoint`；相同内容 hash 不增加版本或审计。来源更新只合并申报字段，保留应用内分级、处置、复检、关闭和已分配责任信息。
- 历史505条已在本机完成真实初始化；第二次全量为 `0新增 / 0更新 / 505未变化`。486条未分配责任人和505条权限部门待确认均如实保留。
- 实测修改时间筛选是日期级，不是毫秒级；同日可能重复读取，靠 hash 保证幂等。调度应先按小时级并核算 OpenAPI 计量，不能按单页小增量估算。每日执行 `full` 对账，缺失只告警，不自动取消或关闭。
- `GET /api/sync/status` 仅质量负责人/管理员可查。看板可见时每30秒读取 SQLite，不直接触发远端同步。

## 4. 所需钉钉开放能力

| 能力 | 用途 | 一期要求 |
|---|---|---|
| 企业内部 H5 微应用 / 工作台入口 | 从钉钉工作台打开应用首页 | 必需，租户管理员配置 |
| JSAPI 免登 authCode | 获取当前钉钉用户的一次性授权码 | 生产必需 |
| 服务端 access_token 与用户身份接口 | authCode 换用户身份，建立应用会话 | 生产必需；token 仅服务端缓存 |
| 通讯录最小权限 | 获取姓名、userId、部门，用于角色和数据范围 | 必需，按最小scope申请 |
| AI 表格记录读取 | 把原申报记录同步为应用待处理单 | `Notable.Base.Read.All` 已授权，真实读取/筛选/分页已验证；operator unionId 仅服务端保存 |
| AI 表格记录写入 | 回写应用状态、责任人和留痕字段 | 真实回写前必须核实字段写入协议；失败不得假装成功 |
| 工作通知 | 向指定用户发送处置、复检、关闭待办 | 推荐；使用应用身份和outbox |
| 群机器人 | 发送班组/部门摘要或A级风险提醒 | 可选，不替代工作通知 |
| OA 审批 | A级、让步接收、取消等正式审批 | 可选增强；不能把状态字段当审批 |
| 事件回调 | 接收审批结果或钉钉事件 | 可选；验签、解密、去重、快速ACK |
| AI 表格工作流 HttpRequest | 质量建议变化后调用应用 | 可选且受额度约束，不是一期依赖 |

开放接口的正式地址、scope和官方来源在 `docs/OPENAPI-REFERENCES.md` 维护；未核实项必须标未知，不凭经验猜 endpoint。

## 5. 前后端模块与数据存储

### 前端

- 工作台看板、单据列表和筛选。
- NCR 详情、状态时间线、处置/复检/关闭历史。
- 按当前状态显示可用动作；最终权限由后端决定。
- 钉钉容器内申请 authCode；普通浏览器仅允许显式演示模式。
- 演示模式固定展示“未写入钉钉”。

### 后端

- `server/domain/ncr.ts`：纯状态机与关闭前置校验。
- `server/domain/permissions.ts`：角色、动作和 self/department/all 数据范围。
- `server/services/workflow-service.ts`：统一动作编排、事件幂等、审计与outbox。
- `server/repositories/`：演示仓库、SQLite 持久化仓库和用户目录。
- `server/integrations/dingtalk/`：钉钉配置与消息网关；无凭证不假装成功。
- `app/api/`：健康检查、看板、列表、详情、动作、签名回调和派发任务。

### SQLite 逻辑表

| 表 | 用途 |
|---|---|
| `ncr_snapshot` | 当前业务快照、严重度、状态、责任人和乐观锁版本；外部同步键需按实际映射保存 |
| `audit_log` | 每次动作、操作者、前后版本、时间和完整payload |
| `event_inbox` | 钉钉事件幂等、处理状态和原始事件 |
| `notification_outbox` | 待通知、发送回执、重试次数和最后错误 |
| `app_user` | 钉钉userId/unionId到应用角色、部门和数据范围的映射 |
| 同步游标（后续接入） | AI表格增量同步游标和最后对账时间 |

AI 表格保留原始申报与现场照片；SQLite 是应用动作和审计的事实源。外部回写采用“本地事务成功 → outbox同步 → 回读对账”，不宣称跨系统原子事务。

## 6. 权限设计

- 生产用户身份只能来自已验证的钉钉会话；前端传角色、部门或userId不作为授权依据。
- `reporter`：本人数据；`department_owner`：本部门处置；`quality_engineer/technical_reviewer/inspector`：按职责动作；`quality_manager`：关闭/取消/重开；`qms_admin`：管理但不得绕过证据校验。
- 默认拒绝。角色与用户绑定在服务端维护，遵循最小权限和离职回收。
- AppSecret、数据库密码、Webhook/Cron密钥仅存在服务端密钥管理或环境变量，不进入前端包和日志。
- 生产 Cookie 使用 HttpOnly、Secure、SameSite；写操作校验同源/CSRF，并记录安全审计。
- 回调必须验签、检查时间窗、限制body大小、去重；通知与同步采用有界重试，禁止原样盲目重放不确定写入。

## 7. 部署运行

### 7.1 本地演示

```bash
cp .env.example .env.local
npm ci --legacy-peer-deps
npm run dev
```

访问 `http://127.0.0.1:3000`。演示数据重启后重置，不连接真实钉钉。

### 7.2 Docker / 企业服务器

```bash
cp .env.example .env
# 配置 APP_BASE_URL、DINGTALK_*、DINGTALK_WEBHOOK_SECRET、CRON_SECRET；SQLite 使用持久化卷
docker compose up --build -d
```

1. 使用 HTTPS 反向代理暴露 H5 地址；数据库不暴露公网。
2. 应用启动时自动初始化 SQLite；固定 `SQLITE_PATH`，使用持久化卷并纳入备份，按单实例运行。
3. 在钉钉开放平台创建企业内部 H5 微应用，将工作台首页设为该 HTTPS 地址，按平台页面配置回调/可信域名和服务器网络。
4. 开通免登、最小通讯录、工作通知和经确认的 AI 表格权限；密钥写入 `.env` 或密钥管理。
5. 初始化用户角色，先用测试组织和测试记录灰度。
6. 配置受 `CRON_SECRET` 保护的通知/同步调度，监控 outbox 积压、失败和同步对账。

通知派发接口为 `POST /api/jobs/dispatch`，请求头 `Authorization: Bearer ${CRON_SECRET}`，请求体可为 `{"limit":50}`。该接口是服务器到服务器调用，不要求浏览器 Origin；调度器只需单实例运行。

### 7.3 WorkBuddy HTTPS 托管

- 使用 Node.js 22+ 和单实例 SQLite；发布命令先安装依赖并构建，再启动 `npm start`。
- `.env.local`、SQLite 数据文件和构建缓存不得进入发布包。
- 当前发布入口没有服务端密钥配置能力，因此托管预览保持 `APP_MODE=demo`，不提供真实免登或外部写入。
- 真实生产启用前，必须由托管环境提供安全的 `DINGTALK_APP_SECRET`、`SESSION_SECRET`、`CRON_SECRET` 等密钥注入，并完成权限与真机验收。

### 7.4 上线门槛

- `npm test`、`npm run typecheck`、`npm run build` 全通过。
- A/B/C、复检退回、A级/让步授权、取消、重开、越权和并发冲突测试通过。
- 真实钉钉免登、角色数据范围、通知回执、AI表格读写回读分别验收；任何一项未配置不得宣称生产已接入。
- 不修改正式表；不自动关闭历史505条记录；不因旧工作流恢复而重复写首次留痕。

## 8. 钉钉内嵌与机器人通知（2026-11-18 落地）

### 8.1 应用侧配置（已真实完成）

企业内部应用「质量不良提报」`unifiedAppId=<YOUR_UNIFIED_APP_ID>`，在原 H5 微应用基础上做三件事：

| 动作 | 结果 |
| --- | --- |
| 添加「机器人」应用能力 | H5 微应用也能直接加机器人，**不必另建智能体应用**；robotCode = Client ID |
| 配置网页应用首页 | `https://example.app.example.com/?sharecode=<YOUR_SHARECODE>`，移动端与 PC 端同址 |
| 发布版本 1.0.0 | 状态「已上线」，agentId `<YOUR_AGENT_ID>`，`qyapi_robot_sendmsg` 自动开通 |

**首页地址必须带 `sharecode`**：托管网关对不带 sharecode 的请求一律 403（实测 `/` 是 403、`/?sharecode=…` 是 200）。

### 8.2 通知通道

主通道是**机器人单聊**，工作通知只作降级：

```
机器人单聊（oToMessages/batchSend） → 失败 → 工作通知（corpconversation）
```

两类消息体分工：

| 场景 | msgKey | 为什么 |
| --- | --- | --- |
| 单条通知（新不良、告警、流转） | `sampleActionCard` | 只有一个按钮，移动端客户端内、PC 端侧边栏打开 |
| 多条汇总（每日待办） | `sampleMarkdown` | 每项要各自一个深链，actionCard 最多 6 个按钮装不下 |

### 8.3 四条硬约束（都是踩过的坑）

1. **链接必须带 sharecode**，否则点开 403。
2. **链接必须包 `dingtalk://dingtalkclient/page/link?url=<encode>&pc_slide=true`**，markdown 正文里的裸链接在 PC 端会被钉钉当外链交给系统浏览器。
3. **v1.0 accessToken 与 oapi `gettoken` 是两个令牌**，`DingTalkRobotClient` 独立缓存，不与 `DingTalkApiClient` 共用。
4. **AI 表格的 user 字段给的是 unionId，外发要 userId**。`owner_id` 里存的就是 unionId，直接拿去发单聊不会报错，但消息落到空处。所有外发前先过 `getUserIdByUnionId`，解析不出来就跳过并留原因。

### 8.4 四类通知由谁触发

| 类型 | 触发 | 收件人 |
| --- | --- | --- |
| 新不良单 | `POST /api/jobs/sync-aitable` 同步出新增记录后自动推 | 责任人；无责任人推质量负责人去分配 |
| 每日汇总 | `POST /api/jobs/notify {"kind":"digest"}` | 按责任人分组，每人一条自己的待办 |
| 逾期与不合格率告警 | `POST /api/jobs/notify {"kind":"alerts"}` | `alert_user_id`；无异常不发 |
| 状态流转 | outbox + `POST /api/jobs/dispatch` | 当前责任人 |

首次全量导入的记录标 `historical=true`，**不推**——那不是「新出现的不良」。单轮最多推 20 条。

### 8.5 托管环境的配置方式

托管发布没有服务端密钥注入能力，只靠环境变量就只能落 demo。因此用两个被 `.gitignore` 忽略的本地文件：

```json
// runtime.local.json
{ "app_mode": "production", "session_secret": "…", "cron_secret": "…" }

// dingtalk.local.json
{ "corpid": "…", "appkey": "…", "appsecret": "…", "agentid": "…",
  "robot_code": "…", "public_url": "…?sharecode=…",
  "alert_user_id": "…", "operator_union_id": "…" }
```

优先级：环境变量 > 上述文件 > 内置默认。测试用 `QMS_CONFIG_DIR` 指向空目录，避免读到开发者本机的生产配置。

**定时任务鉴权用 `x-cron-secret` 头，不要用 `Authorization`**：托管网关的反向代理会把 Authorization 过滤掉，只留自定义头能过。两个头都支持，但线上只有后者有效。
