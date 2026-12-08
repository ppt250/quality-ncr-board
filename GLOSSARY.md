# 领域术语表

本文件是领域名词的**唯一解释源**。代码、文档、工单里的用法必须与这里一致；发现同义词分裂，改这里，不改别处。

## 核心对象

| 术语 | 代码标识 | 含义 |
|---|---|---|
| 不良单 / NCR | `NcrRecord` | 一条不合格品处置单。**申报事实来自钉钉 AI 表格，流程状态来自本应用** |
| 申报人 | `reporterId` | 在钉钉表单提交不良记录的人；不是本应用的操作者 |
| 责任人 | `ownerId` | 被分派做处置的人；分配前为空 |
| 权限部门 | `ownerDepartment` | 决定谁能看到这张单的部门口径；用于 `department` 数据范围 |
| 工单号 | `batchNo` | 生产工单编号，来自 AI 表格 `workOrder` 字段（字段 id `Rc5ifMZ`）。**现状：它与批号共用 `batchNo` 一个字段**，`NcrRecord` 没有独立的工单号属性——这是已知缺陷，改动前先看 ADR 待补清单 |
| 版本 | `version` | 乐观锁计数。每次动作 +1；提交时带 `expectedVersion`，不一致返回 `CONCURRENCY_CONFLICT` |

## 状态机

代码：`NCR_STATUSES`（`server/domain/ncr.ts`）

| 状态 | 中文 | 进入方式 |
|---|---|---|
| `PENDING_CLASSIFICATION` | 待分级 | 新建、申报同步进来 |
| `PENDING_TECH_REVIEW` | 待技术复判 | 分级为 A 或 B |
| `PENDING_DISPOSITION` | 待处置 | 技术复判完成，或分级为 C；**重开也回到这里** |
| `IN_DISPOSITION` | 处置中 | 仅一种进入方式：复检 `FAIL` 退回。**`assign` 不改变状态** |
| `PENDING_REINSPECTION` | 待复检 | 处置已提交，等待品管复检 |
| `PENDING_CLOSE` | 待关闭 | 最近一次复检 `PASS` |
| `CLOSED` | 已关闭 | 质量负责人关闭 |
| `CANCELLED` | 已取消 | 授权取消。**真终态：`reopen` 只接受 `CLOSED`，取消后无法重开**（要恢复只能重新申报） |

**复检 `FAIL` 回到 `IN_DISPOSITION`，不是回到待复检。**

## 动作

代码：`NCR_ACTION_TYPES`

| 动作 | 中文 | 必需证据 | 允许角色 |
|---|---|---|---|
| `assign` | 分配 | 责任人与责任部门 | `quality_engineer` / `quality_manager` / `qms_admin` |
| `classify` | 分级 | 等级 + 判定依据 | `quality_engineer` / `qms_admin` |
| `review` | 技术复判 | 复判意见 | `technical_reviewer` / `qms_admin` |
| `dispose` | 处置 | 方式 + 说明 + 至少 1 条证据 | `department_owner` / `qms_admin` |
| `reinspect` | 复检 | 结果 + 数量 + 至少 1 条证据 | `inspector` / `qms_admin` |
| `close` | 关闭 | 前置环节完整；A 级或让步接收另需授权证据 | `quality_manager` / `qms_admin` |
| `reopen` | 重开 | 原因（仅 `CLOSED` 可重开） | `quality_manager` / `qms_admin` |
| `cancel` | 取消 | **只要原因**，不要授权证据（权限门槛由角色承担） | `quality_manager` / `qms_admin` |

`qms_admin` 能执行所有动作，但**不能跳过证据要求**——它免除的是角色门槛，不是内容门槛。

## 严重度

代码：`SEVERITIES`

| 等级 | 含义 | 流程差异 |
|---|---|---|
| `A` | 最严重 | 必须技术复判；关闭需授权证据 |
| `B` | 较严重 | 必须技术复判 |
| `C` | 一般 | 分级后直接进入处置 |

A/B/C 的**数值阈值由质量部批准**，系统只执行人工判级，不做自动定级。

## 处置方式

代码：`DISPOSITION_METHODS`：`REWORK` 返工 / `REPAIR` 返修 / `SCRAP` 报废 / `RETURN` 退货 / `CONCESSION` 让步接收。
`CONCESSION` 必须有授权证据。

## 权限与数据范围

| 术语 | 代码标识 | 含义 |
|---|---|---|
| 操作者 | `Actor` | 服务端解析出的当前身份（`id` / `name` / `roles` / `departmentId` / `dataScope`） |
| 数据范围 | `dataScope` | `self` 只看本人申报或本人负责；`department` 看本部门；`all` 全部。请求只能收窄不能放大 |
| 角色 | `Role` | 8 种：`reporter` / `quality_engineer` / `technical_reviewer` / `department_owner` / `inspector` / `quality_manager` / `qms_admin` / `read_only` |
| 会话 | session | HMAC-SHA256 签名的 cookie（`qms_session`），HttpOnly + Secure + SameSite=Lax，TTL 8 小时 |

## 集成与运行

| 术语 | 含义 |
|---|---|
| AI 表格（Notable） | 钉钉多维表格，**申报的唯一事实源**；本应用只读，不回写 |
| 来源快照 | `source_record` 表，记录每条表格记录的内容哈希与同步时间，用于幂等与缺失检测 |
| 全量同步 / 增量同步 | 分页拉全表 / 按 `应用同步修改时间` 字段拉增量。该字段实测**为日期级精度**，不得宣称秒级增量 |
| 事件幂等 | `event_inbox` 表，同一事件重复投递只处理一次 |
| 待发通知 | `notification_outbox` 表，动作后入队，由 `/api/jobs/dispatch` 投递；普通失败最多重试 5 次，`UNKNOWN` 不自动重试 |
| 审计留痕 | `audit_log` 表，记录动作、操作者、发生时间、`before_version`/`after_version` 与动作 payload。**没有状态列**，前后状态要靠版本号回查快照 |
| 演示模式 | `APP_MODE=demo`：内存仓库、演示身份、不写钉钉、重启即重置 |
| 生产模式 | `APP_MODE=production`：SQLite 持久化、钉钉免登、强制同源与 cron 鉴权 |

## 反例（这些说法不要用）

- ❌「官方 API 集成」→ ✅「登录流程中读取表格数据 / 只读同步」
- ❌「实时同步」→ ✅「全量 + 日期级增量」
- ❌「不可变审计」→ ✅「追加式审计记录」（未做防篡改链）
