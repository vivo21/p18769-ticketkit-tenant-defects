-- p18769 ticketkit 初始结构（幂等：IF NOT EXISTS）。
-- 五缺陷题面的 schema 层是“干净的”：缺陷都在应用层查询/事务写法上，
-- 这样参考解的修复（条件 UPDATE、复合排序键）不需要改表也能落地；
-- 第二实现（RLS/advisory lock）走 alt-ref 分支，额外迁移在 alt 分支内提供。

CREATE TABLE IF NOT EXISTS tenants (
  id   serial PRIMARY KEY,
  code text UNIQUE NOT NULL,
  name text NOT NULL
);

CREATE TABLE IF NOT EXISTS users (
  id        serial PRIMARY KEY,
  tenant_id integer NOT NULL REFERENCES tenants(id),
  name      text NOT NULL,
  role      text NOT NULL CHECK (role IN ('agent', 'admin')),
  UNIQUE (tenant_id, name)
);

CREATE TABLE IF NOT EXISTS tickets (
  id          serial PRIMARY KEY,
  tenant_id   integer NOT NULL REFERENCES tenants(id),
  title       text NOT NULL,
  status      text NOT NULL DEFAULT 'open' CHECK (status IN ('open', 'handling', 'resolved', 'closed')),
  priority    integer NOT NULL DEFAULT 3,
  assignee_id integer REFERENCES users(id),
  version     integer NOT NULL DEFAULT 1,
  created_at  timestamptz NOT NULL DEFAULT now(),
  updated_at  timestamptz NOT NULL DEFAULT now()
);

CREATE TABLE IF NOT EXISTS actions (
  id        serial PRIMARY KEY,
  ticket_id integer NOT NULL REFERENCES tickets(id),
  tenant_id integer NOT NULL REFERENCES tenants(id),
  actor_id  integer NOT NULL REFERENCES users(id),
  kind      text NOT NULL,
  detail    text,
  created_at timestamptz NOT NULL DEFAULT now()
);

CREATE TABLE IF NOT EXISTS comments (
  id        serial PRIMARY KEY,
  ticket_id integer NOT NULL REFERENCES tickets(id),
  author_id integer NOT NULL REFERENCES users(id),
  body      text NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now()
);

CREATE TABLE IF NOT EXISTS events (
  id         serial PRIMARY KEY,
  ticket_id  integer NOT NULL REFERENCES tickets(id),
  tenant_id  integer NOT NULL REFERENCES tenants(id),
  type       text NOT NULL,
  payload    jsonb,
  created_at timestamptz NOT NULL
);

-- 基线只有 created_at 单列索引：同毫秒并列时排序不确定，
-- 反例（同毫秒三事件）与翻页边界用例因此可区分基线与修复。
CREATE INDEX IF NOT EXISTS idx_events_ticket_time ON events (ticket_id, created_at);
CREATE INDEX IF NOT EXISTS idx_tickets_tenant ON tickets (tenant_id);
CREATE INDEX IF NOT EXISTS idx_actions_ticket ON actions (ticket_id);
