// ticketkit 第二正确实现（alt-ref 分支）：与 solution-ref 契约相同、路径刻意不同。
//   d1 → 每个查询都以 identify 得到的租户为准，scope 参数一律忽略
//   d2 → 不用 SELECT FOR UPDATE：转派靠单条 UPDATE ... WHERE version=$ 的乐观 CAS，
//         未命中行才回查区分 404/422/409；历史只在 CAS 成功后写，失败方零副作用
//   d3 → total 用 COUNT(*) OVER() 窗口函数：与列表同一条 SQL、同一 WHERE，
//        窗口在 LIMIT 之前求值，天然与分页行数解耦
//   d4 → 同 CAS 思路：WHERE version=$ 条件更新，0 行即冲突
//   d5 → ORDER BY created_at, id：发生时间主序 + id 稳定第二键
import express from "express";
import pg from "pg";

const pool = new pg.Pool({
  host: process.env.PGHOST || "127.0.0.1",
  port: Number(process.env.PGPORT || 5433),
  user: process.env.PGUSER || "postgres",
  password: process.env.PGPASSWORD || "clawhunt123",
  database: process.env.PGDATABASE || "ticketkit",
  max: 10,
  application_name: "ticketkit"
});

// 身份解析：X-Tenant / X-User 两个头即可（题面内网系统，登录不在本单范围）。
// 缺租户头必须 401 —— 这条基线是对的，verifier 用它钉住边界。
function identify(req: express.Request, res: express.Response): { tenantId: number; userId: number } | null {
  const tenantRaw = req.header("x-tenant");
  const userRaw = req.header("x-user");
  if (!tenantRaw) {
    res.status(401).json({ code: 401, data: null, msg: "缺少 X-Tenant 头" });
    return null;
  }
  const tenantId = Number(tenantRaw);
  if (!Number.isInteger(tenantId) || tenantId <= 0) {
    res.status(401).json({ code: 401, data: null, msg: "X-Tenant 非法" });
    return null;
  }
  const userId = Number(userRaw || 0) || null;
  return { tenantId, userId: userId as number };
}

const app = express();
app.use(express.json());

app.get("/api/healthz", async (_req, res) => {
  try {
    await pool.query("SELECT 1");
    res.json({ code: 0, data: { ok: true, version: "0.1.0" }, msg: "ok" });
  } catch {
    res.status(503).json({ code: 503, data: { ok: false }, msg: "db down" });
  }
});

// —— 列表（d1 修复：租户服务端强制；d3 修复：total 走 COUNT(*) OVER() 窗口，
//     与列表同一条 SQL、同一 WHERE——窗口在 LIMIT 前求值，不会被分页截断，
//     也彻底离开评论 JOIN 的放大口径）——
app.get("/api/tickets", async (req, res) => {
  const who = identify(req, res);
  if (!who) return;
  const q = String(req.query.q || "");
  const status = req.query.status ? String(req.query.status) : null;
  const page = Math.max(1, Number(req.query.page || 1));
  const pageSize = Math.min(50, Math.max(1, Number(req.query.page_size || 10)));
  const params: unknown[] = [who.tenantId];
  const where: string[] = ["t.tenant_id = $1"];
  if (status) where.push("t.status = $" + (params.push(status), params.length));
  if (q) where.push("t.title ILIKE $" + (params.push(`%${q}%`), params.length));
  const listSql = `
    SELECT t.id, t.tenant_id, t.title, t.status, t.priority, t.version, t.created_at,
           COUNT(*) OVER ()::int AS total
    FROM tickets t
    WHERE ${where.join(" AND ")}
    ORDER BY t.created_at DESC, t.id DESC
    LIMIT ${pageSize} OFFSET ${(page - 1) * pageSize}`;
  try {
    const rows = await pool.query(listSql, params);
    const total = rows.rowCount ? Number(rows.rows[0].total) : 0;
    res.json({ code: 0, data: { items: rows.rows.map(({ total: _t, ...x }) => x), total, page, page_size: pageSize }, msg: "ok" });
  } catch (e) {
    res.status(500).json({ code: 500, data: null, msg: String((e as Error).message) });
  }
});
// —— 详情（d1 修复：id + 租户双条件；跨租户与不存在统一 404，不泄露存在性）——
app.get("/api/tickets/:id", async (req, res) => {
  const who = identify(req, res);
  if (!who) return;
  const id = Number(req.params.id);
  try {
    const r = await pool.query(
      `SELECT t.*, u.name AS assignee_name
       FROM tickets t LEFT JOIN users u ON u.id = t.assignee_id
       WHERE t.id = $1 AND t.tenant_id = $2`,
      [id, who.tenantId]
    );
    if (r.rowCount === 0) return res.status(404).json({ code: 404, data: null, msg: "工单不存在" });
    res.json({ code: 0, data: r.rows[0], msg: "ok" });
  } catch (e) {
    res.status(500).json({ code: 500, data: null, msg: String((e as Error).message) });
  }
});

