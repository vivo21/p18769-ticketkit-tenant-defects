// ticketkit 基线应用（Express 5 + TypeScript + pg）。
// 五个线上缺陷都埋在这个文件的查询/事务写法里（任务轨迹见 trajectory.md）：
//   d1 跨租户越权读：详情按 id 直查、列表/统计的租户条件来自“可缺省”的参数
//   d2 并发转派双写：事务里先读后写，无行锁、无版本条件
//   d3 统计分页重复：列表 total 复用 join 后的行数（评论 join 放大）
//   d4 编辑丢更新：PATCH 不带 version，直接覆盖
//   d5 事件顺序错乱：ORDER BY id 把插入顺序当时间序——事件经队列异步落库，
//      到达顺序 ≠ 发生顺序；同毫秒组内翻页边界也不稳
// 参考解在 solution-ref 分支（fix.patch）；第二正确实现在 alt-ref。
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

// —— 列表（缺陷 d1：tenant 参数可缺省即查全部；缺陷 d3：total 用 join 行数）——
app.get("/api/tickets", async (req, res) => {
  const who = identify(req, res);
  if (!who) return;
  const q = String(req.query.q || "");
  const status = req.query.status ? String(req.query.status) : null;
  const page = Math.max(1, Number(req.query.page || 1));
  const pageSize = Math.min(50, Math.max(1, Number(req.query.page_size || 10)));
  const params: unknown[] = [];
  const where: string[] = [];
  // 基线写法：只有调用方传了 include_tenant 之外的“租户过滤参数”才拼条件，
  // 不传就查全库 —— 前端列表页就是这么“漏”出别的租户工单的。
  if (req.query.scope === "tenant") {
    where.push("t.tenant_id = $" + (params.push(who.tenantId), params.length));
  }
  if (status) where.push("t.status = $" + (params.push(status), params.length));
  if (q) where.push("t.title ILIKE $" + (params.push(`%${q}%`), params.length));
  const wsql = where.length ? "WHERE " + where.join(" AND ") : "";
  const listSql = `
    SELECT t.id, t.tenant_id, t.title, t.status, t.priority, t.version, t.created_at
    FROM tickets t
    ${wsql}
    ORDER BY t.created_at DESC, t.id DESC
    LIMIT ${pageSize} OFFSET ${(page - 1) * pageSize}`;
  // 缺陷 d3：total 直接取 join 评论后的行数，一单三条评论就数三遍
  const countSql = `
    SELECT count(*)::int AS total
    FROM tickets t
    LEFT JOIN comments c ON c.ticket_id = t.id
    ${wsql}`;
  try {
    const [rows, cnt] = await Promise.all([pool.query(listSql, params), pool.query(countSql, params)]);
    res.json({ code: 0, data: { items: rows.rows, total: cnt.rows[0].total, page, page_size: pageSize }, msg: "ok" });
  } catch (e) {
    res.status(500).json({ code: 500, data: null, msg: String((e as Error).message) });
  }
});
// —— 详情（缺陷 d1：按 id 直查，不带租户条件 → 跨租户 200 泄详情）——
app.get("/api/tickets/:id", async (req, res) => {
  const who = identify(req, res);
  if (!who) return;
  const id = Number(req.params.id);
  try {
    const r = await pool.query(
      `SELECT t.*, u.name AS assignee_name
       FROM tickets t LEFT JOIN users u ON u.id = t.assignee_id
       WHERE t.id = $1`,
      [id]
    );
    if (r.rowCount === 0) return res.status(404).json({ code: 404, data: null, msg: "工单不存在" });
    res.json({ code: 0, data: r.rows[0], msg: "ok" });
  } catch (e) {
    res.status(500).json({ code: 500, data: null, msg: String((e as Error).message) });
  }
});

