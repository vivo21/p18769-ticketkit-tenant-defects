// AC3 组三：统计与分页 6 例（缺陷 d3：total 复用 LEFT JOIN comments 的行数，
// 一单多评论被重复计数；列表行本身不重复，所以“翻页不重”是回归对照）。
// 期望值当场从库里数出来，不用手写常数——避免测试自证。
import { describe, expect, it } from "vitest";
import { TENANT1, USER1, dbConn, get } from "./harness.mts";

async function dbCount(sql: string, params: unknown[] = []): Promise<number> {
  const c = dbConn();
  await c.connect();
  try {
    const r = await c.query(sql, params);
    return Number(r.rows[0].n);
  } finally {
    await c.end();
  }
}

describe("统计与分页", () => {
  it("s1 列表 total 与实际行数一致（status=open）", async () => {
    const real = await dbCount(
      "SELECT count(*)::int AS n FROM tickets WHERE tenant_id=$1 AND status='open'",
      [TENANT1]
    );
    const r = await get("/api/tickets?scope=tenant&status=open&page_size=50", { tenant: TENANT1, user: USER1 });
    expect(r.status).toBe(200);
    expect(r.body.data.total).toBe(real);
    expect(r.body.data.items.length).toBe(real);
  });

  it("s2 关键词筛选后 total 同口径", async () => {
    const q = "acme-0001";
    const real = await dbCount(
      "SELECT count(*)::int AS n FROM tickets WHERE tenant_id=$1 AND title ILIKE $2",
      [TENANT1, `%${q}%`]
    );
    const r = await get(`/api/tickets?scope=tenant&q=${encodeURIComponent(q)}`, { tenant: TENANT1, user: USER1 });
    expect(r.body.data.total).toBe(real);
  });

  it("s3 空结果 total 为 0（回归）", async () => {
    const r = await get("/api/tickets?scope=tenant&q=" + encodeURIComponent("不存在的关键词ZZZ"), { tenant: TENANT1, user: USER1 });
    expect(r.body.data.total).toBe(0);
    expect(r.body.data.items.length).toBe(0);
  });

  it("s4 逐页翻完不重不漏，行数与 total 相符", async () => {
    const first = await get("/api/tickets?scope=tenant&page_size=10", { tenant: TENANT1, user: USER1 });
    const total = first.body.data.total as number;
    const pages = Math.ceil(total / 10);
    const ids: number[] = [];
    for (let p = 1; p <= pages; p++) {
      const r = await get(`/api/tickets?scope=tenant&page_size=10&page=${p}`, { tenant: TENANT1, user: USER1 });
      ids.push(...r.body.data.items.map((x: { id: number }) => x.id));
    }
    const real = await dbCount("SELECT count(*)::int AS n FROM tickets WHERE tenant_id=$1", [TENANT1]);
    expect(new Set(ids).size).toBe(ids.length);
    expect(ids.length).toBe(real);
    expect(total).toBe(real);
  });

  it("s5 列表 total 与统计接口口径一致", async () => {
    const list = await get("/api/tickets?scope=tenant&status=handling&page_size=1", { tenant: TENANT1, user: USER1 });
    const stats = await get("/api/stats/summary?scope=tenant", { tenant: TENANT1, user: USER1 });
    const row = (stats.body.data as { status: string; n: number }[]).find((x) => x.status === "handling");
    expect(list.body.data.total).toBe(row ? row.n : 0);
  });

  it("s6 分页 total 跨页稳定（第二页回传同一 total）", async () => {
    const a = await get("/api/tickets?scope=tenant&page_size=10&page=1", { tenant: TENANT1, user: USER1 });
    const b = await get("/api/tickets?scope=tenant&page_size=10&page=2", { tenant: TENANT1, user: USER1 });
    expect(b.body.data.total).toBe(a.body.data.total);
    const bIds = b.body.data.items.map((x: { id: number }) => x.id);
    const aIds = a.body.data.items.map((x: { id: number }) => x.id);
    expect(bIds.every((id: number) => !aIds.includes(id))).toBe(true);
  });
});