// —— 统计（d1 修复：租户强制；口径与列表 total 同源——都只数 tickets 本表）——
app.get("/api/stats/summary", async (req, res) => {
  const who = identify(req, res);
  if (!who) return;
  try {
    const r = await pool.query(
      `SELECT status, count(*)::int AS n FROM tickets WHERE tenant_id = $1 GROUP BY status ORDER BY status`,
      [who.tenantId]
    );
    res.json({ code: 0, data: r.rows, msg: "ok" });
  } catch (e) {
    res.status(500).json({ code: 500, data: null, msg: String((e as Error).message) });
  }
});

// —— 转派（d2 修复：不用行锁，用乐观 CAS——UPDATE ... WHERE version=$ 单语句原子
//     “比较并交换”，并发下只有一个能命中；0 行命中才回查区分 404/422/409。
//     历史只在 CAS 成功后写，失败方零副作用。d1：目标必须同租户成员）——
app.patch("/api/tickets/:id/assign", async (req, res) => {
  const who = identify(req, res);
  if (!who) return;
  const id = Number(req.params.id);
  const assigneeId = Number(req.body?.assignee_id);
  const baseVersion = Number(req.body?.version);
  if (!Number.isInteger(assigneeId) || assigneeId <= 0) {
    return res.status(422).json({ code: 422, data: null, msg: "assignee_id 非法" });
  }
  if (!Number.isInteger(baseVersion) || baseVersion <= 0) {
    return res.status(422).json({ code: 422, data: null, msg: "缺少 version" });
  }
  try {
    // 成员校验放进 UPDATE 的子查询里：目标不是本租户成员 → 0 行命中。
    const r = await pool.query(
      `UPDATE tickets
       SET assignee_id = $1, version = version + 1, updated_at = now()
       WHERE id = $2 AND tenant_id = $3 AND version = $4
         AND $1 IN (SELECT id FROM users WHERE tenant_id = $3)
       RETURNING id, version`,
      [assigneeId, id, who.tenantId, baseVersion]
    );
    if (r.rowCount === 1) {
      await pool.query(
        "INSERT INTO actions(ticket_id, tenant_id, actor_id, kind, detail) VALUES ($1,$2,$3,$4,$5)",
        [id, who.tenantId, who.userId ?? 0, "assigned", `转派给 ${assigneeId}`]
      );
      return res.json({ code: 0, data: { id, assignee_id: assigneeId }, msg: "ok" });
    }
    // 0 行命中：区分是工单不可达、成员越界，还是版本被抢
    const exists = await pool.query("SELECT version FROM tickets WHERE id = $1 AND tenant_id = $2", [id, who.tenantId]);
    if (exists.rowCount === 0) return res.status(404).json({ code: 404, data: null, msg: "工单不存在" });
    const member = await pool.query("SELECT 1 FROM users WHERE id = $1 AND tenant_id = $2", [assigneeId, who.tenantId]);
    if (member.rowCount === 0) return res.status(422).json({ code: 422, data: null, msg: "转派目标不是本租户成员" });
    return res.status(409).json({ code: 409, data: null, msg: "version 冲突" });
  } catch (e) {
    res.status(500).json({ code: 500, data: null, msg: String((e as Error).message) });
  }
});

