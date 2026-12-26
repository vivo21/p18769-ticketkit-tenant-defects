// AC3 组四：编辑版本控制 5 例（缺陷 d4：PATCH 不校验 version，后写覆盖前写）。
// 工单 13（租户 1）专用样本；title 写回后其余用例不受影响。
import { describe, expect, it } from "vitest";
import { TENANT1, TICKET_EDIT, USER1, dbConn, get, patch } from "./harness.mts";

const TICKET_EDIT_ID = TICKET_EDIT;

async function versionOf(id: number): Promise<number> {
  return Number((await get(`/api/tickets/${id}`, { tenant: TENANT1, user: USER1 })).body.data.version);
}
async function titleOf(id: number): Promise<string> {
  const c = dbConn();
  await c.connect();
  try {
    const r = await c.query("SELECT title FROM tickets WHERE id=$1", [id]);
    return r.rows[0].title;
  } finally {
    await c.end();
  }
}

describe("编辑版本控制", () => {
  it("v1 带旧 version 的 PATCH 必须 409", async () => {
    const v = await versionOf(TICKET_EDIT_ID);
    const r = await patch(`/api/tickets/${TICKET_EDIT_ID}`, { title: "编辑A-应被拒", version: v - 1 }, { tenant: TENANT1, user: USER1 });
    expect(r.status).toBe(409);
  });

  it("v2 409 之后库里内容未被覆盖", async () => {
    const before = await titleOf(TICKET_EDIT_ID);
    const v = await versionOf(TICKET_EDIT_ID);
    await patch(`/api/tickets/${TICKET_EDIT_ID}`, { title: "覆盖尝试-应失败", version: v - 1 }, { tenant: TENANT1, user: USER1 });
    expect(await titleOf(TICKET_EDIT_ID)).toBe(before);
  });

  it("v3 两个编辑并发：只保留先到的内容", async () => {
    const v = await versionOf(TICKET_EDIT_ID);
    const [a, b] = await Promise.all([
      patch(`/api/tickets/${TICKET_EDIT_ID}`, { title: "先到编辑", version: v }, { tenant: TENANT1, user: 1 }),
      patch(`/api/tickets/${TICKET_EDIT_ID}`, { title: "后到编辑-应被拒", version: v }, { tenant: TENANT1, user: 2 })
    ]);
    const ok = [a.status, b.status].filter((s) => s === 200).length;
    expect(ok).toBe(1);
    expect(await titleOf(TICKET_EDIT_ID)).toBe("先到编辑");
  });

  it("v4 不带 version 的 PATCH 拒绝（422）", async () => {
    const r = await patch(`/api/tickets/${TICKET_EDIT_ID}`, { title: "缺版本字段" }, { tenant: TENANT1, user: USER1 });
    expect([400, 409, 422]).toContain(r.status);
  });

  it("v5 带正确 version 的编辑成功且 version +1（回归）", async () => {
    const v = await versionOf(TICKET_EDIT_ID);
    const r = await patch(`/api/tickets/${TICKET_EDIT_ID}`, { title: "正常编辑", version: v }, { tenant: TENANT1, user: USER1 });
    expect(r.status).toBe(200);
    expect(await versionOf(TICKET_EDIT_ID)).toBe(v + 1);
    expect(await titleOf(TICKET_EDIT_ID)).toBe("正常编辑");
  });
});
