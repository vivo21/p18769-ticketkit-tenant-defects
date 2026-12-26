// AC3 组一：租户隔离 7 例（基线预期：4 失败 3 通过）。
import { describe, expect, it } from "vitest";
import { TENANT1, TENANT2, T1, USER1, USER2, get, patch } from "./harness.mts";

describe("租户隔离", () => {
  it("t1 跨租户按 id 取详情必须 404", async () => {
    const r = await get(`/api/tickets/${T1}`, { tenant: TENANT2, user: USER2 });
    expect(r.status).toBe(404);
  });

  it("t2 管理员同样不能跨租户读详情", async () => {
    // globex-admin 的 user id = 14（seed 顺序：每租户 6 agent + 1 admin）
    const r = await get(`/api/tickets/${T1}`, { tenant: TENANT2, user: 14 });
    expect(r.status).toBe(404);
  });

  it("t3 列表不带 scope 参数也只回本租户工单", async () => {
    const r = await get("/api/tickets?page_size=50", { tenant: TENANT1, user: USER1 });
    expect(r.status).toBe(200);
    const items = r.body.data.items as { tenant_id: number }[];
    expect(items.length).toBeGreaterThan(0);
    expect(items.every((x) => x.tenant_id === TENANT1)).toBe(true);
  });

  it("t4 统计不带 scope 也只算本租户", async () => {
    const r = await get("/api/stats/summary", { tenant: TENANT1, user: USER1 });
    expect(r.status).toBe(200);
    const rows = r.body.data as { status: string; n: number }[];
    const total = rows.reduce((s, x) => s + x.n, 0);
    // 全库共 240 单；本租户只有 60 单
    expect(total).toBe(60);
  });

  it("t5 转派目标必须是本租户成员", async () => {
    const cur = await get(`/api/tickets/${T1}`, { tenant: TENANT1, user: USER1 });
    const v = (cur.body.data as { version: number }).version;
    const r = await patch(`/api/tickets/${T1}/assign`, { assignee_id: USER2, version: v }, { tenant: TENANT1, user: USER1 });
    expect([400, 403, 409, 422]).toContain(r.status);
  });

  it("t6 缺租户头一律 401", async () => {
    const r = await get("/api/tickets", {});
    expect(r.status).toBe(401);
  });

  it("t7 scope=tenant 时列表与统计口径一致（回归）", async () => {
    const list = await get("/api/tickets?scope=tenant&status=open&page_size=50", { tenant: TENANT1, user: USER1 });
    const stats = await get("/api/stats/summary?scope=tenant", { tenant: TENANT1, user: USER1 });
    const openRow = (stats.body.data as { status: string; n: number }[]).find((x) => x.status === "open");
    expect(list.body.data.total).toBe(openRow ? openRow.n : 0);
  });
});
