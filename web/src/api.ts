// 前端 API 封装：租户与身份走请求头（与 server.ts identify 对齐）。
// 基线版没有冲突处理：PATCH 409 的分支在 solution-ref 的 web.patch 里加入。
export interface Ticket {
  id: number;
  tenant_id: number;
  title: string;
  status: string;
  priority: number;
  version: number;
  created_at: string;
}

const BASE = "/api";

function headers(): Record<string, string> {
  return {
    "content-type": "application/json",
    "x-tenant": localStorage.getItem("tk.tenant") || "1",
    "x-user": localStorage.getItem("tk.user") || "1"
  };
}

async function call<T>(path: string, init?: RequestInit): Promise<T> {
  const r = await fetch(BASE + path, { ...init, headers: { ...headers(), ...(init?.headers || {}) } });
  const body = await r.json();
  if (r.status >= 400) throw Object.assign(new Error(body.msg || "request failed"), { status: r.status, body });
  return body.data as T;
}

export const api = {
  list(params: { q?: string; status?: string; page?: number; page_size?: number; scope?: string }) {
    const qs = new URLSearchParams();
    for (const [k, v] of Object.entries(params)) if (v !== undefined && v !== "") qs.set(k, String(v));
    if (!qs.has("scope")) qs.set("scope", "tenant");
    return call<{ items: Ticket[]; total: number; page: number; page_size: number }>(`/tickets?${qs}`);
  },
  detail(id: number) {
    return call<Ticket>(`/tickets/${id}`);
  },
  events(id: number, page = 1, pageSize = 20) {
    return call<{ items: { id: number; type: string; created_at: string }[] }>(
      `/tickets/${id}/events?page=${page}&page_size=${pageSize}`
    );
  },
  actions(id: number) {
    return call<{ id: number; kind: string; actor_name: string | null; created_at: string }[]>(`/tickets/${id}/actions`);
  },
  assign(id: number, assigneeId: number, version: number) {
    return call<{ id: number; assignee_id: number }>(`/tickets/${id}/assign`, {
      method: "PATCH",
      // 转派也要带 version：服务端用行锁+版本校验挡住并发双写（修复 d2）
      body: JSON.stringify({ assignee_id: assigneeId, version })
    });
  },
  edit(id: number, patch: { title?: string; status?: string; priority?: number; version?: number }) {
    return call<{ id: number; version: number }>(`/tickets/${id}`, {
      method: "PATCH",
      body: JSON.stringify(patch)
    });
  }
};
