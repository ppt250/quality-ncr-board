import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";
import {
  readAdminUserIds,
  readConfiguredBaseUrl,
  readRuntimeFileConfig,
  RUNTIME_CONFIG_FILENAME,
  resetRuntimeFileConfigCache,
} from "../server/runtime-config";

const dirs: string[] = [];

function configDir(content: Record<string, unknown> | string): string {
  const dir = mkdtempSync(path.join(tmpdir(), "qms-runtime-config-"));
  dirs.push(dir);
  const body = typeof content === "string" ? content : JSON.stringify(content);
  writeFileSync(path.join(dir, RUNTIME_CONFIG_FILENAME), body, "utf8");
  resetRuntimeFileConfigCache();
  return dir;
}

afterEach(() => {
  for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true });
  resetRuntimeFileConfigCache();
  vi.unstubAllEnvs();
});

describe("部署态配置读取", () => {
  it("读到 app_base_url 与数组写法的 admin_user_ids", () => {
    const dir = configDir({
      app_base_url: "https://qms.example.com/?sharecode=abc",
      admin_user_ids: ["u1", " u2 ", ""],
    });
    // 配置目录由 QMS_CONFIG_DIR 决定，先对齐到临时目录再读。
    vi.stubEnv("QMS_CONFIG_DIR", dir);
    resetRuntimeFileConfigCache();
    expect(readConfiguredBaseUrl({})).toBe("https://qms.example.com/?sharecode=abc");
    expect(readAdminUserIds({})).toEqual(["u1", "u2"]);
  });

  it("admin_user_ids 也接受逗号或空白分隔的字符串", () => {
    const dir = configDir({ admin_user_ids: "u1, u2\n u3;u4" });
    vi.stubEnv("QMS_CONFIG_DIR", dir);
    resetRuntimeFileConfigCache();
    expect(readAdminUserIds({})).toEqual(["u1", "u2", "u3", "u4"]);
  });

  it("类型写错时按空处理，不会把整份配置读崩", () => {
    const dir = configDir({ admin_user_ids: { u1: true }, app_base_url: 123 });
    vi.stubEnv("QMS_CONFIG_DIR", dir);
    resetRuntimeFileConfigCache();
    expect(readAdminUserIds({})).toEqual([]);
    expect(readConfiguredBaseUrl({})).toBeUndefined();
    expect(readRuntimeFileConfig(dir)).toEqual({ appBaseUrl: undefined, adminUserIds: [] });
  });

  it("文件损坏时回退为空配置并告警，不抛异常", () => {
    const dir = configDir("{ 这不是 JSON");
    const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
    expect(readRuntimeFileConfig(dir)).toEqual({});
    expect(warn).toHaveBeenCalled();
  });

  it("环境变量优先于文件", () => {
    const dir = configDir({ app_base_url: "https://file.example.com", admin_user_ids: ["from-file"] });
    vi.stubEnv("QMS_CONFIG_DIR", dir);
    resetRuntimeFileConfigCache();
    expect(readConfiguredBaseUrl({ APP_BASE_URL: "https://env.example.com" })).toBe("https://env.example.com");
    expect(readAdminUserIds({ QMS_ADMIN_USER_IDS: "env-a,env-b" })).toEqual(["env-a", "env-b"]);
  });
});
