# 质量不良提报（quality-ncr）— Agent 工作约定

## 这是什么

钉钉 H5 微应用：AI 表格继续负责**申报**，本应用负责**分级 → 技术复判 → 处置 → 复检 → 关闭**的流程、权限与审计。
技术栈：Next.js 16 App Router + React 19 + TypeScript（strict）+ `node:sqlite`（WAL、外键）；`APP_MODE=demo` 走内存仓库，`production` 走 SQLite。
原始事实源是钉钉 AI 表格，**本应用不回写表格**。

## 默认工作流

默认走 **B 日常迭代**。要 A / C / D / S，用户必须在首句显式声明（如「按 A 流程」「这是 bug」「做界面设计」「跑安全审计」）。

| 工作流 | 场景 | 文件 |
|---|---|---|
| A 完整开发 | 新子系统、跨模块重构 | `docs/agents/workflows.md` 的「A 完整开发」 |
| B 日常迭代 | 80% 的改动 | 同上「B 日常迭代」 |
| C Bug 修复 | 有可复现故障 | 同上「C Bug 修复」 |
| D UI/UX 专项 | 界面重做 | 同上「D UI/UX 专项」 |
| S 安全审计 | 认证/权限/外部输入有变动 | 同上「S 安全审计」 |

## 不可违反的四条

1. **测试未实际运行，不得报告「通过」。** 贴命令与输出，不贴结论。
2. **安全结论只用三态**：✅ 已验证安全 / ⚠️ 疑似风险（需复现）/ ❌ 确认漏洞（有复现步骤）。没有复现的不得写成漏洞，没查的不得写成安全。
3. **原型与草稿产物不得进主干。** 临时件写 `.scratch/tmp/`，正式工单写 `.scratch/<feature>/`。
4. **改动范围不得超过影响分析清单。** 要超出，先停下来说明原因并等确认。

## 编码规范（`code-review` 的 Standards 轴读这里）

- **分层方向单向**：`app/api/**` → `server/services/**` → `server/domain/**` ← `server/repositories/**`。
  `server/domain/` 只放纯函数与规则，禁止 import repositories / services；repositories 禁止 import services。
- **三个横切组件**：`server/runtime.ts` 是唯一装配点（选仓储、拼服务、解身份），只允许 `app/api/**` 引用；
  `server/integrations/**` 是外部系统适配（钉钉、AI 表格），只允许被 services 与 runtime 引用；
  `server/security/**` 只做校验断言（同源、cron、回调签名），路由可直接调用。
- **路由是薄壳**：校验入参 → 调服务 → 返回响应。业务规则写在 `server/services/`。
  已登记的两个例外：`app/api/sync/status/route.ts`（查同步检查点直接调 `getRepository()`）、
  `app/api/health/route.ts`（读配置做健康判定）。新增例外要在这里登记，不能默默破例。
- **入参校验一律 zod**，schema 集中在 `server/api-schemas.ts`，**一律 `.strict()`**，不吞未知字段。
  查询参数也一样：路由不许手工挑字段后再校验，否则 `.strict()` 会变成死代码
  （反面例子见 `app/api/ncr/route.ts` 的 `parseQuery`）。
- **错误只抛不吞**：抛 `HttpError` / `DomainError` / `PermissionError`，由 `errorResponse()` 统一映射状态码。禁止 catch 后返回 200。
- **鉴权在服务端**：`getRequestActor()` 取身份，`assertActionPermission()` 判动作权限，`canAccessRecord()` 判数据归属。前端隐藏按钮不是权限边界。
- **SQL 全参数化**：`?` 占位 + `values` 数组；禁止把值拼进 SQL 字符串。动态拼接只允许是固定子句（如 `where.join(" AND ")`）。
- **持久化写入走事务**，`transaction()` 内的 `tx` 才有写权限；服务层不直接拼 SQL。
- **文案中文、标识符英文**；注释解释「为什么」，不复述代码。
- **测试**：vitest，文件放 `tests/<module>.test.ts`，用 `tests/fixtures.ts` 造数据。改逻辑必须同时改测试。
- **提交信息**：`<类型>: <一句话原因>`，类型取 `feat|fix|refactor|test|docs|chore`。

## 完成判据

一条命令出验收证据：`npm run verify`（typecheck + 单测 + 依赖审计，逐项打印通过/失败）。
**存在跳过项时 `verify` 会以非 0 退出**，确实要跳必须加 `--allow-skip`，并在交付说明里写原因。
无证据的「做完了」不算完成。五类验收标准见 `docs/agents/workflows.md` 的「验收」一节。

## 部署

托管环境会排除 `.next`（构建产物目录），所以产物以 `app-build.tgz` 随包分发，启动时还原。
`npm run build` 会自动打包，**改完源码不 build 就部署 = 发旧版本**。

- 产物来源优先级：制品（按 `BUILD_ID` 比对）→ 目录内 `.next` → 现场 `next build`
- `app-build.tgz` 不要提交进版本库（已在 `.gitignore`），不要手工编辑
- 容器镜像走另一条路：`NEXT_OUTPUT_STANDALONE=1` 生成 standalone，`Dockerfile` 直接跑 `node server.js`
- 排障看启动日志首行，它会打印用的是哪一份产物与对应 `BUILD_ID`

## 指针

- 领域术语 → `GLOSSARY.md`（唯一解释源，不要在同义词上分裂）
- 架构决策 → `docs/adr/`（编号已预留，尚无文件；出现第一个难回退决策时落盘）
- 工单约定 → `docs/agents/issue-tracker.md`；待整改项在 `.scratch/quality-ncr-baseline/`
- 分诊标签 → `docs/agents/triage-labels.md`
- 安全审计报告 → `docs/security/`
- 已有业务文档 → `docs/`（`DINGTALK.md` / `PLAN-HISTORY.md` / `VALIDATION.md` / `OPENAPI-REFERENCES.md`）

## 数据源约定（2026-11-18 变更，别按旧文档改回去）

- 不良单同步源是**正式表** `TBL_MAIN`（只读）。施工表 `TBL_LEGACY` 是 2026-11-16 的冻结副本，申报日期全在一天，不再进新数据。
  「正式表不改」指的是不写回，只读同步不违反这条边界。
- 检验批读 5 张表：首检 `TBL_FIRST` / 成品 `TBL_FINISHED` / 毛坯 `TBL_BLANK` / 外协 `TBL_OUTSOURCED` / 半成品 `TBL_SEMI_FINISHED`。
- 检验结论必须分四类，不允许合并：`PASS` / `FAIL`（含源表的「退回」）/ `CONCESSION`（让步、特采）/ `UNKNOWN`（状态未填）。
  不合格率的分母只含「合格 + 不合格」，让步另算，UNKNOWN 不进任何分母。
- 检验日期按 Asia/Shanghai 取日历日。用 UTC 换算会把本地零点的记录挪到前一天。
- 源表若出现异常值（例如年份 0912 的日期），**应用侧兜底不等于修好**，要在 `.scratch` 里开工单让人去改源数据。
