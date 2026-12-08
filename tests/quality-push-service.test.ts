import { describe, expect, it, vi } from "vitest";
import { QualityPushService } from "../server/services/quality-push-service";
import type { NcrRepository } from "../server/repositories/types";
import type { NcrRecord } from "../server/domain/ncr";
import { makeRecord } from "./fixtures";

const PUBLIC_URL = "https://example.app.workbuddy.host/?sharecode=ABC123";

function repoOf(records: NcrRecord[]): NcrRepository {
  return { list: async () => records } as unknown as NcrRepository;
}

function robotStub(options: { fail?: boolean } = {}) {
  const calls: Array<{ userId: string; title: string; buttonUrl?: string }> = [];
  const markdown: Array<{ userId: string; title: string; text: string }> = [];
  return {
    calls,
    markdown,
    client: {
      enabled: true,
      async sendCard(input: { userId: string; title: string; buttonUrl?: string }) {
        if (options.fail) throw new Error("robot down");
        calls.push({ userId: input.userId, title: input.title, buttonUrl: input.buttonUrl });
        return "pqk";
      },
      async sendMarkdown(input: { userId: string; title: string; text: string }) {
        if (options.fail) throw new Error("robot down");
        markdown.push({ userId: input.userId, title: input.title, text: input.text });
        return "pqk-md";
      },
    },
  };
}

function noticeStub(options: { fail?: boolean } = {}) {
  const sent: Array<{ userIds: string[]; content: string }> = [];
  return {
    sent,
    client: {
      async sendWorkNotification(input: { userIds: string[]; content: string }) {
        if (options.fail) throw new Error("notice down");
        sent.push(input);
        return "task-1";
      },
    },
  };
}

describe("通知编排", () => {
  it("单聊成功就不再发工作通知，避免打扰两次", async () => {
    const robot = robotStub();
    const notice = noticeStub();
    const service = new QualityPushService({
      repository: repoOf([]),
      robot: robot.client as never,
      notice: notice.client,
      publicUrl: PUBLIC_URL,
    });
    const report = await service.pushNewNcrs([makeRecord({ id: "n1", code: "NCR-1", ownerId: "u1" })]);
    expect(report.sent).toBe(1);
    expect(report.outcomes[0].channel).toBe("chat");
    expect(robot.calls).toHaveLength(1);
    expect(notice.sent).toHaveLength(0);
  });

  it("单聊失败自动降级到工作通知，并记下真实通道", async () => {
    const robot = robotStub({ fail: true });
    const notice = noticeStub();
    const service = new QualityPushService({
      repository: repoOf([]),
      robot: robot.client as never,
      notice: notice.client,
      publicUrl: PUBLIC_URL,
    });
    const report = await service.pushNewNcrs([makeRecord({ id: "n1", code: "NCR-1", ownerId: "u1" })]);
    expect(report.outcomes[0]).toMatchObject({ channel: "notice", ok: true });
    expect(notice.sent[0].userIds).toEqual(["u1"]);
    // 降级通道发的是纯文本，不该把 markdown 语法原样塞进去
    expect(notice.sent[0].content).toContain("【质量不良提报】");
    expect(notice.sent[0].content).not.toContain("**");
  });

  it("两条通道都失败才判失败，并说明各自原因", async () => {
    const robot = robotStub({ fail: true });
    const notice = noticeStub({ fail: true });
    const service = new QualityPushService({
      repository: repoOf([]),
      robot: robot.client as never,
      notice: notice.client,
      publicUrl: PUBLIC_URL,
    });
    const report = await service.pushNewNcrs([makeRecord({ id: "n1", ownerId: "u1" })]);
    expect(report.failed).toBe(1);
    expect(report.outcomes[0].error).toContain("单聊失败");
    expect(report.outcomes[0].error).toContain("工作通知失败");
  });

  it("没有责任人时推给质量负责人去分配，而不是静默丢掉", async () => {
    const robot = robotStub();
    const service = new QualityPushService({
      repository: repoOf([]),
      robot: robot.client as never,
      publicUrl: PUBLIC_URL,
      alertUserId: "qa-boss",
    });
    await service.pushNewNcrs([makeRecord({ id: "n1", ownerId: undefined })]);
    expect(robot.calls[0].userId).toBe("qa-boss");
  });

  it("既无责任人又无告警收件人时记为跳过并说明原因", async () => {
    const service = new QualityPushService({ repository: repoOf([]), publicUrl: PUBLIC_URL });
    const report = await service.pushNewNcrs([makeRecord({ id: "n1", ownerId: undefined })]);
    expect(report.skipped).toBe(1);
    expect(report.outcomes[0].error).toContain("无责任人");
  });

  it("同一条消息在去重窗口内只发一次", async () => {
    const robot = robotStub();
    const now = new Date("2026-11-18T02:00:00Z");
    const service = new QualityPushService({
      repository: repoOf([]),
      robot: robot.client as never,
      publicUrl: PUBLIC_URL,
      now: () => now,
    });
    const record = makeRecord({ id: "n1", code: "NCR-1", ownerId: "u1" });
    await service.pushNewNcrs([record]);
    const second = await service.pushNewNcrs([record]);
    expect(robot.calls).toHaveLength(1);
    expect(second.skipped).toBe(1);
  });

  it("汇总按责任人分组，每人一条自己的待办", async () => {
    const robot = robotStub();
    const service = new QualityPushService({
      repository: repoOf([
        makeRecord({ id: "a", code: "A-1", ownerId: "u1", status: "PENDING_CLOSE" }),
        makeRecord({ id: "b", code: "B-1", ownerId: "u1", status: "PENDING_DISPOSITION" }),
        makeRecord({ id: "c", code: "C-1", ownerId: "u2", status: "PENDING_CLOSE" }),
        makeRecord({ id: "d", code: "D-1", ownerId: "u2", status: "CLOSED" }),
      ]),
      robot: robot.client as never,
      publicUrl: PUBLIC_URL,
    });
    const report = await service.pushDailyDigest();
    expect(report.recipients).toBe(2);
    expect(report.items).toBe(3);
    expect(robot.markdown.map((item) => item.userId).sort()).toEqual(["u1", "u2"]);
  });

  it("定向补发只发指定的人", async () => {
    const robot = robotStub();
    const service = new QualityPushService({
      repository: repoOf([
        makeRecord({ id: "a", code: "A-1", ownerId: "u1", status: "PENDING_CLOSE" }),
        makeRecord({ id: "c", code: "C-1", ownerId: "u2", status: "PENDING_CLOSE" }),
      ]),
      robot: robot.client as never,
      publicUrl: PUBLIC_URL,
    });
    await service.pushDailyDigest({ userId: "u2" });
    expect(robot.markdown).toHaveLength(1);
    expect(robot.markdown[0].userId).toBe("u2");
  });

  it("告警没有异常时不发消息", async () => {
    const robot = robotStub();
    const service = new QualityPushService({
      repository: repoOf([makeRecord({ id: "a", ownerId: "u1", status: "PENDING_CLOSE" })]),
      robot: robot.client as never,
      publicUrl: PUBLIC_URL,
      alertUserId: "qa",
    });
    const report = await service.pushAlerts({
      summary: { total: 10, passed: 10, failed: 0, concession: 0, unknown: 0, failRate: 0, concessionRate: 0, byKind: [] },
    });
    expect(report.skipped).toBe(1);
    expect(robot.calls).toHaveLength(0);
  });

  it("告警收件人没配时明确跳过，不声称已发送", async () => {
    const service = new QualityPushService({ repository: repoOf([]), publicUrl: PUBLIC_URL });
    const report = await service.pushAlerts({
      summary: { total: 10, passed: 4, failed: 6, concession: 0, unknown: 0, failRate: 0.6, concessionRate: 0, byKind: [] },
    });
    expect(report.sent).toBe(0);
    expect(report.outcomes[0].error).toContain("DINGTALK_ALERT_USER_ID");
  });

  it("状态流转通知打到当前责任人", async () => {
    const robot = robotStub();
    const service = new QualityPushService({
      repository: repoOf([]),
      robot: robot.client as never,
      publicUrl: PUBLIC_URL,
    });
    const report = await service.pushAction(makeRecord({ id: "n1", code: "NCR-1", ownerId: "u9" }), "待责任处置");
    expect(report.sent).toBe(1);
    expect(robot.calls[0].userId).toBe("u9");
    expect(robot.calls[0].title).toContain("NCR-1");
  });
});

