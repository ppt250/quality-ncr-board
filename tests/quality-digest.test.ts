import { describe, expect, it } from "vitest";
import { buildAppLink, buildDeepLink, buildNcrLink, hasShareCode, wrapDingTalkLink } from "../server/services/notify-link";
import {
  composeActionCard,
  composeAlertCard,
  composeDigestMarkdown,
  composeNewNcrCard,
  isSettled,
  shanghaiDay,
  shanghaiLabel,
  toDigestItems,
} from "../server/services/quality-digest";
import type { InspectionSummary } from "../server/domain/inspection";
import { makeRecord } from "./fixtures";

const PUBLIC_URL = "https://example.app.workbuddy.host/?sharecode=ABC123";

describe("通知链接", () => {
  it("保留 sharecode，只拼 hash 路由", () => {
    expect(buildNcrLink(PUBLIC_URL, "ncr-1")).toBe(`${PUBLIC_URL}#/ncr/ncr-1`);
  });

  it("publicUrl 缺失时返回空串，不产出坏链接", () => {
    expect(buildAppLink(undefined, "/")).toBe("");
    expect(buildNcrLink("", "ncr-1")).toBe("");
  });

  it("包成钉钉跳转协议并默认侧边栏打开", () => {
    const url = "https://x.test/?sharecode=A#/ncr/1";
    const wrapped = wrapDingTalkLink(url);
    expect(wrapped.startsWith("dingtalk://dingtalkclient/page/link?url=")).toBe(true);
    expect(wrapped).toContain(encodeURIComponent(url));
    expect(wrapped).toContain("pc_slide=true");
  });

  it("已经是 dingtalk:// 的不二次包裹", () => {
    const once = wrapDingTalkLink("https://x.test/#/a");
    expect(wrapDingTalkLink(once)).toBe(once);
  });

  it("能识别出缺 sharecode 的地址", () => {
    expect(hasShareCode(PUBLIC_URL)).toBe(true);
    expect(hasShareCode("https://x.test/")).toBe(false);
    expect(hasShareCode(undefined)).toBe(false);
  });

  it("深链一定是包好的形式", () => {
    const link = buildDeepLink(PUBLIC_URL, "/ncr/9");
    expect(link.startsWith("dingtalk://")).toBe(true);
    expect(decodeURIComponent(link)).toContain("#/ncr/9");
  });
});

describe("日期口径", () => {
  it("按上海时区取日历日，不按 UTC 后退一天", () => {
    // 2026-08-31T00:00+08:00 的 UTC 表示是 08-30T16:00Z
    expect(shanghaiDay("2026-08-30T16:00:00.000Z")).toBe("2026-08-31");
    expect(shanghaiLabel("2026-08-30T16:00:00.000Z")).toBe("8月31日");
  });

  it("无效时间返回空", () => {
    expect(shanghaiDay("not-a-date")).toBeUndefined();
    expect(shanghaiLabel(undefined)).toBe("");
  });
});

describe("新不良单卡片", () => {
  it("正文给事实，链接只放在按钮上", () => {
    const card = composeNewNcrCard(makeRecord({
      id: "ncr-1",
      code: "NCR-2026-001",
      title: "毛坯气孔",
      product: "阀体 A",
      batchNo: "B-778",
    }), PUBLIC_URL);
    expect(card.title).toBe("新不良 · NCR-2026-001");
    expect(card.text).toContain("阀体 A");
    expect(card.text).toContain("B-778");
    expect(card.text).not.toContain("http");
    expect(card.buttonTitle).toBe("打开单据");
    expect(card.buttonUrl?.startsWith("dingtalk://")).toBe(true);
  });

  it("没有 publicUrl 时不给按钮，避免发出点开 403 的地址", () => {
    const card = composeNewNcrCard(makeRecord({ id: "ncr-1" }), undefined);
    expect(card.buttonUrl).toBeUndefined();
  });
});

