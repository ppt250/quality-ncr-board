import { describe, expect, it } from "vitest";
import {
  applyAdminOverride,
  assertActionPermission,
  canAccessRecord,
  PermissionError,
  resolveDataScope,
  rolesForAction,
} from "../server/domain/permissions";
import { makeActor, makeRecord } from "./fixtures";

describe("角色与数据范围", () => {
  it("每个流程动作只允许对应角色或 qms_admin", () => {
    expect(rolesForAction("classify")).toEqual(["quality_engineer", "qms_admin"]);
    expect(() => assertActionPermission(makeActor({ roles: ["reporter"] }), "classify", makeRecord())).toThrowError(PermissionError);
    expect(() => assertActionPermission(makeActor({ roles: ["quality_engineer"] }), "classify", makeRecord())).not.toThrow();
    expect(() => assertActionPermission(makeActor({ roles: ["inspector"] }), "reinspect", makeRecord())).not.toThrow();
  });

  it("self 仅包含报告人或负责人，department 需要匹配部门", () => {
    const record = makeRecord();
    expect(canAccessRecord(makeActor({ id: "reporter-1", dataScope: "self" }), record)).toBe(true);
    expect(canAccessRecord(makeActor({ id: "owner-1", dataScope: "self" }), record)).toBe(true);
    expect(canAccessRecord(makeActor({ id: "other", dataScope: "self" }), record)).toBe(false);
    expect(canAccessRecord(makeActor({ dataScope: "department", departmentId: "DEPT-1" }), record)).toBe(true);
    expect(canAccessRecord(makeActor({ dataScope: "department", departmentId: "DEPT-2" }), record)).toBe(false);
  });

  it("不能通过请求参数扩大自身数据范围", () => {
    expect(resolveDataScope(makeActor({ dataScope: "all" }), "self")).toBe("self");
    expect(() => resolveDataScope(makeActor({ dataScope: "self" }), "all")).toThrow(/超出/);
    expect(() => resolveDataScope(makeActor({ dataScope: "department", departmentId: undefined }), "department")).toThrow(/部门信息/);
  });
});

describe("白名单管理员叠加", () => {
  it("白名单内的人拿到全量数据范围与质量负责人角色", () => {
    const actor = applyAdminOverride(makeActor({ id: "qa-boss", roles: ["reporter"], dataScope: "self" }), ["qa-boss"]);
    expect(actor.dataScope).toBe("all");
    expect(actor.roles).toEqual(expect.arrayContaining(["reporter", "quality_manager", "qms_admin"]));
  });

  it("白名单外的人原样返回，不做任何减法", () => {
    const original = makeActor({ id: "someone", roles: ["department_owner"], dataScope: "department", departmentId: "D-A" });
    expect(applyAdminOverride(original, ["qa-boss"])).toBe(original);
    expect(applyAdminOverride(original, [])).toBe(original);
  });

  it("白名单为空时不提权，避免配置缺失把人误抬成管理员", () => {
    const actor = applyAdminOverride(makeActor({ id: "qa-boss", roles: ["reporter"], dataScope: "self" }), []);
    expect(actor.dataScope).toBe("self");
  });
});
