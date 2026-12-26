// 合成种子（幂等：先清后灌，逐字节可复现）。
// SEED=20261225：4 租户、28 客服（每租户 6 名 + 2 admin）、240 工单、
// 1200 事件（每工单平均 5 条，刻意造同毫秒并列）、300 评论。
// 为什么全合成：AC5 要求不含真实客户数据；同毫秒事件是缺陷 e1 的触发点。
import pg from "pg";
import { mkRandom } from "./seedgen.mjs";

const SEED = Number(process.env.SEED || 20261225);
const rand = mkRandom(SEED);

const DB = process.env.PGDATABASE || "ticketkit";
const client = new pg.Client({
  host: process.env.PGHOST || "127.0.0.1",
  port: Number(process.env.PGPORT || 5433),
  user: process.env.PGUSER || "postgres",
  password: process.env.PGPASSWORD || "clawhunt123",
  database: DB,
  application_name: "ticketkit-seed"
});
await client.connect();

const T0 = Date.parse("2026-12-01T00:00:00Z");
const MIN = 60_000;
const ts = (ms) => new Date(T0 + ms).toISOString();

const tenants = ["acme", "globex", "initech", "umbrella"].map((code, i) => ({
  id: i + 1, code, name: `${code} 客服部`
}));

const users = [];
let uid = 0;
for (const t of tenants) {
  for (let i = 1; i <= 6; i++) {
    uid += 1;
    users.push({ id: uid, tenant_id: t.id, name: `${t.code}-agent${i}`, role: "agent" });
  }
  uid += 1;
  users.push({ id: uid, tenant_id: t.id, name: `${t.code}-admin`, role: "admin" });
}

const tickets = [];
const events = [];
const actions = [];
const comments = [];
let tid = 0, eid = 0, aid = 0, cid = 0;
const STATUSES = ["open", "handling", "resolved", "closed"];

for (let t = 0; t < 240; t++) {
  tid += 1;
  const tenant = tenants[t % 4];
  const pool = users.filter((u) => u.tenant_id === tenant.id && u.role === "agent");
  const assignee = pool[rand.int(pool.length)];
  const createdMin = rand.int(20 * 24 * 60);
  const status = STATUSES[rand.int(4)];
  tickets.push({
    id: tid, tenant_id: tenant.id,
    title: `工单 ${tenant.code}-${String(tid).padStart(4, "0")}：${pick(rand, [
      "无法登录后台", "导出报表缺列", "付款后订单未更新", "页面偶发 500",
      "附件上传失败", "搜索结果重复", "短信验证码收不到", "库存数字对不上"
    ])}（合成 ${tid}）`,
    status, priority: 1 + rand.int(5), assignee_id: assignee.id,
    version: 1 + rand.int(3), created_at: ts(createdMin * MIN)
  });
  // 每单 4~7 条事件。两类刻意样本（都落在租户 1 的工单上，tid≡1 mod 4）：
  //  A. tid%20==1：前 3 条同毫秒（同毫秒组内必须按 id 升序才稳定）；
  //  B. tid%20==9：第 3 条比前两条早 10 分钟发生但 id 更大（乱序到达样本）。
  const nEv = 4 + rand.int(4);
  const base = createdMin * MIN + rand.int(60) * MIN;
  const sameMs = tid % 20 === 1 ? 3 : 0;
  const reorderId = tid % 20 === 9 ? 2 : -1; // 该条时间往前拨 10 分钟，插入顺序仍靠后
  for (let e = 0; e < nEv; e++) {
    eid += 1;
    let at;
    if (e < sameMs) at = base;
    else if (e === reorderId) at = base - 10 * MIN;
    else at = base + (e + 1) * rand.int(30) * MIN + rand.int(59_999);
    events.push({
      id: eid, ticket_id: tid, tenant_id: tenant.id,
      type: pick(rand, ["created", "assigned", "commented", "status_changed", "escalated"]),
      payload: { seq: e }, created_at: new Date(T0 + at).toISOString()
    });
  }
  // 处置历史：与工单当前归属一致（基线如此；缺陷 b1 在转派路径上破坏它）
  aid += 1;
  actions.push({ id: aid, ticket_id: tid, tenant_id: tenant.id, actor_id: assignee.id, kind: "created", detail: "建单", created_at: ts(createdMin * MIN) });
  aid += 1;
  actions.push({ id: aid, ticket_id: tid, tenant_id: tenant.id, actor_id: assignee.id, kind: "assigned", detail: `指派给 ${assignee.name}`, created_at: ts(createdMin * MIN + MIN) });
}

for (let c = 0; c < 300; c++) {
  cid += 1;
  const tk = tickets[rand.int(tickets.length)];
  const author = users.filter((u) => u.tenant_id === tk.tenant_id)[rand.int(7)];
  comments.push({ id: cid, ticket_id: tk.id, author_id: author.id, body: `合成评论 ${cid}：已跟进，等待回复。`, created_at: ts(rand.int(20 * 24 * 60) * MIN) });
}

function pick(r, arr) { return arr[r.int(arr.length)]; }

await client.query("BEGIN");
await client.query("TRUNCATE events, comments, actions, tickets, users, tenants RESTART IDENTITY CASCADE");
for (const t of tenants) await client.query("INSERT INTO tenants(code,name) VALUES ($1,$2)", [t.code, t.name]);
for (const u of users) await client.query("INSERT INTO users(id,tenant_id,name,role) VALUES ($1,$2,$3,$4)", [u.id, u.tenant_id, u.name, u.role]);
for (const t of tickets) await client.query(
  "INSERT INTO tickets(id,tenant_id,title,status,priority,assignee_id,version,created_at,updated_at) VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$8)",
  [t.id, t.tenant_id, t.title, t.status, t.priority, t.assignee_id, t.version, t.created_at]
);
for (const a of actions) await client.query("INSERT INTO actions(id,ticket_id,tenant_id,actor_id,kind,detail,created_at) VALUES ($1,$2,$3,$4,$5,$6,$7)", [a.id, a.ticket_id, a.tenant_id, a.actor_id, a.kind, a.detail, a.created_at]);
for (const c of comments) await client.query("INSERT INTO comments(id,ticket_id,author_id,body,created_at) VALUES ($1,$2,$3,$4,$5)", [c.id, c.ticket_id, c.author_id, c.body, c.created_at]);
for (const e of events) await client.query("INSERT INTO events(id,ticket_id,tenant_id,type,payload,created_at) VALUES ($1,$2,$3,$4,$5,$6)", [e.id, e.ticket_id, e.tenant_id, e.type, JSON.stringify(e.payload), e.created_at]);
for (const [seq, val] of [["tenants_id_seq", 4], ["users_id_seq", users.length], ["tickets_id_seq", tickets.length], ["actions_id_seq", actions.length], ["comments_id_seq", comments.length], ["events_id_seq", events.length]]) {
  await client.query(`SELECT setval('${seq}', $1)`, [val]);
}
await client.query("COMMIT");

console.log(JSON.stringify({ seed: SEED, tenants: tenants.length, users: users.length, tickets: tickets.length, actions: actions.length, comments: comments.length, events: events.length }));
await client.end();
