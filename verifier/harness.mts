// 判分共享工具：起服/停服、端口等待、HTTP 客户端、数据库直读断言。
// 判分账里所有数字都在测试里当场产生；harness 只负责环境与原语。
import { spawn, type ChildProcess } from "node:child_process";
import net from "node:net";
import pg from "pg";

export const ROOT = process.cwd();
export const PORT = Number(process.env.VERIFIER_PORT || 8140);
export const BASE = `http://127.0.0.1:${PORT}`;

export const DB = "ticketkit";
export function adminConn(): pg.Client {
  return new pg.Client({
    host: "127.0.0.1", port: 5433, user: "postgres",
    password: "clawhunt123", database: "postgres", application_name: "verifier-admin"
  });
}
export function dbConn(): pg.Client {
  return new pg.Client({
    host: "127.0.0.1", port: 5433, user: "postgres",
    password: "clawhunt123", database: DB, application_name: "verifier-admin"
  });
}

export function portOpen(port: number): Promise<boolean> {
  return new Promise((resolve) => {
    const s = net.connect({ host: "127.0.0.1", port });
    s.setTimeout(700);
    s.on("connect", () => { s.destroy(); resolve(true); });
    s.on("error", () => resolve(false));
    s.on("timeout", () => { s.destroy(); resolve(false); });
  });
}

export async function waitPort(port: number, up: boolean, timeoutMs: number): Promise<boolean> {
  const t0 = Date.now();
  while (Date.now() - t0 < timeoutMs) {
    if ((await portOpen(port)) === up) return true;
    await new Promise((r) => setTimeout(r, 150));
  }
  return (await portOpen(port)) === up;
}

export interface HttpResp {
  status: number;
  body: any;
  text: string;
}

export async function http(
  method: string,
  path: string,
  opts: { tenant?: number; user?: number; body?: unknown; port?: number } = {}
): Promise<HttpResp> {
  const headers: Record<string, string> = { "content-type": "application/json" };
  if (opts.tenant !== undefined) headers["x-tenant"] = String(opts.tenant);
  if (opts.user !== undefined) headers["x-user"] = String(opts.user);
  const r = await fetch(`${BASE}${path}`, {
    method,
    headers,
    body: opts.body === undefined ? undefined : JSON.stringify(opts.body)
  });
  const text = await r.text();
  let body: any = null;
  try { body = JSON.parse(text); } catch { /* 非 JSON 响应按原文断言 */ }
  return { status: r.status, body, text };
}

export const get = (p: string, o: any = {}) => http("GET", p, o);
export const patch = (p: string, body: unknown, o: any = {}) => http("PATCH", p, { ...o, body });

export async function startServer(port: number): Promise<ChildProcess> {
  // 上一轮若有孤儿进程占着端口，waitPort 会静默“启动成功”，判分打在旧代码上——
  // 那是假绿。启动前显式断言端口空闲。
  if (await portOpen(port)) throw new Error(`端口 ${port} 已被占用：请先清理孤儿服务进程`);
  const child = spawn("npx", ["tsx", "server.ts", `--port=${port}`], {
    cwd: ROOT,
    shell: true,
    stdio: ["ignore", "pipe", "pipe"],
    env: { ...process.env, PGHOST: "127.0.0.1", PGPORT: "5433", PGUSER: "postgres", PGPASSWORD: "clawhunt123", PGDATABASE: DB }
  });
  return child;
}

export async function stopServer(child: ChildProcess, port: number): Promise<void> {
  // shell:true 时 child 是 cmd 包装进程，直接 kill 只杀壳不杀 node 孙子。
  // 用 taskkill /T 连进程树一起收，Windows 专用（判分环境固定为 Git Bash + Windows）。
  const { spawnSync } = await import("node:child_process");
  if (typeof child.pid === "number") {
    spawnSync("taskkill", ["/PID", String(child.pid), "/T", "/F"], { stdio: "ignore" });
  }
  await waitPort(port, false, 8000);
}

// 判分锚点（与 seed 对齐；tid≡1 mod 4 属租户 1 acme）：
//   工单 1 属租户 1；租户 2 的用户 8（globex-agent1）、admin 是 14
//   工单 5 为并发转派专用样本；工单 13 为编辑版本样本；
//   工单 21 有同毫秒三连事件；工单 9 有「后插入但发生更早」的乱序样本
export const T1 = 1;          // 租户 1 的工单
export const TENANT1 = 1;
export const TENANT2 = 2;
export const USER1 = 1;       // acme-agent1
export const USER2 = 8;       // globex-agent1（跨租户转派目标）
export const TICKET_CONC = 5;
export const TICKET_EDIT = 13;
export const TICKET_SAMEMS = 21;
export const TICKET_REORDER = 9;
