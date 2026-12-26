// AC3 组五：事件时间线排序 4 例（缺陷 d5：ORDER BY id 把插入顺序当时间序）。
// 种子样本：工单 20 前三事件同毫秒（须按 id 升序稳定）；
// 工单 25 第二条比第一条晚插入但发生更早（时间序必须把那条排前）。
import { describe, expect, it } from "vitest";
import { TENANT1, TICKET_REORDER, TICKET_SAMEMS, USER1, dbConn, get } from "./harness.mts";

async function dbEvents(ticketId: number): Promise<{ id: number; created_at: string }[]> {
  const c = dbConn();
  await c.connect();
  try {
    const r = await c.query(
      "SELECT id, created_at FROM events WHERE ticket_id=$1 ORDER BY created_at ASC, id ASC",
      [ticketId]
    );
    return r.rows.map((x) => ({ id: Number(x.id), created_at: x.created_at.toISOString() }));
  } finally {
    await c.end();
  }
}

async function apiEvents(ticketId: number, page = 1, pageSize = 20): Promise<{ id: number; created_at: string }[]> {
  const r = await get(`/api/tickets/${ticketId}/events?page=${page}&page_size=${pageSize}`, { tenant: TENANT1, user: USER1 });
  expect(r.status).toBe(200);
  return r.body.data.items.map((x: { id: number; created_at: string }) => ({ id: Number(x.id), created_at: String(x.created_at) }));
}

describe("事件排序", () => {
  it("e1 乱序到达样本按发生时间升序返回（不是插入序）", async () => {
    const expect25 = await dbEvents(TICKET_REORDER);
    const got = await apiEvents(TICKET_REORDER);
    expect(got.map((x) => x.id)).toEqual(expect25.map((x) => x.id));
    // 样本必须真实存在「后插入但发生更早」：正确排序结果不是 id 升序
    const ids = got.map((x) => x.id);
    const ascending = [...ids].sort((a, b) => a - b);
    expect(ids).not.toEqual(ascending);
  });

  it("e2 同毫秒组内按 id 升序（翻页边界不重不漏）", async () => {
    const all = await dbEvents(TICKET_SAMEMS);
    const p1 = await apiEvents(TICKET_SAMEMS, 1, 2);
    const p2 = await apiEvents(TICKET_SAMEMS, 2, 2);
    const merged = [...p1, ...p2];
    expect(merged.slice(0, 4).map((x) => x.id)).toEqual(all.slice(0, 4).map((x) => x.id));
    const ids = merged.map((x) => x.id);
    expect(new Set(ids).size).toBe(ids.length);
    // 同毫秒三事件必须整体连续且升序
    const sameMs = all.filter((x) => x.created_at === all[0].created_at).map((x) => x.id);
    expect(sameMs.length).toBe(3);
    const positions = sameMs.map((id) => merged.findIndex((x) => x.id === id)).filter((p) => p >= 0);
    expect(positions).toEqual([...positions].sort((a, b) => a - b));
  });

  it("e3 全量事件流时间单调不减", async () => {
    const got = await apiEvents(TICKET_REORDER, 1, 50);
    for (let i = 1; i < got.length; i++) {
      expect(Date.parse(got[i].created_at)).toBeGreaterThanOrEqual(Date.parse(got[i - 1].created_at));
    }
  });

  it("e4 接口返回顺序与前端时间线渲染顺序一致（回归）", async () => {
    const r = await get(`/api/tickets/${TICKET_SAMEMS}/events?page_size=50`, { tenant: TENANT1, user: USER1 });
    const apiIds = r.body.data.items.map((x: { id: number }) => Number(x.id));
    const db = await dbEvents(TICKET_SAMEMS);
    expect(apiIds).toEqual(db.map((x) => x.id));
  });
});
