#!/usr/bin/env node
/**
 * 一键验收取证：typecheck → 单测 → 依赖审计。
 *
 * 目的不是「跑个脚本」，而是让完成判据可检查：每项都打印命令、耗时与结论，
 * 任一失败即退出码非 0。没有实跑输出的「做完了」不算完成（见 AGENTS.md）。
 *
 * 约定：
 * - 默认不允许跳过；要跳过必须显式给 --allow-skip（否则退出码 1），
 *   避免 CI 里「全部跳过」被读成「全部通过」。
 * - 跑通但结果解析不出来时标 ⚠️ 而不是 ✅：解析失败本身就是要看见的信号。
 */
import { spawn } from "node:child_process";
import { existsSync } from "node:fs";

const STEP_TIMEOUT_MS = Number(process.env.VERIFY_TIMEOUT_MS ?? 300_000);

const STEPS = [
  {
    key: "typecheck",
    label: "类型检查",
    command: "npx",
    args: ["tsc", "--noEmit"],
    summarize: (output) => (output.trim() === "" ? "无类型错误" : ""),
  },
  {
    key: "test",
    label: "单元测试",
    command: "npx",
    args: ["vitest", "run"],
    summarize: (output) => {
      const clean = output.replace(/\x1b\[[0-9;]*m/g, "");
      const files = clean.match(/Test Files\s+(\d+) (failed|passed|skipped)/g);
      const tests = clean.match(/Tests\s+(\d+) (failed|passed|skipped)/g);
      if (!files || !tests) return "";
      const parts = [tests[0].replace(/\s+/g, " "), files[0].replace(/\s+/g, " ")];
      const failed = Number(tests[0].match(/Tests\s+(\d+) failed/)?.[1] ?? 0);
      const failedFiles = Number(files[0].match(/Test Files\s+(\d+) failed/)?.[1] ?? 0);
      const bad = failed + failedFiles > 0;
      return `${parts.join(" ｜ ")}${bad ? `  ← 失败 ${failed} 项` : "  全部通过"}`;
    },
  },
  {
    key: "audit",
    label: "依赖审计",
    command: "npm",
    args: ["audit", "--omit=dev"],
    summarize: (output) => {
      if (/found 0 vulnerabilities/.test(output)) return "0 个已知漏洞（生产依赖）";
      const match = output.match(/found (\d+) vulnerabilities?/);
      return match ? `${match[1]} 个已知漏洞（生产依赖）` : "";
    },
  },
];

const argv = process.argv.slice(2);
const SKIP = new Set(argv.filter((item) => item.startsWith("--skip-")));
const ALLOW_SKIP = argv.includes("--allow-skip");

function run(command, args) {
  return new Promise((resolve) => {
    const started = Date.now();
    const child = spawn(command, args, { stdio: ["ignore", "pipe", "pipe"], shell: process.platform === "win32" });
    let stdout = "";
    let stderr = "";
    let settled = false;
    const finish = (code, extra = "") => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      resolve({ code, stdout, stderr: stderr + extra, ms: Date.now() - started });
    };
    const timer = setTimeout(() => {
      child.kill();
      finish(124, `\n[超时] ${command} ${args.join(" ")} 超过 ${STEP_TIMEOUT_MS}ms 未结束`);
    }, STEP_TIMEOUT_MS);
    child.stdout.on("data", (chunk) => (stdout += chunk));
    child.stderr.on("data", (chunk) => (stderr += chunk));
    child.on("error", (error) => finish(1, `\n[无法执行] ${command}: ${error.message}`));
    child.on("close", (code) => finish(code ?? 1));
  });
}

function pad(text, width) {
  const visible = [...text].reduce((sum, ch) => sum + (/[\u4e00-\u9fa5]/.test(ch) ? 2 : 1), 0);
  return text + " ".repeat(Math.max(0, width - visible));
}

if (!existsSync("package.json")) {
  console.error("请在项目根目录运行：npm run verify");
  process.exit(2);
}

const results = [];
for (const step of STEPS) {
  if (SKIP.has(`--skip-${step.key}`)) {
    results.push({ ...step, state: "SKIPPED", detail: "按要求跳过（--allow-skip 才允许）", ms: 0 });
    continue;
  }
  process.stdout.write(`… ${step.label}\n`);
  const outcome = await run(step.command, step.args);
  const output = outcome.stdout + outcome.stderr;
  if (outcome.code !== 0) {
    results.push({
      ...step,
      state: "FAIL",
      detail: `${step.command} ${step.args.join(" ")} 退出码 ${outcome.code}`,
      ms: outcome.ms,
      output: output.trim().split("\n").slice(-25).join("\n"),
    });
    continue;
  }
  const detail = step.summarize(output);
  results.push({
    ...step,
    state: detail === "" ? "WARN" : "PASS",
    detail: detail === "" ? "退出码 0，但结果解析失败（需人工确认）" : detail,
    ms: outcome.ms,
    output: detail === "" ? output.trim().split("\n").slice(-15).join("\n") : undefined,
  });
}

const stamp = new Date().toLocaleString("zh-CN", { hour12: false });
const ICON = { PASS: "✅", FAIL: "❌", WARN: "⚠️", SKIPPED: "⚠️" };
console.log(`\n质量不良提报 · 验收取证  ${stamp}\n${"─".repeat(64)}`);
for (const item of results) {
  console.log(`${ICON[item.state]} ${pad(item.label, 10)} ${pad(item.detail, 40)} ${(item.ms / 1000).toFixed(1)}s`);
}
const failed = results.filter((item) => item.state === "FAIL");
const passed = results.filter((item) => item.state === "PASS");
const warn = results.filter((item) => item.state === "WARN");
const skipped = results.filter((item) => item.state === "SKIPPED");
console.log("─".repeat(64));
console.log(`结果：${passed.length} 通过 / ${failed.length} 失败 / ${warn.length} 待确认 / ${skipped.length} 跳过`);

for (const item of [...failed, ...warn]) {
  if (item.output) console.log(`\n【${item.label}】${item.command} ${item.args.join(" ")}\n${item.output}`);
}

if (failed.length) {
  console.log("\n→ 有失败项：不得报告完成，也不得在交付说明里写成「通过」。");
  process.exit(1);
}
if (skipped.length && !ALLOW_SKIP) {
  console.log("\n→ 有跳过的检查。交付说明必须写明原因，或在允许跳过时加 --allow-skip。");
  process.exit(1);
}
