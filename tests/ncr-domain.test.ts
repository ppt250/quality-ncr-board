import { describe, expect, it } from "vitest";
import { applyNcrAction, DomainError, latestReinspection, type NcrRecord } from "../server/domain/ncr";
import { makeRecord, TEST_TIME } from "./fixtures";

function act(record: NcrRecord, action: Parameters<typeof applyNcrAction>[1]): NcrRecord {
  return applyNcrAction(record, action, "actor-1", TEST_TIME);
}

describe("NCR 状态机", () => {
  it("A/B 级经过技术复判，C 级直接进入处置", () => {
    const a = act(makeRecord(), { type: "classify", severity: "A", basis: "安全特性" });
    expect(a.status).toBe("PENDING_TECH_REVIEW");
    expect(a.classification).toMatchObject({ severity: "A", classifiedBy: "actor-1" });
    expect(a.version).toBe(2);

    const reviewed = act(a, { type: "review", comment: "同意返工" });
    expect(reviewed.status).toBe("PENDING_DISPOSITION");

    const c = act(makeRecord(), { type: "classify", severity: "C", basis: "一般外观" });
    expect(c.status).toBe("PENDING_DISPOSITION");
  });

  it("复检失败返回处置，复检成功进入待关闭", () => {
    const classified = act(makeRecord(), { type: "classify", severity: "C", basis: "外观" });
    const disposed = act(classified, {
      type: "dispose",
      method: "REWORK",
      explanation: "返工",
      evidence: ["evidence://disposition"],
    });
    const failed = act(disposed, {
      type: "reinspect",
      result: "FAIL",
      quantity: 2,
      evidence: ["evidence://failed"],
    });
    expect(failed.status).toBe("IN_DISPOSITION");
    expect(latestReinspection(failed)?.result).toBe("FAIL");

    const redisposed = act(failed, {
      type: "dispose",
      method: "REWORK",
      explanation: "再次返工",
      evidence: ["evidence://redisposition"],
    });
    const passed = act(redisposed, {
      type: "reinspect",
      result: "PASS",
      quantity: 2,
      evidence: ["evidence://passed"],
    });
    expect(passed.status).toBe("PENDING_CLOSE");
  });

  it("A 级或让步关闭必须提供批准证据，重开保留首次关闭时间", () => {
    let record = act(makeRecord(), { type: "classify", severity: "A", basis: "安全特性" });
    record = act(record, { type: "review", comment: "评估后同意按授权流程让步" });
    record = act(record, {
      type: "dispose",
      method: "CONCESSION",
      explanation: "让步接收",
      evidence: ["evidence://disposition"],
    });
    record = act(record, {
      type: "reinspect",
      result: "PASS",
      quantity: 1,
      evidence: ["evidence://pass"],
    });

    expect(() => act(record, { type: "close" })).toThrowError(DomainError);
    expect(() => act(record, { type: "close" })).toThrow(/approvalEvidence/);

    const closed = act(record, { type: "close", approvalEvidence: ["evidence://approval"] });
    expect(closed.status).toBe("CLOSED");
    expect(closed.firstClosedAt).toBe(TEST_TIME);
    expect(closed.closureHistory[0]?.reinspectionEvidence).toEqual(["evidence://pass"]);

    const reopened = act(closed, { type: "reopen", reason: "发现新风险" });
    expect(reopened.status).toBe("PENDING_DISPOSITION");
    expect(reopened.closedAt).toBeUndefined();
    expect(reopened.firstClosedAt).toBe(TEST_TIME);
    expect(reopened.reopenHistory).toHaveLength(1);
  });

  it("拒绝非法状态跳转和空证据", () => {
    const record = makeRecord();
    expect(() => act(record, { type: "review", comment: "非法状态下的复判" })).toThrow(/不允许执行 review/);
    expect(() => act(record, { type: "classify", severity: "B", basis: " " })).toThrow(/basis 不能为空/);

    const classified = act(record, { type: "classify", severity: "C", basis: "外观" });
    expect(() => act(classified, { type: "dispose", method: "REWORK", explanation: "返工", evidence: [] })).toThrow(/至少需要一项/);
    expect(() => act(classified, { type: "close" })).toThrow(/不允许执行 close/);
  });

  it("动作不修改输入快照及其历史数组", () => {
    const original = makeRecord();
    const before = structuredClone(original);
    const next = act(original, { type: "classify", severity: "B", basis: "关键尺寸" });
    expect(original).toEqual(before);
    expect(next).not.toBe(original);
    expect(next.reinspections).not.toBe(original.reinspections);
  });

  it("关闭前复核完整证据链，复判和重开原因不得为空", () => {
    const record = makeRecord();
    record.status = "PENDING_CLOSE";
    record.severity = "C";
    record.classification = { severity: "C", basis: "一般外观", classifiedBy: "quality", classifiedAt: TEST_TIME };
    record.reinspections = [{ result: "PASS", quantity: 1, evidence: ["evidence://pass"], inspectedBy: "inspector", inspectedAt: TEST_TIME }];
    expect(() => act(record, { type: "close" })).toThrow(/责任处置/);

    record.disposition = { method: "REWORK", explanation: "返工", evidence: ["evidence://dispose"], disposedBy: "owner", disposedAt: TEST_TIME };
    const closed = act(record, { type: "close" });
    expect(() => act(closed, { type: "reopen", reason: " " })).toThrow(/reason 不能为空/);

    const pendingReview = act(makeRecord(), { type: "classify", severity: "A", basis: "安全特性" });
    expect(() => act(pendingReview, { type: "review", comment: " " })).toThrow(/comment 不能为空/);
  });

  it("仅未终结单据可以取消，已取消或已关闭不可重复取消", () => {
    const cancelled = act(makeRecord(), { type: "cancel", reason: "重复报检" });
    expect(cancelled.status).toBe("CANCELLED");
    expect(cancelled.cancellation?.reason).toBe("重复报检");
    expect(() => act(cancelled, { type: "cancel", reason: "再次取消" })).toThrow(/不允许取消/);
  });

  it("历史未分配记录必须先分配责任，再提交处置", () => {
    const record = makeRecord({ ownerId: undefined, ownerDepartment: undefined });
    const classified = act(record, { type: "classify", severity: "C", basis: "外观" });
    expect(() => act(classified, { type: "dispose", method: "REWORK", explanation: "返工", evidence: ["evidence://1"] })).toThrow(/尚未分配/);
    const assigned = act(classified, { type: "assign", ownerId: "owner-1", ownerDepartment: "DEPT-1" });
    expect(assigned).toMatchObject({ ownerId: "owner-1", ownerDepartment: "DEPT-1", status: "PENDING_DISPOSITION" });
    const disposed = act(assigned, { type: "dispose", method: "REWORK", explanation: "返工", evidence: ["evidence://1"] });
    expect(disposed.status).toBe("PENDING_REINSPECTION");
  });
});