describe("每日汇总", () => {
  const records = [
    makeRecord({ id: "n1", code: "NCR-1", title: "外观划伤", status: "PENDING_DISPOSITION", ownerId: "u1" }),
    makeRecord({ id: "n2", code: "NCR-2", title: "尺寸超差", status: "PENDING_CLOSE", ownerId: "u1" }),
    makeRecord({ id: "n3", code: "NCR-3", title: "已关闭项", status: "CLOSED", ownerId: "u1" }),
  ];

  it("已闭环的单不进待办", () => {
    const items = toDigestItems(records, new Date("2026-11-18T02:00:00Z"));
    expect(items.map((item) => item.code)).toEqual(["NCR-1", "NCR-2"]);
    expect(isSettled(records[2])).toBe(true);
  });

  it("逾期排在最前", () => {
    const withDue = [
      makeRecord({ id: "a", code: "LATER", status: "PENDING_CLOSE", dueAt: "2026-12-01T00:00:00Z" }),
      makeRecord({ id: "b", code: "OVERDUE", status: "PENDING_CLOSE", dueAt: "2026-11-01T00:00:00Z" }),
    ];
    const items = toDigestItems(withDue, new Date("2026-11-18T02:00:00Z"));
    expect(items[0].code).toBe("OVERDUE");
    expect(items[0].overdue).toBe(true);
  });

  it("一条消息里每项各自一个深链，且全部包成客户端内打开", () => {
    const items = toDigestItems(records, new Date("2026-11-18T02:00:00Z"));
    const { title, text } = composeDigestMarkdown(items, PUBLIC_URL, new Date("2026-11-18T02:00:00Z"));
    expect(title).toContain("11月18日");
    const links = text.match(/\]\(dingtalk:\/\//g) ?? [];
    expect(links).toHaveLength(2);
    expect(text).not.toMatch(/\]\(https?:/);
    expect(text).toContain("待办 2 项");
  });

  it("没有待办时也说清楚，而不是发空消息", () => {
    const { text } = composeDigestMarkdown([], PUBLIC_URL);
    expect(text).toContain("今日没有待办");
  });

  it("超过上限只展示前 N 项并提示剩余", () => {
    const many = Array.from({ length: 15 }, (_, index) => makeRecord({
      id: `m${index}`,
      code: `NCR-${index}`,
      status: "PENDING_CLOSE",
    }));
    const items = toDigestItems(many, new Date("2026-11-18T02:00:00Z"));
    const { text } = composeDigestMarkdown(items, PUBLIC_URL);
    expect((text.match(/\]\(dingtalk:\/\//g) ?? [])).toHaveLength(12);
    expect(text).toContain("还有 3 项");
  });
});

describe("告警", () => {
  const baseSummary: InspectionSummary = {
    total: 100,
    passed: 80,
    failed: 20,
    concession: 0,
    unknown: 0,
    failRate: 0.2,
    concessionRate: 0,
    byKind: [
      { kind: "FIRST", label: "首检", total: 50, passed: 30, failed: 20, concession: 0, unknown: 0, failRate: 0.4, concessionRate: 0 },
      { kind: "FINISHED", label: "成品", total: 50, passed: 50, failed: 0, concession: 0, unknown: 0, failRate: 0, concessionRate: 0 },
    ],
  };

  it("没有逾期也没有超阈值时不发消息", () => {
    const card = composeAlertCard({
      overdueCount: 0,
      pendingCount: 5,
      summary: { ...baseSummary, failRate: 0.01, byKind: [] },
    }, PUBLIC_URL);
    expect(card).toBeUndefined();
  });

  it("逾期与高不合格率都写进正文，链接只在按钮", () => {
    const card = composeAlertCard({ overdueCount: 3, pendingCount: 12, summary: baseSummary }, PUBLIC_URL);
    expect(card).toBeDefined();
    expect(card?.title).toContain("逾期 3 单");
    expect(card?.text).toContain("首检");
    expect(card?.text).toContain("40.0%");
    expect(card?.text).not.toContain("http");
    expect(card?.buttonUrl?.startsWith("dingtalk://")).toBe(true);
  });
});

describe("状态流转卡片", () => {
  it("标题带单号与动作，按钮直达该单", () => {
    const card = composeActionCard(makeRecord({ id: "ncr-9", code: "NCR-9" }), "待责任处置", PUBLIC_URL);
    expect(card.title).toContain("NCR-9");
    expect(card.title).toContain("待责任处置");
    expect(decodeURIComponent(card.buttonUrl ?? "")).toContain("#/ncr/ncr-9");
  });
});
