# 钉钉开放能力官方依据

本文件只记录已核实的官方能力；租户权限、字段映射和实际回读仍需上线前验收。

## H5 微应用与免登

- H5 网页应用配置：<https://open.dingtalk.com/document/dingstart/configure-web-application>
- 企业内部网页应用免登：<https://open.dingtalk.com/document/development/enterprise-internal-application-logon-free>
- `requestAuthCode`：<https://open.dingtalk.com/document/development/jsapi-request-auth-code>
  - 免登码5分钟有效且只能使用一次；该 JSAPI 不需要 JSAPI 鉴权。
- 免登码换用户身份：<https://open.dingtalk.com/document/development/obtain-the-userid-of-a-user-by-using-the-log-free>

```http
POST https://oapi.dingtalk.com/topapi/v2/user/getuserinfo?access_token={应用access_token}
Content-Type: application/json

{"code":"requestAuthCode 返回的免登码"}
```

读取 `result.userid`、`result.unionid` 和 `result.name`；unionId 必须取 `result.unionid`，不是 `associated_unionid`。

生产前端只在钉钉容器内申请 authCode；后端换得 `userId/unionId` 后建立自己的 HttpOnly 会话。AppSecret 和应用 accessToken 不下发浏览器。

## 企业内部应用 accessToken

```http
POST https://api.dingtalk.com/v1.0/oauth2/accessToken
Content-Type: application/json

{"appKey":"Client ID","appSecret":"Client Secret"}
```

- 返回 `accessToken`、`expireIn`，官方标称有效期7200秒。
- 按应用缓存并提前过期，不得每次记录操作都重新申请。

来源：<https://open.dingtalk.com/document/development/obtain-the-access-token-of-an-internal-app>

## AI 表格记录 API

新版记录 API 当前面向企业内部应用。请求头使用 `x-acs-dingtalk-access-token`；`operatorId` 是操作人的 **unionId**，不是 userId。除应用 scope 外，操作人还必须实际拥有目标文档权限。

目标施工对象：

- Base：`your_aitable_base_id`
- Sheet：`TBL_LEGACY`
- 现有字段包括 `单据编号`、`物料编码`、`物料规格`、`工单号`、`不良现象描述`、`质量部建议` 等。
- 新 QMS 状态字段未创建前，不得配置或声称已回写这些字段。

### 新增记录

```http
POST https://api.dingtalk.com/v1.0/notable/bases/{baseId}/sheets/{sheetIdOrName}/records?operatorId={unionId}&clientToken={uuidV4}
x-acs-dingtalk-access-token: {accessToken}
Content-Type: application/json

{"records":[{"fields":{"实际字段名":"符合字段类型的值"}}]}
```

- `clientToken` 是查询参数；相同值重复请求不会重复执行。
- 成功后必须保存真实返回的记录 ID。
- 409 duplicateClientToken 或超时后先对账，不能换 token 盲目重放。

来源：<https://open.dingtalk.com/document/development/api-notable-insertrecords>

### 更新记录

```http
PUT https://api.dingtalk.com/v1.0/notable/bases/{baseId}/sheets/{sheetIdOrName}/records?operatorId={unionId}
x-acs-dingtalk-access-token: {accessToken}
Content-Type: application/json

{"records":[{"id":"真实记录ID","fields":{"实际字段名":"新值"}}]}
```

官方页面未列出与新增相同的原生幂等参数，不能宣称更新天然 exactly-once。

来源：<https://open.dingtalk.com/document/development/api-noatable-updaterecords>

### 查询与数据结构

- 单行：<https://open.dingtalk.com/document/development/api-getrecord>

```http
GET https://api.dingtalk.com/v1.0/notable/bases/{baseId}/sheets/{sheetIdOrName}/records/{recordId}?operatorId={unionId}
x-acs-dingtalk-access-token: {accessToken}
```
- 多行分页：<https://open.dingtalk.com/document/development/api-notable-listrecords>

```http
POST https://api.dingtalk.com/v1.0/notable/bases/{baseId}/sheets/{sheetIdOrName}/records/list?operatorId={unionId}
x-acs-dingtalk-access-token: {accessToken}
Content-Type: application/json

{"maxResults":100,"nextToken":"可选","fieldIdOrNames":["物料编码","工单号"]}
```

  - 使用 `maxResults`、`nextToken`，每页最大100；按 `hasMore/nextToken` 翻页。
- 字段值格式：<https://open.dingtalk.com/document/development/data-structure>
- 能力总览：<https://open.dingtalk.com/document/development/ai-table-overview>

## 消息、审批与事件

- 工作通知：<https://open.dingtalk.com/document/app/asynchronous-sending-of-enterprise-session-messages>

```http
POST https://oapi.dingtalk.com/topapi/message/corpconversation/asyncsend_v2?access_token={应用access_token}
Content-Type: application/json

{"agent_id":123456,"userid_list":"userId1,userId2","to_all_user":false,"msg":{"msgtype":"text","text":{"content":"您有一条质量闭环待办"}}}
```

保存返回的 `task_id`；异步任务受理不等于所有接收人均已送达，仍需查询结果。
- 企业机器人发群消息：<https://open.dingtalk.com/document/development/the-robot-sends-a-group-message>

```http
POST https://api.dingtalk.com/v1.0/robot/groupMessages/send
x-acs-dingtalk-access-token: {accessToken}
Content-Type: application/json

{"robotCode":"机器人Code","openConversationId":"群会话ID","msgKey":"sampleText","msgParam":"{\"content\":\"A级质量风险提醒\"}"}
```

保存 `processQueryKey` 作为消息查询键。
- OA 审批总览：<https://open.dingtalk.com/document/development/workflow-overview>
- Stream 事件推送：<https://open.dingtalk.com/document/development/configure-stream-push>
- 回调资源使用与幂等建议：<https://open.dingtalk.com/document/orgapp/appendix-b-proposals-for-rational-use-of-resources>
  - 重复事件按 `eventId` 持久化去重；官方建议 HTTP 2.5秒、Stream 3秒内响应。

## 错误与同步状态

- 400 参数/字段错误、403权限错误、404对象不存在：修正配置，不自动重试。
- 文档未就绪可做有界退避；鉴权失败清缓存后最多重试一次。
- 500/504/网络超时的远程写结果标为 `UNKNOWN`，先查询对账，不直接再次新增。
- 本地保存与远程同步解耦：`PENDING / SUCCEEDED / FAILED / UNKNOWN`，记录远程recordId、操作ID、错误码、回读时间。

## 仍待验证

- AI 表格工作流 HTTP 节点的自定义认证头、超时、重试和幂等参数。
- `clientToken` 的平台保留期限。
- 更新/删除、OA发起和消息发送是否有未公开的平台侧幂等保障。
- Stream 的精确重试时间表。
- 本租户 AI 表格读/写 scope、服务账号文档权限和新 QMS 字段实际写入格式。
