/**
 * 进程内同步调度。
 *
 * 为什么不用 Windows 计划任务（三种都试过，都不合适）：
 *   1. 直接跑 node.exe —— 交互式会话每 10 分钟闪一次黑窗；Windows Terminal 会抢控制台，
 *      Node 的 windowsHide 压不住。
 *   2. 用 wscript 包一层 —— wscript.exe 在本机安全策略的黑名单里，任务注册被拦。
 *   3. 改成「不管用户是否登录都运行」(S4U) —— 需要管理员权限，当前账号注册被拒(0x80070005)。
 *
 * 挂在自己进程里反而最稳：服务活着就同步，进程重启自动恢复，不依赖 node 路径、不闪窗、
 * 不改系统配置。代价是必须由 start.mjs 启动（npm start / 总启动器 / 守护都是它）。
 *
 * 同步接口是幂等的（content_hash 相同不写库、不加版本），所以重启后重复触发没有副作用。
 */
import fs from "node:fs";
import path from "node:path";
import http from "node:http";

const LOG_MAX = 2 * 1024 * 1024;
const LOG_KEEP = 1024 * 1024;

/** 需要给服务端时间预算的 scope：11 张表整轮塞不进一次请求，跑到 45 秒就先收工。 */
const BUDGETED = new Set(["tables", "all"]);

export function startSyncScheduler({ root, port, tasks = [] }) {
  const logFile = path.join(root, "data", "sync-cron.log");

  const log = (line) => {
    try {
      fs.appendFileSync(logFile, `[${new Date().toLocaleString("zh-CN", { hour12: false })}] ${line}\n`);
      if (fs.statSync(logFile).size > LOG_MAX) {
        const buf = fs.readFileSync(logFile);
        fs.writeFileSync(logFile, buf.subarray(buf.length - LOG_KEEP));
      }
    } catch {
      /* 日志写不进去不影响同步 */
    }
  };

  const readSecret = () => {
    try {
      return JSON.parse(fs.readFileSync(path.join(root, "runtime.local.json"), "utf8")).cron_secret || "";
    } catch {
      return "";
    }
  };

  const runOnce = (scope, state) => {
    if (state.running) {
      log(`scope=${scope} 上一轮还在跑，跳过本轮`);
      return;
    }
    const secret = readSecret();
    if (!secret) {
      log(`scope=${scope} 跳过：runtime.local.json 缺 cron_secret`);
      return;
    }

    /**
     * 钉钉接口会偶发 DINGTALK_NETWORK_ERROR（实测 inspection 首跑就吃到一次 502，
     * 手动重跑立刻成功）。不重试的话要白等一个周期，所以失败后 60 秒补一次，
     * 每个周期最多补一次，避免网络长期不通时变成高频重试。
     */
    const scheduleRetry = () => {
      if (state.retried) return;
      state.retried = true;
      log(`scope=${scope} 60 秒后重试一次`);
      const t = setTimeout(() => runOnce(scope, state), 60_000);
      if (typeof t.unref === "function") t.unref();
    };

    state.running = true;
    const started = Date.now();
    const body = { mode: "incremental", scope };
    if (BUDGETED.has(scope)) body.timeBudgetMs = 45_000;
    const payload = Buffer.from(JSON.stringify(body), "utf8");

    const req = http.request(
      {
        host: "127.0.0.1",
        port,
        path: "/api/jobs/sync-aitable",
        method: "POST",
        headers: {
          "content-type": "application/json",
          "content-length": payload.length,
          "x-cron-secret": secret,
        },
        timeout: 120_000,
      },
      (res) => {
        const chunks = [];
        res.on("data", (c) => chunks.push(c));
        res.on("end", () => {
          state.running = false;
          const text = Buffer.concat(chunks).toString("utf8");
          const ms = Date.now() - started;
          if (res.statusCode !== 200) {
            log(`scope=${scope} 失败 HTTP ${res.statusCode} ${text.slice(0, 240)}`);
            scheduleRetry();
            return;
          }
          state.retried = false;
          try {
            const v = (JSON.parse(text).data || {})[scope] || {};
            const tail = Array.isArray(v.remaining) && v.remaining.length
              ? `；表镜像剩余 ${v.remaining.length} 张待下轮`
              : "";
            log(
              `scope=${scope} ok ${ms}ms read=${v.read ?? "-"} 新增=${v.inserted ?? "-"} 更新=${v.updated ?? "-"} 未变=${v.unchanged ?? "-"}${tail}`,
            );
          } catch {
            log(`scope=${scope} ok ${ms}ms（响应无法解析）`);
          }
        });
      },
    );
    req.on("timeout", () => req.destroy(new Error("超时 120s")));
    req.on("error", (e) => {
      state.running = false;
      log(`scope=${scope} 异常：${e.message}`);
      scheduleRetry();
    });
    req.write(payload);
    req.end();
  };

  const handles = [];
  for (const t of tasks) {
    const scope = String(t.scope || "ncr").trim();
    const intervalMs = Number(t.intervalMs || 600_000);
    const firstDelayMs = Number(t.firstDelayMs || 90_000);
    const state = { running: false };

    const first = setTimeout(() => runOnce(scope, state), firstDelayMs);
    const timer = setInterval(() => runOnce(scope, state), intervalMs);
    // 不挡住进程退出
    if (typeof first.unref === "function") first.unref();
    if (typeof timer.unref === "function") timer.unref();

    log(
      `调度器启动 scope=${scope}：${Math.round(firstDelayMs / 1000)}s 后首跑，之后每 ${Math.round(intervalMs / 60_000)} 分钟一次，端口 ${port}`,
    );

    handles.push(() => {
      clearTimeout(first);
      clearInterval(timer);
    });
  }
  return () => handles.forEach((fn) => fn());
}
