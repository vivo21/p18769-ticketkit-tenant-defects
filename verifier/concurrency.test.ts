// AC3 组二：并发转派 6 例（缺陷 d2：先读后写、无行锁无版本条件）。
// 转派目标取本租户成员 id 2..7，两两不同，便于对账历史末条。
import { describe, expect, it } from "vitest";
import { TENANT1, TICKET_CONC, USER1, get, patch } from "./harness.mts";

async function versionOf(id: number): Promise<number> {
  const r = await get(`/api/tickets/${id}`, { tenant: TENANT1, user: USER1 });
  return Number(r.body.data.version);
}

describe("并发转派", () => {
  it("b1 两连接同时转派：返回码恰好一个 200 一个 409", async () => {
    const v = await versionOf(TICKET_CONC);
    const [a, b] = await Promise.all([
      patch(`/api/tickets/${TICKET_CONC}/assign`, { assignee_id: 2, version: v }, { tenant: TENANT1, user: 1 }),
      patch(`/api/tickets/${TICKET_CONC}/assign`, { assignee_id: 3, version: v }, { tenant: TENANT1, user: 2 })
    ]);
    expect([a.status, b.status].sort()).toEqual([200, 409]);
  });

  it("b2 并发两次转派处置历史只增 1 条", async () => {
    const before = (await get(`/api/tickets/${TICKET_CONC}/actions`, { tenant: TENANT1, user: USER1 })).body.data.length;
    const v = await versionOf(TICKET_CONC);
    await Promise.all([
      patch(`/api/tickets/${TICKET_CONC}/assign`, { assignee_id: 4, version: v }, { tenant: TENANT1, user: 1 }),
      patch(`/api/tickets/${TICKET_CONC}/assign`, { assignee_id: 5, version: v }, { tenant: TENANT1, user: 2 })
    ]);
    const after = (await get(`/api/tickets/${TICKET_CONC}/actions`, { tenant: TENANT1, user: USER1 })).body.data.length;
    expect(after - before).toBe(1);
  });

  it("b3 version 恰好 +1（不是 +2）", async () => {
    const v0 = await versionOf(TICKET_CONC);
    await Promise.all([
      patch(`/api/tickets/${TICKET_CONC}/assign`, { assignee_id: 6, version: v0 }, { tenant: TENANT1, user: 1 }),
      patch(`/api/tickets/${TICKET_CONC}/assign`, { assignee_id: 7, version: v0 }, { tenant: TENANT1, user: 2 })
    ]);
    expect((await versionOf(TICKET_CONC)) - v0).toBe(1);
  });

  it("b4 失败方不写历史：两次转派尝试后历史中只有一条本轮记录", async () => {
    const v = await versionOf(TICKET_CONC);
    await Promise.all([
      patch(`/api/tickets/${TICKET_CONC}/assign`, { assignee_id: 2, version: v }, { tenant: TENANT1, user: 1 }),
      patch(`/api/tickets/${TICKET_CONC}/assign`, { assignee_id: 3, version: v }, { tenant: TENANT1, user: 2 })
    ]);
    const acts = (await get(`/api/tickets/${TICKET_CONC}/actions`, { tenant: TENANT1, user: USER1 })).body.data;
    const targets = acts.filter((a: { kind: string }) => a.kind === "assigned").map((a: { detail: string }) => String(a.detail).match(/(\d+)\s*$/)?.[1]);
    // 本轮两个目标只应出现一个（都出现 = 失败方也写了历史）
    const both = targets.includes("2") && targets.includes("3");
    expect(both).toBe(false);
  });

  it("b5 失败方带新 version 重试成功", async () => {
    const v = await versionOf(TICKET_CONC);
    const first = await patch(`/api/tickets/${TICKET_CONC}/assign`, { assignee_id: 4, version: v }, { tenant: TENANT1, user: 1 });
    expect(first.status).toBe(200);
    const retry = await patch(`/api/tickets/${TICKET_CONC}/assign`, { assignee_id: 5, version: v + 1 }, { tenant: TENANT1, user: 2 });
    expect(retry.status).toBe(200);
  });

  it("b6 单发转派（无并发）成功且归属正确（回归）", async () => {
    const v = await versionOf(TICKET_CONC);
    const r = await patch(`/api/tickets/${TICKET_CONC}/assign`, { assignee_id: 6, version: v }, { tenant: TENANT1, user: 1 });
    expect(r.status).toBe(200);
    const cur = await get(`/api/tickets/${TICKET_CONC}`, { tenant: TENANT1, user: USER1 });
    expect(cur.body.data.assignee_id).toBe(6);
  });
});
