// ticketkit 参考解（solution-ref 分支）：五个缺陷的修复版。
// 每处修复标注对应缺陷与判分例编号（verifier/*.test.ts）：
//   d1 → t1..t5：租户条件从“可选参数”改为服务端强制，任何读写都以 who.tenantId 为准
//   d2 → b1..b6：事务内 SELECT ... FOR UPDATE 行锁 + version 前置校验，
//                 失败方 409 且不写处置历史（历史插入在版本校验之后）
//   d3 → s1..s6：total 用与列表同 WHERE 的 tickets 直数，不再 LEFT JOIN comments
//   d4 → v1..v5：PATCH 必须带 version，条件更新 WHERE version=$，0 行命中即 409
//   d5 → e1..e4：ORDER BY created_at ASC, id ASC（发生时间为主序、id 为稳定第二键）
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

// —— 列表（修复 d1：租户条件服务端强制；修复 d3：total 与列表同 WHERE 直数）——
app.get("/api/tickets", async (req, res) => {
  const who = identify(req, res);
  if (!who) return;
  const q = String(req.query.q || "");
  const status = req.query.status ? String(req.query.status) : null;
  const page = Math.max(1, Number(req.query.page || 1));
  const pageSize = Math.min(50, Math.max(1, Number(req.query.page_size || 10)));
  const params: unknown[] = [];
  const where: string[] = [];
  // 修复 d1：不看 scope 参数——租户边界是服务端事实，不是客户端选项。
  where.push("t.tenant_id = $" + (params.push(who.tenantId), params.length));
  if (status) where.push("t.status = $" + (params.push(status), params.length));
  if (q) where.push("t.title ILIKE $" + (params.push(`%${q}%`), params.length));
  const wsql = "WHERE " + where.join(" AND ");
  const listSql = `
    SELECT t.id, t.tenant_id, t.title, t.status, t.priority, t.version, t.created_at
    FROM tickets t
    ${wsql}
    ORDER BY t.created_at DESC, t.id DESC
    LIMIT ${pageSize} OFFSET ${(page - 1) * pageSize}`;
  // 修复 d3：total 用与列表完全相同的 WHERE、只对 tickets 直数，
  // 绝不让评论/处置记录 JOIN 进计数路径。
  const countSql = `SELECT count(*)::int AS total FROM tickets t ${wsql}`;
  try {
    const [rows, cnt] = await Promise.all([pool.query(listSql, params), pool.query(countSql, params)]);
    res.json({ code: 0, data: { items: rows.rows, total: cnt.rows[0].total, page, page_size: pageSize }, msg: "ok" });
  } catch (e) {
    res.status(500).json({ code: 500, data: null, msg: String((e as Error).message) });
  }
});
// —— 详情（修复 d1：WHERE 同时钉 id 与租户归属，跨租户一律 404——
//     不返回 403，避免泄露“该 id 存在”这一信息）——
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

// —— 统计（修复 d1：租户条件强制，与列表同口径 —— s5/t7 的对照基准）——
app.get("/api/stats/summary", async (req, res) => {
  const who = identify(req, res);
  if (!who) return;
  const params: unknown[] = [who.tenantId];
  const wsql = "WHERE tenant_id = $1";
  try {
    const r = await pool.query(
      `SELECT status, count(*)::int AS n FROM tickets ${wsql} GROUP BY status ORDER BY status`,
      params
    );
    res.json({ code: 0, data: r.rows, msg: "ok" });
  } catch (e) {
    res.status(500).json({ code: 500, data: null, msg: String((e as Error).message) });
  }
});

// —— 转派（修复 d2：行锁 + version 前置校验；修复 d1：转派目标必须同租户）——
// 并发语义：先到者拿到行锁并完成提交，version 递增；后到者在锁释放后读到
// 新 version，与其携带的 version 不符 → 409，且历史插入在校验之后，失败方零写入。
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
  const client = await pool.connect();
  try {
    await client.query("BEGIN");
    // 行锁把同一工单的并发转派排成串行队列（修复 d2 的双写窗口）
    const cur = await client.query(
      "SELECT id, assignee_id, version FROM tickets WHERE id = $1 AND tenant_id = $2 FOR UPDATE",
      [id, who.tenantId]
    );
    if (cur.rowCount === 0) {
      await client.query("ROLLBACK");
      return res.status(404).json({ code: 404, data: null, msg: "工单不存在" });
    }
    // 修复 d1：转派目标必须是本租户成员（跨租户成员按不存在处理 → 422）
    const target = await client.query(
      "SELECT id FROM users WHERE id = $1 AND tenant_id = $2",
      [assigneeId, who.tenantId]
    );
    if (target.rowCount === 0) {
      await client.query("ROLLBACK");
      return res.status(422).json({ code: 422, data: null, msg: "转派目标不是本租户成员" });
    }
    if (Number(cur.rows[0].version) !== baseVersion) {
      await client.query("ROLLBACK");
      return res.status(409).json({ code: 409, data: null, msg: "version 冲突" });
    }
    await client.query(
      "UPDATE tickets SET assignee_id = $1, version = version + 1, updated_at = now() WHERE id = $2",
      [assigneeId, id]
    );
    await client.query(
      "INSERT INTO actions(ticket_id, tenant_id, actor_id, kind, detail) VALUES ($1,$2,$3,$4,$5)",
      [id, who.tenantId, who.userId ?? 0, "assigned", `转派给 ${assigneeId}`]
    );
    await client.query("COMMIT");
    res.json({ code: 0, data: { id, assignee_id: assigneeId }, msg: "ok" });
  } catch (e) {
    await client.query("ROLLBACK").catch(() => undefined);
    res.status(500).json({ code: 500, data: null, msg: String((e as Error).message) });
  } finally {
    client.release();
  }
});

// —— 编辑（修复 d4：version 必填 + 条件更新。UPDATE ... WHERE version=$ 是原子
//     的“比较并交换”，0 行命中即说明他人已先提交 → 409，无需显式锁）——
// 租户条件同时钉进 WHERE：跨租户编辑与跨租户读取一样不可达（d1）。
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
    const r = await pool.query(
      `UPDATE tickets SET ${sets.join(", ")}, version = version + 1, updated_at = now()
       WHERE id = $${params.length - 2} AND tenant_id = $${params.length - 1} AND version = $${params.length}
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

// —— 事件时间线（修复 d5：ORDER BY created_at ASC, id ASC。发生时间是主序；
//     id 只作同毫秒组内的稳定第二键——翻页边界因此不重不漏。
//     同时钉租户条件（d1）：跨租户读他单事件同样不可达）——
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

// —— 处置历史（修复 d1：租户条件钉死；转派审计与并发路径共用行锁语义）——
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

