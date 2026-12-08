import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { mkdtempSync, readdirSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describeStorage, journalMode, quarantineStorageFiles, resetStorageCache, resolveStorage } from "../server/repositories/database-path";
import { openDatabase } from "../server/repositories/sqlite";
import { recoverStorage } from "../server/runtime";

/**
 * 线上真实故障：托管卷上的库文件报 "database disk image is malformed"，
 * 所有读库接口一起 500。可重建的是镜像，不可丢的是「为什么坏」——
 * 所以恢复动作只改名、不删除，并把空库和表结构当场建好，让应用立刻能服务。
 */

let root: string;
const saved: Record<string, string | undefined> = {};

beforeEach(() => {
  root = mkdtempSync(join(tmpdir(), "qms-recovery-"));
  for (const key of ["SQLITE_PATH", "APP_MODE", "QMS_SQLITE_JOURNAL"]) {
    saved[key] = process.env[key];
    delete process.env[key];
  }
  resetStorageCache();
});

afterEach(() => {
  for (const key of ["SQLITE_PATH", "APP_MODE", "QMS_SQLITE_JOURNAL"]) {
    const value = saved[key];
    if (value === undefined) delete process.env[key];
    else process.env[key] = value;
  }
  resetStorageCache();
  rmSync(root, { recursive: true, force: true });
});

describe("库文件恢复", () => {
  it("坏文件改名另存，重建后立刻可用且表结构齐备", () => {
    const target = join(root, "qms.sqlite");
    writeFileSync(target, "QMS-不是-sqlite".repeat(200));
    process.env.APP_MODE = "production";
    process.env.SQLITE_PATH = target;
    resetStorageCache();

    recoverStorage();

    // 坏文件一定被搬到一边留证：可能由「首次解析」顺带完成，也可能由恢复接口完成，
    // 但对用户可见的结果只有一条——坏文件改名，好库重建。
    const quarantined = readdirSync(root).filter((name) => name.includes(".corrupt-"));
    expect(quarantined).toHaveLength(1);

    const status = describeStorage();
    expect(status.usable).toBe(true);
    expect(status.integrity).toBe("ok");
    expect(status.tables ?? 0).toBeGreaterThan(5);
  });

  it("演示模式拒绝恢复：没有库文件可动", () => {
    process.env.APP_MODE = "demo";
    resetStorageCache();
    expect(() => recoverStorage()).toThrow(/演示模式/);
  });

  it("没有坏文件时改名清单为空，不误伤正常库", () => {
    const target = join(root, "qms.sqlite");
    process.env.SQLITE_PATH = target;
    resetStorageCache();
    // 先建一个正常库
    openDatabase(target).close();

    const quarantined = quarantineStorageFiles();
    expect(quarantined.aside).toEqual([]);
    expect(readdirSync(root).some((name) => name.includes(".corrupt-"))).toBe(false);
    expect(resolveStorage().activePath).toBe(target);
  });
});

describe("日志模式", () => {
  it("默认 DELETE，可用环境变量换回 WAL", () => {
    expect(journalMode()).toBe("DELETE");
    process.env.QMS_SQLITE_JOURNAL = "wal";
    expect(journalMode()).toBe("WAL");
    process.env.QMS_SQLITE_JOURNAL = "乱写";
    expect(journalMode()).toBe("DELETE");
  });
});
