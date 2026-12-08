# 分诊标签

五个标准标签，映射到工单 frontmatter 的 `status` + 额外字段。不要自创第六个。

| 标签 | 对应 status | 含义 | 谁推进 |
|---|---|---|---|
| `needs-triage` | `draft` | 刚进来，还没判断是不是真问题 / 真需求 | 人 |
| `needs-info` | `draft` | 缺关键信息，卡住了（缺复现步骤、缺口径、缺数据） | 提需求的人 |
| `ready-for-agent` | `ready` | 判据齐、非目标明确、影响面清楚，可以直接开工 | Coder |
| `ready-for-human` | `ready` | 必须人来做的（开通权限、配密钥、第三方后台、现场确认） | 人 |
| `wontfix` | `dropped` | 明确不做，**必须写一行原因** | Chief |

## 判定口径

- 「信息够不够」的唯一标准：**拿到工单的人能否不回来问就做完**。不能 → `needs-info`。
- 「能不能给 agent 做」的唯一标准：**验收判据是否可检查**。「界面好看一点」不行，「390px 下无横向滚动」可以。
- `wontfix` 不等于删除。原因写清是「不值得」还是「现在不行」，后者要留回来条件。

## 本项目常见的 `ready-for-human` 项

- 钉钉应用后台：可信域名、H5 首页、版本发布、工作台入口
- AI 表格权限 scope 申请与 `operator unionId` 文档权限
- `SESSION_SECRET` / `CRON_SECRET` / `DINGTALK_WEBHOOK_SECRET` 的生成与注入
- SQLite 持久化目录、备份恢复、单实例约束的现场确认
- 钉钉移动端 / PC 端真机验收
