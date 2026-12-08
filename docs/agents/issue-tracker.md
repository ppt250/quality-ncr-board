# 工单约定（issue tracker）

本仓库不使用 GitHub Issues（本机无 `gh` CLI）。工单是**入库的 Markdown**，路径固定。

## 目录契约

```
.scratch/
├── tmp/                 ← 忽略：草稿、探针脚本、截图、临时导出
├── _archive/YYYY-MM/    ← 入库：已完工单，按年月归档，保留原编号
└── <feature>/           ← 入库：正式工单
    ├── 000-index.md     ← 本特性总览 + 阻塞关系
    ├── 001-<slug>.md
    └── 002-<slug>.md
```

`.gitignore` 只忽略临时产物，**不忽略 `.scratch/` 整体**：

```gitignore
.scratch/tmp/
.scratch/**/*.draft.md
.scratch/**/*.local.*
```

理由：工单是决策证据。三个月后要回答「当时为什么这么拆」，只能靠它；临时文件只会污染 diff。

## 工单文件格式

```markdown
---
id: 003
feature: ncr-export
status: ready            # draft|ready|in-progress|review|done|dropped
depends: [001, 002]      # 阻塞我的工单；无环
owner: coder
---

# 003 一句话标题

## 要做什么
## 不做什么（非目标）
## 验收判据（可检查，逐条）
## 影响面（文件 / 数据 / 接口兼容性）
```

**`不做什么` 为空 = 工单不合格。** 没有非目标的工单会无限膨胀。

## 状态流转

```
draft → ready → in-progress → review → done → 归档到 _archive/YYYY-MM/
                    ↓
                 dropped（必须写一行原因）
```

- 状态写在 frontmatter 的 `status`，**不改文件名**
- `done` ≠ 删除：移入 `_archive/YYYY-MM/`，编号不变
- **静默消失是本流程唯一禁止的操作**：被放弃的工单必须留 `status: dropped` + 原因

## 粒度

一条工单 ≤ 半天工作量。超了就拆，拆出来的依赖写进 `depends`。阻塞关系必须无环。

## 与技能的关系

`to-tickets` / `triage` 的默认落点就是本目录结构。分诊标签见 `triage-labels.md`。
