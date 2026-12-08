import { spawnSync } from "node:child_process";
import { existsSync, rmSync, statSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

/**
 * 把构建产物打成一个普通文件随包分发。
 *
 * 为什么需要这一步：托管部署会排除 build output 目录（`.next`），远端拿不到产物，
 * 只能自己重跑 next build——弱 CPU 上 15 个 worker 采集页面数据，60 秒启动窗口内跑不完。
 * 打包成 .tgz 后它就是普通文件，不会被排除，远端解压即用。
 *
 * 放在项目根、用普通文件名，不用隐藏目录：隐藏目录同样有被上传规则跳过的风险。
 * 排除 cache：那是本机增量构建缓存，对运行无用，占 43M / 63M。
 */
const root = fileURLToPath(new URL("..", import.meta.url));
const distDir = process.env.NEXT_DIST_DIR || ".next";
const outFile = path.join(root, "app-build.tgz");

process.chdir(root);

if (!existsSync(path.join(root, distDir, "BUILD_ID"))) {
  console.error(`[打包] 找不到 ${distDir}/BUILD_ID，先执行 next build。`);
  process.exit(1);
}

if (existsSync(outFile)) rmSync(outFile);

// 一律用相对路径调 tar：Windows 的 GNU tar 会把 `C:\...` 里的冒号当成远程主机语法。
// --owner/--group 归零：否则会把本机 Windows 的 uid/gid 写进包，Linux 上解压会报
// "Cannot change ownership ... Invalid argument"。
const packed = spawnSync(
  "tar",
  ["-czf", "app-build.tgz", "--exclude", `${distDir}/cache`, "--owner=0", "--group=0", "-C", ".", distDir],
  { cwd: root, stdio: "inherit" },
);

if (packed.error || packed.status !== 0) {
  console.error("[打包] tar 失败：", packed.error ?? `退出码 ${packed.status}`);
  process.exit(1);
}

const sizeMb = (statSync(outFile).size / 1024 / 1024).toFixed(1);
console.log(`[打包] ${path.relative(root, outFile)}  ${sizeMb} MB（已排除 ${distDir}/cache）`);
