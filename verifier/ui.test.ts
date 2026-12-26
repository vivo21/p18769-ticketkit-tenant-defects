// @vitest-environment jsdom
// AC3 组六：前端与回归 4 例。App 直接 import 源码（Vite 由 vitest 内置处理），
// fetch 用桩：GET 列表回固定数据，PATCH 编辑回 409 —— 冲突提示必须弹出。
import { beforeEach, describe, expect, it, vi } from "vitest";
import React from "react";
import { createRoot } from "react-dom/client";
import { act } from "react-dom/test-utils";
import { App } from "../web/src/App";

// React 18 要求显式声明 act 环境，否则 act() 只警告不排队刷新。
(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

function stubFetch(patchesStatus: number) {
  const calls: { url: string; method: string }[] = [];
  vi.stubGlobal(
    "fetch",
    vi.fn(async (url: string, init?: { method?: string }) => {
      const u = String(url);
      calls.push({ url: u, method: init?.method || "GET" });
      const json = (data: unknown, status = 200) =>
        new Response(JSON.stringify({ code: status === 200 ? 0 : status, data, msg: "stub" }), {
          status,
          headers: { "content-type": "application/json" }
        });
      if (u.includes("/api/tickets?")) {
        return json({
          items: [
            { id: 11, tenant_id: 1, title: "工单十一", status: "open", priority: 3, version: 2, created_at: "2026-12-02T00:00:00Z" },
            { id: 12, tenant_id: 1, title: "工单十二", status: "open", priority: 2, version: 1, created_at: "2026-12-02T01:00:00Z" }
          ],
          total: 12,
          page: 1,
          page_size: 10
        });
      }
      if (init?.method === "PATCH") {
        if (patchesStatus === 409) return json(null, 409);
        return json({ id: 11, version: 3 });
      }
      if (u.includes("/events")) return json({ items: [], page: 1, page_size: 20 });
      if (u.includes("/actions")) return json([]);
      return json(null);
    })
  );
  return calls;
}

function renderApp() {
  const el = document.createElement("div");
  document.body.appendChild(el);
  const root = createRoot(el);
  act(() => root.render(React.createElement(App)));
  return { el, root };
}

const q = (sel: string) => document.querySelector(sel);

describe("前端交互", () => {
  beforeEach(() => {
    document.body.innerHTML = "";
    vi.restoreAllMocks();
  });

  it("u1 编辑收到 409 时弹出冲突提示", async () => {
    stubFetch(409);
    const { root } = renderApp();
    await act(async () => {
      await vi.dynamicImportSettled?.();
      await new Promise((r) => setTimeout(r, 50));
    });
    // 打开第一单
    await act(async () => {
      (q('[data-testid="open-11"]') as HTMLElement).click();
    });
    // 点保存 → 409 → conflict-banner 出现
    await act(async () => {
      (q('[data-testid="save-title"]') as HTMLElement).click();
      await new Promise((r) => setTimeout(r, 50));
    });
    expect(q('[data-testid="conflict-banner"]')).not.toBeNull();
    act(() => root.unmount());
  });

  it("u2 转派请求进行中按钮禁用（防连点）", async () => {
    stubFetch(200);
    const { root } = renderApp();
    await act(async () => {
      await new Promise((r) => setTimeout(r, 50));
    });
    await act(async () => {
      (q('[data-testid="open-11"]') as HTMLElement).click();
    });
    let pending = false;
    vi.mocked(globalThis.fetch).mockImplementationOnce(async () => {
      pending = true;
      await new Promise((r) => setTimeout(r, 30));
      return new Response(JSON.stringify({ code: 0, data: { id: 11, assignee_id: 2 }, msg: "ok" }), {
        status: 200,
        headers: { "content-type": "application/json" }
      });
    });
    // 同步 act 内点击并立即 flush：setAssignPending(true) 提交后、
    // 假 fetch（30ms）未落定期间读取禁用态。
    act(() => {
      (q('[data-testid="assign-btn"]') as HTMLElement).click();
    });
    const btn = q('[data-testid="assign-btn"]') as HTMLButtonElement;
    expect(btn.disabled).toBe(true);
    await act(async () => {
      await new Promise((r) => setTimeout(r, 60));
    });
    expect(btn.disabled).toBe(false);
    act(() => root.unmount());
  });

  it("u3 切换状态筛选后页码回第 1 页", async () => {
    stubFetch(200);
    const { root } = renderApp();
    await act(async () => {
      await new Promise((r) => setTimeout(r, 50));
    });
    await act(async () => {
      (q('[data-testid="next"]') as HTMLElement).click();
    });
    expect(q('[data-testid="page-indicator"]')?.textContent).toContain("第 2 页");
    await act(async () => {
      const sel = q('[data-testid="status-filter"]') as HTMLSelectElement;
      sel.value = "open";
      sel.dispatchEvent(new Event("change", { bubbles: true }));
      await new Promise((r) => setTimeout(r, 50));
    });
    expect(q('[data-testid="page-indicator"]')?.textContent).toContain("第 1 页");
    act(() => root.unmount());
  });

  it("u4 列表首屏渲染工单行（基线也通过的回归例）", async () => {
    stubFetch(200);
    const { root } = renderApp();
    await act(async () => {
      await new Promise((r) => setTimeout(r, 50));
    });
    expect(q('[data-testid="ticket-row-11"]')).not.toBeNull();
    expect(q('[data-testid="ticket-row-12"]')).not.toBeNull();
    act(() => root.unmount());
  });
});
