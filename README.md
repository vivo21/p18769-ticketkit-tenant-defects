# ticketkit 题包（p18769）

多租户客服工单系统的五缺陷修复题。题面见 `TASK.md`，证据链见 `EVIDENCE.md`。

## 快速跑通

```bash
# 前置：PostgreSQL 17 @ 127.0.0.1:5433（postgres/clawhunt123）
npm install && npm --prefix web install
bash verifier/run.sh          # 32 例判分，全自动建库/迁移/种子/起服/停服
```

## 分支导览

- `main`：初始 workspace（含五缺陷）＋判分器。判分 19 红 / 13 绿。
- `solution-ref`：参考解（行锁 + version 校验 + 租户强制 + total 直数 + 二级排序键）。32/32。
- `alt-ref`：第二正确实现（乐观 CAS、窗口函数 total）。32/32。
- `evade-1/2/3`：半吊子修复样本，分别恰好红 {s4,s5} / {b2,b4} / {e2}。

`main` 分支带 `solution/fix.patch` 与 `alt/fix.patch`，`git apply` 后直接判分。

## 目录

```
server.ts            Express 5 + TS 单文件服务（五缺陷/修复都在此文件）
migrations/          001_ticketkit.sql（六表结构）
scripts/migrate.js   建库+迁移
scripts/seed.mjs     合成种子（seed=20261225，幂等）
web/                 React 18 前端（列表/转派/编辑/冲突提示）
verifier/            32 例判分器（6 test + harness + global-setup + run.sh）
evidence/            各分支判分台账 JSON；verify-2027-01-02.md 与 verify-2027-01-02/
                     为订单消息 #7298 的独立运行验证记录与脱敏日志（2027-01-02）
solution/ alt/       补丁通道（main 分支）
```