describe("unionId → userId 解析", () => {
  const UNION_ID = "BiS0wOciSSiP1GfwRqsD8S3lgiEiE";

  it("AI 表格给的是 unionId，外发前换成 userId", async () => {
    const robot = robotStub();
    const seen: string[] = [];
    const service = new QualityPushService({
      repository: repoOf([]),
      robot: robot.client as never,
      publicUrl: PUBLIC_URL,
      resolveUserId: async (unionId) => {
        seen.push(unionId);
        return "01612904690621939660";
      },
    });
    await service.pushNewNcrs([makeRecord({ id: "n1", ownerId: UNION_ID })]);
    expect(seen).toEqual([UNION_ID]);
    expect(robot.calls[0].userId).toBe("01612904690621939660");
  });

  it("同一个 unionId 只查一次", async () => {
    const robot = robotStub();
    let calls = 0;
    const service = new QualityPushService({
      repository: repoOf([]),
      robot: robot.client as never,
      publicUrl: PUBLIC_URL,
      resolveUserId: async () => {
        calls += 1;
        return "01612904690621939660";
      },
    });
    await service.pushNewNcrs([
      makeRecord({ id: "n1", code: "A-1", ownerId: UNION_ID }),
      makeRecord({ id: "n2", code: "A-2", ownerId: UNION_ID }),
    ]);
    expect(calls).toBe(1);
    expect(robot.calls).toHaveLength(2);
  });

  it("解析不出来就跳过，不往无效地址发", async () => {
    const robot = robotStub();
    const service = new QualityPushService({
      repository: repoOf([]),
      robot: robot.client as never,
      publicUrl: PUBLIC_URL,
      resolveUserId: async () => undefined,
    });
    const report = await service.pushNewNcrs([makeRecord({ id: "n1", ownerId: UNION_ID })]);
    expect(report.skipped).toBe(1);
    expect(report.outcomes[0].error).toContain("不属于本组织");
    expect(robot.calls).toHaveLength(0);
  });

  it("纯数字 userId 不做多余查询", async () => {
    const robot = robotStub();
    let calls = 0;
    const service = new QualityPushService({
      repository: repoOf([]),
      robot: robot.client as never,
      publicUrl: PUBLIC_URL,
      resolveUserId: async () => {
        calls += 1;
        return "x";
      },
    });
    await service.pushNewNcrs([makeRecord({ id: "n1", ownerId: "011421231259757609" })]);
    expect(calls).toBe(0);
    expect(robot.calls[0].userId).toBe("011421231259757609");
  });
});
