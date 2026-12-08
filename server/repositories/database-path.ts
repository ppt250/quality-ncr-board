import { copyFileSync, existsSync, mkdirSync, renameSync, rmSync, statSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { basename, dirname, join, resolve } from "node:path";
import { DatabaseSync } from "node:sqlite";

/**
 * 数据库落盘位置的决定权集中在这里。
 *
 * 为什么需要一层解析：托管环境（WorkBuddy Sites 之类的沙箱）只保证「代码目录可读」，
 * 不保证可写——把 SQLite 文件放在项目里，`PRAGMA journal_mode=WAL` 一执行就抛
 * "attempt to write a readonly database"，于是所有读库的接口一起 500，而 /api/health
 * 因为没有碰库仍然是 ok，现象很像「代码坏了」，实际是环境放不放行写入。
 *
 * 规则：优先用配置的路径；那里写不进去就退到临时目录，并尽量把已有数据文件复制过去，
 * 让应用照常可用（数据新鲜度靠定时同步补，不靠这份文件本身）。退让的原因会记在
 * describeStorage() 里，由 /api/health 暴露，避免再次出现「只知道 500、不知道为什么」。
 */

export const DEFAULT_DATABASE_PATH = "data/quality-ncr.sqlite";
/** 临时库目录：优先 QMS_FALLBACK_DIR，否则系统临时目录下的固定子目录。 */
const FALLBACK_DIR_NAME = "quality-ncr-board";

export interface StorageResolution {
  /** 配置里写的原始值（未展开成绝对路径）。 */
  configuredPath: string;
  /** 实际使用的路径，绝对路径；`:memory:` 原样返回。 */
  activePath: string;
  /** 是否退到了临时目录。 */
  fallback: boolean;
  /** 退让原因；没退让时为 null。 */
  reason: string | null;
  /** 是否把配置路径上的数据文件复制了过来。 */
  copied: boolean;
}

export interface StorageStatus extends StorageResolution {
  /** 能不能读写这个库（连得上且能建表）。 */
  usable: boolean;
  /** 探测失败的原因；可用时为 null。 */
  error: string | null;
  /** sqlite_master 里的表数量；探测失败为 null。 */
  tables: number | null;
  /** 库文件大小（字节）；不存在为 null。 */
  sizeBytes: number | null;
  /** PRAGMA quick_check 的结论；正常是 "ok"，损坏时会给出原因。 */
  integrity: string | null;
}

let cached: StorageResolution | null = null;

function reasonOf(error: unknown): string {
  if (error instanceof Error) {
    const code = (error as { code?: unknown }).code;
    return typeof code === "string" ? `${code}: ${error.message}` : error.message;
  }
  return String(error);
}

/** 目录能不能创建并能写入：只有真的写一个探针文件才算数。 */
function writableDirectory(directory: string): string | null {
  try {
    mkdirSync(directory, { recursive: true });
  } catch (error) {
    return `目录无法创建（${reasonOf(error)}）`;
  }
  const probe = join(directory, `.write-probe-${process.pid}-${Date.now()}`);
  try {
    writeFileSync(probe, "ok");
    return null;
  } catch (error) {
    return `目录不可写（${reasonOf(error)}）`;
  } finally {
    try {
      rmSync(probe, { force: true });
    } catch {
      // 探针删不掉不影响判断，忽略。
    }
  }
}

/**
 * 用真库探一次读写。只看文件存在与否不够：文件可能是只读挂载进来的，
 * 打开能成功，写 WAL 才报错——所以这里真的建一张表再删掉。
 */
function probeDatabase(file: string): string | null {
  let db: DatabaseSync | null = null;
  try {
    db = new DatabaseSync(file);
    db.exec(`PRAGMA busy_timeout = 3000; PRAGMA journal_mode = ${journalMode()};`);
    db.exec("CREATE TABLE IF NOT EXISTS _storage_probe (id INTEGER PRIMARY KEY); DROP TABLE IF EXISTS _storage_probe;");
    return null;
  } catch (error) {
    return reasonOf(error);
  } finally {
    try {
      db?.close();
    } catch {
      // 关不掉也不算失败。
    }
  }
}

/**
 * 日志模式。默认 DELETE（回滚日志），不是 WAL。
 *
 * 原因写在托管环境里踩出来的坑上：库文件落在 /workspace 这种挂载卷上，
 * WAL 需要配套的 `-shm` 共享内存文件始终一致，挂载卷/被平台中断的请求很容易让
 * 主库与 `-wal`/`-shm` 三件套对不上，最终表现是 "database disk image is malformed"，
 * 所有读库接口一起 500。DELETE 模式只有「主库 + 一个临时日志」，少一个需要同步的文件。
 * 熟悉的环境（本机开发）可以用 QMS_SQLITE_JOURNAL=wal 换回 WAL。
 */
export function journalMode(): "DELETE" | "WAL" | "TRUNCATE" | "MEMORY" {
  const raw = (process.env.QMS_SQLITE_JOURNAL ?? "").trim().toUpperCase();
  return raw === "WAL" || raw === "TRUNCATE" || raw === "MEMORY" ? raw : "DELETE";
}

function fallbackDirectory(): string {
  const configured = (process.env.QMS_FALLBACK_DIR ?? "").trim();
  return configured ? resolve(configured) : join(tmpdir(), FALLBACK_DIR_NAME);
}

/** 库文件本身坏了（上传被截断、磁盘半写），和「没权限」是两回事：前者换文件就能好。 */
function isCorruption(reason: string): boolean {
  return /malformed|not a database|corrupt|disk image/i.test(reason);
}

/**
 * 解析出真正要用的库路径。结果按进程缓存：路径不会中途变化，
 * 而每次调用都去探测会反复写探针文件。
 */
export function resolveDatabasePath(): string {
  return resolveStorage().activePath;
}

export function resolveStorage(): StorageResolution {
  if (cached) return cached;

  const configuredPath = (process.env.SQLITE_PATH ?? "").trim() || DEFAULT_DATABASE_PATH;
  if (configuredPath === ":memory:") {
    cached = { configuredPath, activePath: configuredPath, fallback: false, reason: null, copied: false };
    return cached;
  }

  const absolute = resolve(configuredPath);
  const directory = dirname(absolute);
  const directoryProblem = writableDirectory(directory);
  let databaseProblem = directoryProblem ?? probeDatabase(absolute);
  if (!databaseProblem) {
    cached = { configuredPath, activePath: absolute, fallback: false, reason: null, copied: false };
    return cached;
  }

  /**
   * 库文件损坏时留证据再重来：改名另存，绝不当场删。
   * 真相在钉钉多维表格里，本地这份只是镜像，重建后跑一次同步就能补回来；
   * 而损坏的文件留在原地，等于让整个应用永久 500。
   */
  if (!directoryProblem && isCorruption(databaseProblem) && existsSync(absolute)) {
    try {
      const aside = `${absolute}.corrupt-${Date.now()}`;
      renameSync(absolute, aside);
      databaseProblem = probeDatabase(absolute);
      if (!databaseProblem) {
        console.warn(`[存储] 库文件损坏，已另存为 ${basename(aside)} 并重建空库；数据需重新同步。`);
        cached = {
          configuredPath,
          activePath: absolute,
          fallback: false,
          reason: `原库文件损坏，已另存为 ${basename(aside)} 并重建空库；数据需重新同步`,
          copied: false,
        };
        return cached;
      }
    } catch {
      // 改名也失败（只读挂载等），交给下面的降级逻辑。
    }
  }

  const targetDirectory = fallbackDirectory();
  const targetProblem = writableDirectory(targetDirectory);
  if (targetProblem) {
    // 连临时目录都写不了：保持原配置，让 openDatabase 抛出原始错误，
    // 而不是把应用指向一个同样写不进去的地方，把真实原因藏在两层降级后面。
    cached = {
      configuredPath,
      activePath: absolute,
      fallback: false,
      reason: `${databaseProblem}；备份目录也不可用：${targetProblem}`,
      copied: false,
    };
    return cached;
  }

  const target = join(targetDirectory, basename(absolute));
  let copied = false;
  if (!existsSync(target) && existsSync(absolute)) {
    try {
      copyFileSync(absolute, target);
      copied = true;
    } catch {
      // 复制失败就当新库从空开始：表结构会在建库时补齐，数据靠同步补。
      copied = false;
    }
  }

  cached = {
    configuredPath,
    activePath: target,
    fallback: true,
    reason: databaseProblem,
    copied,
  };
  return cached;
}

/** 一次只读的结构体检。quick_check 比 integrity_check 便宜得多，足以发现「文件对不上」。 */
function inspect(file: string): { integrity: string | null; error: string | null; tables: number | null } {
  let db: DatabaseSync | null = null;
  try {
    db = new DatabaseSync(file);
    db.exec("PRAGMA busy_timeout = 3000;");
    const row = db.prepare("SELECT COUNT(*) AS total FROM sqlite_master WHERE type = 'table'").get() as
      | { total: number }
      | undefined;
    const check = db.prepare("PRAGMA quick_check(1)").get() as { quick_check?: string } | undefined;
    const integrity = check?.quick_check ?? "unknown";
    return {
      integrity,
      error: integrity === "ok" ? null : `quick_check: ${integrity}`,
      tables: Number(row?.total ?? 0),
    };
  } catch (caught) {
    return { integrity: "failed", error: reasonOf(caught), tables: null };
  } finally {
    try {
      db?.close();
    } catch {
      // 忽略。
    }
  }
}

/** 健康检查用：路径决策 + 当前库的真实可用性（每次都重新探测，不复用结论）。 */
export function describeStorage(): StorageStatus {
  const resolution = resolveStorage();
  if (resolution.activePath === ":memory:") {
    return { ...resolution, usable: true, error: null, tables: null, sizeBytes: null, integrity: null };
  }

  const checked = inspect(resolution.activePath);
  let sizeBytes: number | null = null;
  try {
    sizeBytes = statSync(resolution.activePath).size;
  } catch {
    sizeBytes = null;
  }

  return {
    ...resolution,
    usable: checked.error === null,
    error: checked.error,
    tables: checked.tables,
    sizeBytes,
    integrity: checked.integrity,
  };
}

/**
 * 把确认损坏的库文件（含 -wal / -shm）改名另存，一个字都不删。
 *
 * 数据真相在钉钉多维表格里，本地这份只是镜像，重建后跑一次同步就回来了；
 * 但「哪坏了」只有留下原件才查得清，所以只改名不删除。
 *
 * 自检一次再动手：库是好的就返回空清单。这个函数会被管理接口直接调用，
 * 不能因为误调就把一份好库搬走。
 */
export function quarantineStorageFiles(): { aside: string[]; failed: string[]; reason: string | null } {
  const { activePath } = resolveStorage();
  if (activePath === ":memory:") return { aside: [], failed: [], reason: null };
  const checked = inspect(activePath);
  if (!checked.error) return { aside: [], failed: [], reason: null };
  const stamp = Date.now();
  const aside: string[] = [];
  const failed: string[] = [];
  for (const suffix of ["", "-wal", "-shm"]) {
    const source = `${activePath}${suffix}`;
    if (!existsSync(source)) continue;
    const target = `${activePath}.corrupt-${stamp}${suffix}`;
    try {
      renameSync(source, target);
      aside.push(target);
    } catch {
      failed.push(source);
    }
  }
  return { aside, failed, reason: checked.error };
}

/** 清掉路径决策缓存：库文件被换掉之后必须重新解析。 */
export function resetStorageCache(): void {
  cached = null;
}

/** 仅测试用：清掉缓存，让环境变量的改动在下一次解析生效。 */
export function resetStorageCacheForTests(): void {
  resetStorageCache();
}
