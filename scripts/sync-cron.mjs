#!/usr/bin/env node
/**
 * 本机定时同步客户端。
 *
 * 为什么存在：同步入口 POST /api/jobs/sync-aitable 只接受外部调用，
 * 原来靠托管平台的调度器按点触发。迁到内网本机（127.0.0.1:3210）后没有调度器，
 * 于是从 2026-11-18 16:03 起一次都没跑过，钉钉里新提的不良单全没进库。
 * 这里补上「谁去叫它」这一环，由 Windows 计划任务每 10 分钟调一次。
 *
 * 用法：node scripts/sync-cron.mjs [ncr|inspection|tables|all]
 * 密钥从 runtime.local.json 读，不落在命令行参数里（避免出现在进程列表）。
 */
import fs from "node:fs";
import path from "node:path";
import http from "node:http";

const root = path.resolve(import.meta.dirname, "..");
const scope = (process.argv[2] || "ncr").trim();
const logFile = path.join(root, "data", "sync-cron.log");
const PORT = Number(process.env.QMS_PORT || 3210);

function stamp() {
  return new Date().toLocaleString("zh-CN", { hour12: false });
}

function log(line) {
  const text = `[${stamp()}] ${line}\n`;
  try {
    fs.appendFileSync(logFile, text);
    // 超过 2 MB 只保留后一半，避免日志无限长
    const st = fs.statSync(logFile);
    if (st.size > 2 * 1024 * 1024) {
      const buf = fs.readFileSync(logFile);
      fs.writeFileSync(logFile, buf.subarray(buf.length - 1024 * 1024));
    }
  } catch {
    /* 日志写不进去不影响同步本身 */
  }
}

function readSecret() {
  const p = path.join(root, "runtime.local.json");
  const cfg = JSON.parse(fs.readFileSync(p, "utf8"));
  return cfg.cron_secret || "";
}

function post(body, secret, timeoutMs) {
  return new Promise((resolve) => {
    const payload = Buffer.from(JSON.stringify(body), "utf8");
    const req = http.request(
      {
        host: "127.0.0.1",
        port: PORT,
        path: "/api/jobs/sync-aitable",
        method: "POST",
        headers: {
          "content-type": "application/json",
          "content-length": payload.length,
          "x-cron-secret": secret,
        },
        timeout: timeoutMs,
      },
      (res) => {
        const chunks = [];
        res.on("data", (c) => chunks.push(c));
        res.on("end", () => {
          resolve({ status: res.statusCode, body: Buffer.concat(chunks).toString("utf8") });
        });
      },
    );
    req.on("timeout", () => req.destroy(new Error("超时")));
    req.on("error", (e) => resolve({ status: 0, body: e.message }));
    req.write(payload);
    req.end();
  });
}

const main = async () => {
  const secret = readSecret();
  if (!secret) {
    log(`scope=${scope} 失败：runtime.local.json 缺 cron_secret`);
    process.exit(1);
  }

  const body = { mode: "incremental", scope };
  if (scope === "tables" || scope === "all") body.timeBudgetMs = 45_000;

  const started = Date.now();
  const r = await post(body, secret, 120_000);
  const ms = Date.now() - started;

  if (r.status !== 200) {
    log(`scope=${scope} 失败 HTTP ${r.status} ${r.body.slice(0, 300)}`);
    process.exit(1);
  }

  let summary = "";
  try {
    const j = JSON.parse(r.body);
    const d = j.data || {};
    const bits = [];
    for (const k of ["ncr", "inspection", "tables"]) {
      const v = d[k];
      if (!v) continue;
      bits.push(
        `${k}: read=${v.read ?? "-"} 新增=${v.inserted ?? "-"} 更新=${v.updated ?? "-"} 未变=${v.unchanged ?? "-"}`,
      );
      if (k === "tables" && Array.isArray(v.remaining) && v.remaining.length) {
        bits.push(`tables 剩余 ${v.remaining.length} 张待下轮`);
      }
    }
    summary = bits.join("；") || "无变更";
  } catch {
    summary = r.body.slice(0, 200);
  }
  log(`scope=${scope} ok ${ms}ms ${summary}`);
};

main().catch((e) => {
  log(`scope=${scope} 异常：${e instanceof Error ? e.message : String(e)}`);
  process.exit(1);
});
