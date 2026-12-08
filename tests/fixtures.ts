import type { NcrRecord } from "../server/domain/ncr";
import type { Actor } from "../server/domain/permissions";

export const TEST_TIME = "2026-11-16T10:00:00.000Z";

export function makeRecord(overrides: Partial<NcrRecord> = {}): NcrRecord {
  return {
    id: "NCR-TEST-001",
    code: "NCR-TEST-001",
    title: "测试质量异常",
    description: "用于后端单元测试",
    product: "测试产品",
    batchNo: "LOT-TEST-001",
    reporterId: "reporter-1",
    ownerId: "owner-1",
    ownerDepartment: "DEPT-1",
    status: "PENDING_CLASSIFICATION",
    version: 1,
    createdAt: TEST_TIME,
    updatedAt: TEST_TIME,
    dueAt: "2026-11-20T10:00:00.000Z",
    reinspections: [],
    closureHistory: [],
    reopenHistory: [],
    ...overrides,
  };
}

export function makeActor(overrides: Partial<Actor> = {}): Actor {
  return {
    id: "admin-1",
    name: "测试管理员",
    roles: ["qms_admin"],
    departmentId: "DEPT-1",
    dataScope: "all",
    ...overrides,
  };
}
