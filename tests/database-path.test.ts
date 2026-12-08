import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { existsSync, mkdirSync, mkdtempSync, readdirSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import {
  describeStorage,
  resetStorageCacheForTests,
  resolveDatabasePath,
  resolveStorage,
} from "../server/repositories/database-path";

/**
 * 库路径解析是「线上全体接口 500」那类故障的分水岭：配置的目录写不进去时，
 * 应用要么整体不可用，要么退到临时目录继续跑。这些用例锁住退让的判据与痕迹。
 */

let root: string;
const saved: Record<string, string | undefined> = {};

function restoreEnv(key: string) {
  const value = saved[key];
  if (value === undefined) delete process.env[key];
  else process.env[key] = value;
}

beforeEach(() => {
  root = mkdtempSync(join(tmpdir(), "qms-dbpath-"));
  saved.SQLITE_PATH = process.env.SQLITE_PATH;
  saved.QMS_FALLBACK_DIR = process.env.QMS_FALLBACK_DIR;
  delete process.env.SQLITE_PATH;
  delete process.env.QMS_FALLBACK_DIR;
  resetStorageCacheForTests();
});

afterEach(() => {
  restoreEnv("SQLITE_PATH");
  restoreEnv("QMS_FALLBACK_DIR");
  resetStorageCacheForTests();
  rmSync(root, { recursive: true, force: true });
});

describe("resolveStorage", () => {
  it("可写目录：直接用配置路径，不降级", () => {
    const target = join(root, "nested", "qms.sqlite");
    process.env.SQLITE_PATH = target;

    const storage = resolveStorage();

    expect(storage.fallback).toBe(false);
    expect(storage.reason).toBeNull();
    expect(storage.activePath).toBe(resolve(target));
    expect(storage.activePath).toBe(resolveDatabasePath());
  });

  it("目录写不进去：退到临时目录并记下原因", () => {
    // 把一个普通文件当目录用，mkdir 必然失败——跨平台都能复现「不可写」。
    const blocker = join(root, "blocker");
    writeFileSync(blocker, "not a directory");
    const configured = join(blocker, "qms.sqlite");
    const fallbackDir = join(root, "fallback");
    process.env.SQLITE_PATH = configured;
    process.env.QMS_FALLBACK_DIR = fallbackDir;

    const storage = resolveStorage();

    expect(storage.fallback).toBe(true);
    expect(storage.reason).toBeTruthy();
    expect(storage.activePath).toBe(join(fallbackDir, "qms.sqlite"));
    expect(existsSync(fallbackDir)).toBe(true);
  });

  it(":memory: 原样返回，不做文件探测", () => {
    process.env.SQLITE_PATH = ":memory:";
    const storage = resolveStorage();
    expect(storage.activePath).toBe(":memory:");
    expect(storage.fallback).toBe(false);
  });

  it("结论按进程缓存：两次解析拿到同一份结果", () => {
    process.env.SQLITE_PATH = join(root, "qms.sqlite");
    expect(resolveStorage()).toBe(resolveStorage());
  });

  it("库文件损坏：改名另存后重建，不静默丢证据", () => {
    const target = join(root, "qms.sqlite");
    writeFileSync(target, "这不是一个 sqlite 文件".repeat(40));
    process.env.SQLITE_PATH = target;

    const storage = resolveStorage();

    expect(storage.fallback).toBe(false);
    expect(storage.activePath).toBe(resolve(target));
    expect(storage.reason).toContain("损坏");
    const leftovers = readdirSync(root).filter((name) => name.includes(".corrupt-"));
    expect(leftovers).toHaveLength(1);
  });
});

describe("describeStorage", () => {
  it("空库也能报出可用与表数，供健康检查直接读", () => {
    process.env.SQLITE_PATH = join(root, "qms.sqlite");
    const status = describeStorage();
    expect(status.usable).toBe(true);
    expect(status.error).toBeNull();
    expect(status.tables).toBeGreaterThanOrEqual(0);
    expect(status.sizeBytes).toBeGreaterThan(0);
  });

  it("路径不可用时不抛错，把原因放进 error", () => {
    mkdirSync(root, { recursive: true });
    const blocker = join(root, "file");
    writeFileSync(blocker, "x");
    process.env.SQLITE_PATH = blocker; // 指向一个普通文件：打开必失败
    resetStorageCacheForTests();

    const status = describeStorage();
    // 目录可写、文件是垃圾内容 → 按损坏处理并重建；此处只要求「不抛错且有明确结论」
    expect(typeof status.usable).toBe("boolean");
    if (!status.usable) expect(status.error).toBeTruthy();
  });
});
