import type { NcrActionType, NcrRecord } from "./ncr";

export const ROLES = [
  "reporter",
  "quality_engineer",
  "technical_reviewer",
  "department_owner",
  "inspector",
  "quality_manager",
  "qms_admin",
  "read_only",
] as const;

export const DATA_SCOPES = ["self", "department", "all"] as const;

export type Role = (typeof ROLES)[number];
export type DataScope = (typeof DATA_SCOPES)[number];

export interface Actor {
  id: string;
  name: string;
  roles: Role[];
  departmentId?: string;
  dataScope: DataScope;
}

export class PermissionError extends Error {
  readonly code = "FORBIDDEN" as const;

  constructor(message: string) {
    super(message);
    this.name = "PermissionError";
  }
}

const ACTION_ROLES: Record<NcrActionType, readonly Role[]> = {
  assign: ["quality_engineer", "quality_manager", "qms_admin"],
  classify: ["quality_engineer", "qms_admin"],
  review: ["technical_reviewer", "qms_admin"],
  dispose: ["department_owner", "qms_admin"],
  reinspect: ["inspector", "qms_admin"],
  close: ["quality_manager", "qms_admin"],
  reopen: ["quality_manager", "qms_admin"],
  cancel: ["quality_manager", "qms_admin"],
};

export function rolesForAction(action: NcrActionType): readonly Role[] {
  return ACTION_ROLES[action];
}

export function hasActionRole(actor: Actor, action: NcrActionType): boolean {
  return ACTION_ROLES[action].some((role) => actor.roles.includes(role));
}

export function canAccessRecord(actor: Actor, record: NcrRecord, scope = actor.dataScope): boolean {
  switch (scope) {
    case "all":
      return actor.dataScope === "all";
    case "department":
      return (
        (actor.dataScope === "department" || actor.dataScope === "all") &&
        actor.departmentId !== undefined &&
        actor.departmentId === record.ownerDepartment
      );
    case "self":
      return record.reporterId === actor.id || record.ownerId === actor.id;
  }
}

const ADMIN_ROLES: readonly Role[] = ["quality_manager", "qms_admin"];

/**
 * 白名单管理员：在解析会话时叠加角色与全量数据范围，而不是登录时写进用户表。
 *
 * 为什么不在建档时写库：写进库就成了「删不掉的超管」——把人移出白名单后，
 * 历史行还留着 qms_admin，只能手工改库才能收回。叠加是每次请求重算的，
 * 白名单改了下一请求立即生效。
 *
 * 只做加法，不做减法：库里已有的授权（人工授予的部门负责人等）一律保留。
 */
export function applyAdminOverride(actor: Actor, adminUserIds: readonly string[]): Actor {
  if (adminUserIds.length === 0 || !adminUserIds.includes(actor.id)) return actor;
  const roles = [...actor.roles];
  for (const role of ADMIN_ROLES) if (!roles.includes(role)) roles.push(role);
  return { ...actor, roles, dataScope: "all" };
}

/** 表格里改状态/责任人，等同于做分派与判定，需要质量侧角色。 */
const TABLE_EDIT_ROLES: readonly Role[] = ["quality_engineer", "quality_manager", "qms_admin", "department_owner"];

export function canEditTableCells(actor: Actor): boolean {
  return actor.roles.some((role) => TABLE_EDIT_ROLES.includes(role));
}

export function resolveDataScope(actor: Actor, requested?: DataScope): DataScope {  const scope = requested ?? actor.dataScope;
  const rank: Record<DataScope, number> = { self: 0, department: 1, all: 2 };
  if (rank[scope] > rank[actor.dataScope]) {
    throw new PermissionError(`数据范围 ${scope} 超出当前用户的 ${actor.dataScope} 权限`);
  }
  if (scope === "department" && !actor.departmentId) {
    throw new PermissionError("department 数据范围需要用户部门信息");
  }
  return scope;
}

/**
 * qms_admin may operate every action for administration, but the domain service
 * still requires the same classification, disposition and inspection evidence.
 */
export function assertActionPermission(
  actor: Actor,
  action: NcrActionType,
  record: NcrRecord,
): void {
  if (!hasActionRole(actor, action)) {
    throw new PermissionError(`角色无权执行 ${action}；需要 ${ACTION_ROLES[action].join(" 或 ")}`);
  }
  if (!canAccessRecord(actor, record)) {
    throw new PermissionError("当前用户的数据范围不包含该 NCR");
  }
}