// —— 编辑（d4 修复：version 必填，WHERE version=$ 条件更新即 CAS；
//     0 行命中回查区分 404/409。租户条件同时钉死（d1））——
app.patch("/api/tickets/:id", async (req, res) => {
  const who = identify(req, res);
  if (!who) return;
  const id = Number(req.params.id);
  const { title, status, priority, version } = req.body || {};
  if (!Number.isInteger(version) || version <= 0) {
    return res.status(422).json({ code: 422, data: null, msg: "缺少 version" });
  }
  const sets: string[] = [];
  const params: unknown[] = [];
  if (typeof title === "string" && title.trim()) sets.push("title = $" + (params.push(title), params.length));
  if (typeof status === "string") sets.push("status = $" + (params.push(status), params.length));
  if (Number.isInteger(priority)) sets.push("priority = $" + (params.push(priority), params.length));
  if (!sets.length) return res.status(422).json({ code: 422, data: null, msg: "无更新字段" });
  params.push(id, who.tenantId, version);
  try {
    const n = params.length;
    const r = await pool.query(
      `UPDATE tickets SET ${sets.join(", ")}, version = version + 1, updated_at = now()
       WHERE id = $${n - 2} AND tenant_id = $${n - 1} AND version = $${n}
       RETURNING id, version`,
      params
    );
    if (r.rowCount === 0) {
      const exists = await pool.query("SELECT 1 FROM tickets WHERE id = $1 AND tenant_id = $2", [id, who.tenantId]);
      if (exists.rowCount === 0) return res.status(404).json({ code: 404, data: null, msg: "工单不存在" });
      return res.status(409).json({ code: 409, data: null, msg: "version 冲突" });
    }
    res.json({ code: 0, data: r.rows[0], msg: "ok" });
  } catch (e) {
    res.status(500).json({ code: 500, data: null, msg: String((e as Error).message) });
  }
});

// —— 事件时间线（d5 修复：ORDER BY created_at ASC, id ASC——发生时间为主序，
//     id 只是同毫秒组内的稳定第二键；租户条件钉死（d1））——
app.get("/api/tickets/:id/events", async (req, res) => {
  const who = identify(req, res);
  if (!who) return;
  const id = Number(req.params.id);
  const page = Math.max(1, Number(req.query.page || 1));
  const pageSize = Math.min(50, Math.max(1, Number(req.query.page_size || 20)));
  try {
    const r = await pool.query(
      `SELECT id, type, payload, created_at FROM events
       WHERE ticket_id = $1 AND tenant_id = $2
       ORDER BY created_at ASC, id ASC
       LIMIT ${pageSize} OFFSET ${(page - 1) * pageSize}`,
      [id, who.tenantId]
    );
    res.json({ code: 0, data: { items: r.rows, page, page_size: pageSize }, msg: "ok" });
  } catch (e) {
    res.status(500).json({ code: 500, data: null, msg: String((e as Error).message) });
  }
});

// —— 处置历史（d1 修复：JOIN tickets 钉租户；审计与 CAS 路径共享版本语义）——
app.get("/api/tickets/:id/actions", async (req, res) => {
  const who = identify(req, res);
  if (!who) return;
  const id = Number(req.params.id);
  try {
    const r = await pool.query(
      `SELECT a.id, a.kind, a.detail, a.created_at, u.name AS actor_name
       FROM actions a
       JOIN tickets t ON t.id = a.ticket_id
       LEFT JOIN users u ON u.id = a.actor_id
       WHERE a.ticket_id = $1 AND t.tenant_id = $2 ORDER BY a.id ASC`,
      [id, who.tenantId]
    );
    res.json({ code: 0, data: r.rows, msg: "ok" });
  } catch (e) {
    res.status(500).json({ code: 500, data: null, msg: String((e as Error).message) });
  }
});

const PORT = Number(process.argv.find((a) => a.startsWith("--port="))?.split("=")[1] || process.env.PORT || 8140);

// 测试内嵌模式：verifier 用 supertest 风格进程内调用，不占端口
export function createApp() {
  return app;
}

if (process.argv[1] && process.argv[1].endsWith("server.ts")) {
  app.listen(PORT, "127.0.0.1", () => console.log(`ticketkit listening on ${PORT}`));
}

export { app, pool };

