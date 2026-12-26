// ticketkit 工单后台前端（React 18 + Vite）。
// 关键锚点（verifier 前端用例按 data-testid 断言）：
//   status-filter / page-indicator / assign-btn / conflict-banner / ticket-row-<id>
// 冲突提示：编辑请求收到 409 时弹出 conflict-banner（基线服务端不会 409，
// 该用例只在 solution-ref / alt-ref 变绿——这正是 d4 的前端侧验收）。
import React, { useEffect, useState } from "react";
import { api, Ticket } from "./api";

export function App() {
  const [q, setQ] = useState("");
  const [status, setStatus] = useState("");
  const [page, setPage] = useState(1);
  const [items, setItems] = useState<Ticket[]>([]);
  const [total, setTotal] = useState(0);
  const [selected, setSelected] = useState<Ticket | null>(null);
  const [conflict, setConflict] = useState(false);
  const [assignPending, setAssignPending] = useState(false);
  const [titleDraft, setTitleDraft] = useState("");

  useEffect(() => {
    api
      .list({ q, status, page, page_size: 10 })
      .then((r) => {
        setItems(r.items);
        setTotal(r.total);
      })
      .catch(() => undefined);
  }, [q, status, page]);

  // 筛选变化必须回第 1 页：否则第 3 页改筛选会打到空页（历史投诉）
  function onFilterChange(next: string) {
    setStatus(next);
    setPage(1);
  }

  async function openTicket(t: Ticket) {
    setSelected(t);
    setTitleDraft(t.title);
    setConflict(false);
  }

  async function saveTitle() {
    if (!selected) return;
    try {
      const r = await api.edit(selected.id, { title: titleDraft, version: selected.version });
      setSelected({ ...selected, title: titleDraft, version: r.version });
      setConflict(false);
    } catch (e) {
      if ((e as { status?: number }).status === 409) setConflict(true);
    }
  }

  async function assignNext() {
    if (!selected) return;
    setAssignPending(true);
    try {
      await api.assign(selected.id, (selected.id % 6) + 1, selected.version);
    } catch {
      /* 冲突提示走 conflict-banner，转派失败本单不在前端展开 */
    } finally {
      setAssignPending(false);
    }
  }

  return (
    <div>
      <h1>ticketkit 工单</h1>
      <input data-testid="search" value={q} onChange={(e) => setQ(e.target.value)} />
      <select data-testid="status-filter" value={status} onChange={(e) => onFilterChange(e.target.value)}>
        <option value="">全部</option>
        <option value="open">open</option>
        <option value="handling">handling</option>
        <option value="resolved">resolved</option>
        <option value="closed">closed</option>
      </select>
      <span data-testid="page-indicator">第 {page} 页 / 共 {total} 单</span>
      <ul data-testid="ticket-list">
        {items.map((t) => (
          <li key={t.id} data-testid={`ticket-row-${t.id}`}>
            <button data-testid={`open-${t.id}`} onClick={() => openTicket(t)}>
              {t.title}（{t.status}）
            </button>
          </li>
        ))}
      </ul>
      <div>
        <button data-testid="prev" onClick={() => setPage((p) => Math.max(1, p - 1))}>
          上一页
        </button>
        <button data-testid="next" onClick={() => setPage((p) => p + 1)}>
          下一页
        </button>
      </div>
      {selected && (
        <section data-testid="detail">
          <h2>{selected.title}</h2>
          <input data-testid="title-draft" value={titleDraft} onChange={(e) => setTitleDraft(e.target.value)} />
          <button data-testid="save-title" onClick={saveTitle}>
            保存
          </button>
          {conflict && (
            <div data-testid="conflict-banner">该工单已被他人更新，请刷新后重试。</div>
          )}
          <button data-testid="assign-btn" disabled={assignPending} onClick={assignNext}>
            转派
          </button>
          <Timeline id={selected.id} />
        </section>
      )}
    </div>
  );
}

function Timeline({ id }: { id: number }) {
  const [events, setEvents] = useState<{ id: number; type: string; created_at: string }[]>([]);
  useEffect(() => {
    api
      .events(id, 1, 20)
      .then((r) => setEvents(r.items))
      .catch(() => undefined);
  }, [id]);
  return (
    <ol data-testid="timeline">
      {events.map((e) => (
        <li key={e.id} data-testid={`event-${e.id}`}>
          {e.created_at} · {e.type}
        </li>
      ))}
    </ol>
  );
}
