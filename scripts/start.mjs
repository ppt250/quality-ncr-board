import { spawn, spawnSync } from "node:child_process";
import { existsSync, readFileSync, rmSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { startSyncScheduler } from "./sync-scheduler.mjs";

const root = fileURLToPath(new URL("..", import.meta.url));
const distDir = process.env.NEXT_DIST_DIR || ".next";
const buildDir = path.join(root, distDir);
const buildIdFile = path.join(buildDir, "BUILD_ID");
const serverDir = path.join(buildDir, "server");
const staticDir = path.join(buildDir, "static");
const artifactFile = path.join(root, "app-build.tgz");
const nextBin = path.join(root, "node_modules", "next", "dist", "bin", "next");

// HOSTNAME 常被平台预设为机器名（Docker/K8s/托管沙箱），Next 会拿它去解析并
// 报 getaddrinfo ENOTFOUND。强制绑定全网卡；PORT 沿用平台注入的值。
process.env.HOSTNAME = process.env.BIND_HOST || "0.0.0.0";
process.env.PORT ??= "3000";

// 启动期先校验运行模式：拼错直接退出，未配置则大声提醒（托管预览长期按 demo 跑，不能直接退出）。
const rawMode = (process.env.APP_MODE ?? "").trim();
const normalizedMode = rawMode.toLowerCase();
if (rawMode === "") {
  console.warn(
    "[启动] APP_MODE 未配置，按 demo 运行：内存数据、按请求头选择演示身份、不校验会话。生产部署必须显式设置 APP_MODE=production。",
  );
} else if (!["demo", "production", "dingtalk"].includes(normalizedMode)) {
  console.error(`[启动] APP_MODE=${rawMode} 无效：只能是 demo 或 production（历史写法 dingtalk 等价于 production）。`);
  process.exit(1);
} else if (normalizedMode === "dingtalk") {
  console.warn("[启动] APP_MODE=dingtalk 是历史写法，等价于 production；请改用 APP_MODE=production。");
}

if (!existsSync(nextBin)) {
  console.error(`[启动] 找不到 next：${nextBin}。请先安装依赖（npm ci）。`);
  process.exit(1);
}

/**
 * 「可用产物」必须三件齐全：BUILD_ID、server、static。
 * 只看 BUILD_ID 会踩坑：托管环境里可能残留一份被上传规则截断的 .next
 * （BUILD_ID 在、server 在，但 static 丢了），next start 会直接报
 * ENOENT scandir '.next/static' 起不来。缺任何一件都当不可用，改走制品还原。
 */
function missingBuildParts() {
  const missing = [];
  if (!existsSync(buildIdFile)) missing.push("BUILD_ID");
  if (!existsSync(serverDir)) missing.push("server");
  if (!existsSync(staticDir)) missing.push("static");
  return missing;
}

function hasUsableBuild() {
  return missingBuildParts().length === 0;
}

function readBuildId() {
  return hasUsableBuild() ? readFileSync(buildIdFile, "utf8").trim() : null;
}

/** 制品里记录的 BUILD_ID；没有制品或读不出来时返回 null。 */
function readArtifactBuildId() {
  if (!existsSync(artifactFile)) return null;
  const result = spawnSync("tar", ["-xzOf", "app-build.tgz", `${distDir}/BUILD_ID`], {
    cwd: root,
    encoding: "utf8",
  });
  const id = result.status === 0 ? result.stdout.trim() : "";
  return id || null;
}

function unpackArtifact() {
  // 先清掉旧产物，避免上一版残留的 chunk 与新 manifest 混在一起。
  // 删不掉也不致命：next start 只按 manifest 取文件，覆盖解压同样能跑。
  try {
    rmSync(buildDir, { recursive: true, force: true });
  } catch {
    console.warn("[启动] 旧产物未能完全清除，按覆盖解压继续。");
  }

  const unpacked = spawnSync("tar", ["-xzf", "app-build.tgz", "--no-same-owner", "-C", "."], {
    cwd: root,
    stdio: "inherit",
  });
  if (unpacked.error) {
    console.error("[启动] 制品解压无法执行：", unpacked.error);
    process.exit(1);
  }
  // 不看退出码：跨文件系统解压时 tar 可能因属主、时间戳之类的警告返回 2，但文件已经就位。
  // 是否可用一律以「关键文件在不在」为准。
  if (!hasUsableBuild()) {
    console.error(
      `[启动] 制品解压后仍缺 ${missingBuildParts().join("、")}（tar 退出码 ${unpacked.status}），制品不完整。`,
    );
    process.exit(1);
  }
  console.warn(`[启动] 制品还原完成 BUILD_ID=${readBuildId()}`);
}

/**
 * 构建产物的来源，按优先级：
 *   1. 随包分发的 app-build.tgz —— 部署时 `.next` 会被排除，托管环境里的 `.next`
 *      可能是上次构建的残留，版本对不上就必须以制品为准，否则会跑旧代码
 *   2. 目录里已有的 .next（本地开发，或与制品同版本）
 *   3. 现场 next build（没有制品时的兜底，弱 CPU 上可能跑不进 60 秒窗口）
 */
function ensureBuild() {
  const localId = readBuildId();
  const artifactId = readArtifactBuildId();

  if (artifactId && artifactId !== localId) {
    console.warn(`[启动] 制品 BUILD_ID=${artifactId} 与目录内 ${localId ?? "无产物"} 不一致，按制品还原。`);
    unpackArtifact();
    return;
  }

  if (localId) {
    console.warn(`[启动] 使用目录内构建产物 BUILD_ID=${localId}`);
    return;
  }

  console.warn(`[启动] 既没有 ${distDir} 也没有 app-build.tgz，现场执行 next build。`);
}

/** 跑 next 子命令并等它结束；失败直接退出，不把坏状态带进下一步。 */
function runNext(args) {
  return new Promise((resolve) => {
    const child = spawn(process.execPath, [nextBin, ...args], {
      cwd: root,
      stdio: "inherit",
      env: process.env,
    });
    child.on("error", (error) => {
      console.error(`[启动] next ${args[0]} 无法执行：`, error);
      process.exit(1);
    });
    child.on("exit", (code) => {
      if (code === 0) {
        resolve();
        return;
      }
      console.error(`[启动] next ${args[0]} 失败，退出码 ${code}。`);
      process.exit(code ?? 1);
    });
  });
}

ensureBuild();
if (!hasUsableBuild()) await runNext(["build"]);

/**
 * 定时同步只挂在 production：demo 下同步接口直接 403，跑它只会刷错误日志。
 *
 * 这段是 2026-11-26 补的。此前同步完全靠托管平台的调度器按点调
 * /api/jobs/sync-aitable；迁到内网本机后调度器不存在，从 11-18 16:03 起
 * 一次都没跑过，钉钉里新提的 96 条不良单全没进库（见 data/sync-cron.log）。
 */
/**
 * 同步范围由 runtime.local.json 的 sync_scopes 决定。
 *
 * 2026-11-28 起本项目收窄为「只做不良单」：数据表只保留质量不良情况统计（TBL_MAIN），
 * 5 张检验表和 11 张表镜像不再同步——不配 sync_scopes 时才退回原来的三档，
 * 老配置不改也能跑，改一行配置就能定点关掉某一档。
 */
const TASK_SPECS = [
  // 不良单：车间/检验提报的核心，10 分钟一轮，单轮约 8 秒
  { scope: "ncr", intervalMs: 10 * 60_000, firstDelayMs: 90_000 },
  // 5 张检验表：半小时一轮，首跑错开避开 ncr
  { scope: "inspection", intervalMs: 30 * 60_000, firstDelayMs: 150_000 },
  // 11 张表镜像：半小时一轮，单轮 45 秒预算，跑不完的进 remaining 下轮续
  { scope: "tables", intervalMs: 30 * 60_000, firstDelayMs: 240_000 },
];

function resolveSyncScopes() {
  const all = TASK_SPECS.map((t) => t.scope);
  try {
    const raw = JSON.parse(readFileSync(path.join(root, "runtime.local.json"), "utf8"));
    if (Array.isArray(raw.sync_scopes)) {
      const picked = raw.sync_scopes.map((s) => String(s).trim()).filter((s) => all.includes(s));
      // 全部拼错时不要静默变成「什么都不同步」，宁可退回默认并留一条日志
      if (picked.length) return picked;
      console.warn(`[调度] runtime.local.json 的 sync_scopes 没有合法值（只能是 ${all.join("/")}），按默认三档跑`);
    }
  } catch {
    /* 读不到配置就用默认三档 */
  }
  return all;
}

if (normalizedMode === "production") {
  const scopes = resolveSyncScopes();
  startSyncScheduler({
    root,
    port: Number(process.env.PORT || 3000),
    tasks: TASK_SPECS.filter((t) => scopes.includes(t.scope)),
  });
  if (scopes.length < TASK_SPECS.length) {
    console.warn(`[调度] 按 sync_scopes 只启用：${scopes.join("、")}`);
  }
}

await runNext(["start", "--hostname", process.env.HOSTNAME, "--port", process.env.PORT]);
