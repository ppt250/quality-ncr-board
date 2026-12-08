# 验证记录

日期：2026-11-16

## 已完成

| 验证 | 结果 |
|---|---|
| `npm run typecheck` | 通过，无 TypeScript 错误 |
| `npm test` | **13 个测试文件、79 项测试全部通过**，含 SQLite、AI 表格映射、同步幂等、游标、API 安全和责任分配 |
| `npm run build` | 通过；最终同步版在 `NEXT_DIST_DIR=.next-sync` 生成 Next.js standalone 产物 |
| `npm run test:smoke` | 通过：健康检查、列表、C级完整闭环、越权拒绝、A级授权关闭、非法跳转拒绝、看板统计 |
| 浏览器页面 | 看板和详情正常渲染；实际填写并提交技术复判，页面进入“提交处置” |
| `npm audit --audit-level=moderate` | 0 个已知漏洞 |

生产构建包含：

- `/` 与 `/ncr/[id]`
- `/api/health`
- `/api/auth/dingtalk`
- `/api/dashboard`
- `/api/ncr`、`/api/ncr/[id]`、`/api/ncr/[id]/actions`
- `/api/integrations/dingtalk/quality-suggestion`
- `/api/jobs/dispatch`
- `/api/jobs/sync-aitable`
- `/api/sync/status`

## 测试覆盖的关键边界

- A/B 级技术复判，C 级直接处置。
- 技术复判意见、处置方式、重开原因必填。
- 处置和复检证据必填；复检不合格退回。
- 关闭前重新核对分级、技术复判、处置、最近复检PASS与证据。
- A级或让步接收必须提供授权证据。
- 角色、self/department/all 数据范围、越权拒绝和乐观锁版本冲突。
- 首次质量处置留痕不被后续修改覆盖；相同事件幂等。
- 会话签名、篡改和过期拒绝；生产无会话401；写操作同源校验。
- accessToken缓存、真实task_id/recordId、AI表格分页和远程写未知结果。
- 普通通知失败最多重试5次；`UNKNOWN` 不自动重试。
- 演示模式不写钉钉，不伪造远端ID或成功回执。

## 尚未执行的现场验收

1. 钉钉企业内部应用“质量不良提报”已创建并读回验证；可信域名、H5 首页、版本发布、工作台入口和 JSAPI 免登仍未完成。
2. AI 表格只读 scope、operator unionId 文档权限和真实字段回读已完成；AI 表格写入未启用，正式表不修改。
3. 工作通知实际送达与机器人群消息；OA 审批仍属可选增强。
4. SQLite 持久化目录、备份恢复和单实例运行验收。
5. 钉钉移动客户端与PC客户端真机测试。
6. AI 表格工作流 HttpRequest 自定义认证头、超时与重试行为；未验证前回调通道不列为上线依赖。

当前预览为 `APP_MODE=demo`，只写内存演示仓库，重启重置；不修改现有正式表或施工表。

WorkBuddy 托管版已改用 SQLite 并通过构建及本地 HTTP 烟雾测试。2026-11-16 实际发布两次均在上传阶段发生 Headers Timeout，未生成线上版本，未修改钉钉 H5 首页；未进行更多重试。

## AI 表格真实同步验收

- 四项权限已读回授权：Contact.User.Read、qyapi_get_department_list、qyapi_get_member、Notable.Base.Read.All。
- 应用通过真实 operator unionId 读取施工表成功；`greaterEqual` 筛选、未来日期阴性对照和第二页游标均已验证。
- 施工表新增并验证 `应用同步修改时间 Eet4nbu`。后续实测筛选为日期级：最大时间加1秒仍返回同日旧记录；系统字段 `lastModifiedTime` 直接筛选被400拒绝。不得宣称秒级小增量。
- 本机生产模式真实全量初始化：6页505条，`inserted=505`，未回写 AI 表格。第二次全量：`inserted=0 / updated=0 / unchanged=505`；增量同样未重复建单。
- SQLite 回读：505 NCR、505来源快照、505历史待核、486未分配责任人、505权限部门待确认、缺失来源0。
- 同步版 `.next-sync` 生产构建通过，新增 `/api/jobs/sync-aitable`、`/api/sync/status`；最终演示 HTTP 烟雾测试通过，详情页“分配责任”操作已实际打开。