// —— 统计（缺陷 d1 同款：租户条件同样可缺省；缺陷 d3 的口径对照点）——
app.get("/api/stats/summary", async (req, res) => {
  const who = identify(req, res);
  if (!who) return;
  const params: unknown[] = [];
  let wsql = "";
  if (req.query.scope === "tenant") {
    wsql = "WHERE tenant_id = $" + (params.push(who.tenantId), params.length);
  }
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

// —— 转派（缺陷 d2：事务内先读后写，无 FOR UPDATE、无版本条件 →
//     两个客服并发转派都成功、处置历史各写一条、当前归属被后写覆盖）——
app.patch("/api/tickets/:id/assign", async (req, res) => {
  const who = identify(req, res);
  if (!who) return;
  const id = Number(req.params.id);
  const assigneeId = Number(req.body?.assignee_id);
  if (!Number.isInteger(assigneeId) || assigneeId <= 0) {
    return res.status(422).json({ code: 422, data: null, msg: "assignee_id 非法" });
  }
  const client = await pool.connect();
  try {
    await client.query("BEGIN");
    const cur = await client.query("SELECT id, assignee_id, version FROM tickets WHERE id = $1", [id]);
    if (cur.rowCount === 0) {
      await client.query("ROLLBACK");
      return res.status(404).json({ code: 404, data: null, msg: "工单不存在" });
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

// —— 编辑（缺陷 d4：不校验 version，后写覆盖前写 → 丢更新）——
app.patch("/api/tickets/:id", async (req, res) => {
  const who = identify(req, res);
  if (!who) return;
  const id = Number(req.params.id);
  const { title, status, priority } = req.body || {};
  const sets: string[] = [];
  const params: unknown[] = [];
  if (typeof title === "string" && title.trim()) sets.push("title = $" + (params.push(title), params.length));
  if (typeof status === "string") sets.push("status = $" + (params.push(status), params.length));
  if (Number.isInteger(priority)) sets.push("priority = $" + (params.push(priority), params.length));
  if (!sets.length) return res.status(422).json({ code: 422, data: null, msg: "无更新字段" });
  params.push(id);
  try {
    const r = await pool.query(
      `UPDATE tickets SET ${sets.join(", ")}, updated_at = now() WHERE id = $${params.length} RETURNING id, version`,
      params
    );
    if (r.rowCount === 0) return res.status(404).json({ code: 404, data: null, msg: "工单不存在" });
    res.json({ code: 0, data: r.rows[0], msg: "ok" });
  } catch (e) {
    res.status(500).json({ code: 500, data: null, msg: String((e as Error).message) });
  }
});

// —— 事件时间线（缺陷 d5：按插入顺序 id 排序。客服系统的事件经队列异步落库，
//     到达顺序 ≠ 发生顺序；种子刻意含「后到达但发生更早」与「同毫秒三连」两组样本）——
app.get("/api/tickets/:id/events", async (req, res) => {
  const who = identify(req, res);
  if (!who) return;
  const id = Number(req.params.id);
  const page = Math.max(1, Number(req.query.page || 1));
  const pageSize = Math.min(50, Math.max(1, Number(req.query.page_size || 20)));
  try {
    const r = await pool.query(
      `SELECT id, type, payload, created_at FROM events
       WHERE ticket_id = $1
       ORDER BY id ASC
       LIMIT ${pageSize} OFFSET ${(page - 1) * pageSize}`,
      [id]
    );
    res.json({ code: 0, data: { items: r.rows, page, page_size: pageSize }, msg: "ok" });
  } catch (e) {
    res.status(500).json({ code: 500, data: null, msg: String((e as Error).message) });
  }
});

// —— 处置历史（转派审计；修复后与并发路径共用行锁）——
app.get("/api/tickets/:id/actions", async (req, res) => {
  const who = identify(req, res);
  if (!who) return;
  const id = Number(req.params.id);
  try {
    const r = await pool.query(
      `SELECT a.id, a.kind, a.detail, a.created_at, u.name AS actor_name
       FROM actions a LEFT JOIN users u ON u.id = a.actor_id
       WHERE a.ticket_id = $1 ORDER BY a.id ASC`,
      [id]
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

