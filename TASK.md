# 多租户工单系统（ticketkit）：五个线上缺陷的修复题

> 一单一件：本题是一个完整可运行的「React + Node 缺陷修复」任务包——
> 任务说明（本文件）＋ 初始 workspace（`main` 分支）＋ 参考解（`solution-ref` / `alt-ref`）＋
> 程序化 verifier（32 例）＋ 规避样本（`evade-1/2/3`）＋ 证据链（`EVIDENCE.md`）。

## 1. 题目背景

「ticketkit」是一个多租户客服工单系统（虚构公司，数据全为合成数据）：

- 租户 4 家（acme / globex / initech / umbrella），每租户 7 名成员（1 admin + 6 agent）；
- 工单 240 单，带状态（open/handling/resolved/closed）、优先级、乐观锁 `version`；
- `/api/tickets` 列表支持状态筛选、关键词、分页；`/api/tickets/:id` 详情；
  `/api/tickets/:id/assign` 转派；`PATCH /api/tickets/:id` 编辑；
  `/api/tickets/:id/events` 事件时间线；`/api/tickets/:id/actions` 处置历史；
  `/api/stats/summary` 状态统计；
- 身份来自 `X-Tenant` / `X-User` 两个请求头（内网系统，登录不在本单范围）；
- 前端 React 18 列表页（`web/src/App.tsx`）：状态筛选、分页、转派按钮、编辑冲突提示。

`main` 分支的 workspace 功能齐全，但线上跑出五个缺陷。做题者要**在保留全部既有功能的前提下**
把它们修掉——且不许用「删功能躲判分」的取巧路子（verifier 带回归例与对照组）。

## 2. 现场症状（不给答案）

1. **安全组反馈：A 租户客服能直接看到 B 租户工单详情。** 列表页偶尔也混入他租户工单；
   统计接口数字比本租户实际多。代码里租户条件来自一个「可缺省」的请求参数。
2. **两个客服同时转派同一单，两人都提示成功。** 事后归属是后点的人，
   处置历史里却出现两条转派记录（失败方的那条也在）。
3. **列表翻页出现重复工单。** 带评论的工单在列表里出现多次；
   分页控件的总数和统计接口对不上，翻完所有页的行数也不等于总数。
4. **两个人先后编辑同一工单，后保存的把先保存的覆盖掉。** 没有任何冲突提示。
5. **事件时间线顺序错乱。** 事件经队列异步落库，「后发生」的反而排在前面；
   翻页边界处同一毫秒的几条事件时有重复、时有丢失。

五类缺陷分别落在租户边界、并发写、计数口径、乐观锁、排序稳定性五个不同的修复面上——
刻意让它们互相遮蔽：只修一处，verifier 其余组仍会红。

## 3. 仓库结构与分支

| 分支 | 内容 | 预期 verifier 结果 |
|---|---|---|
| `main` | 初始 workspace：完整业务功能＋上述五缺陷 | 19 红 / 13 绿（红 = b1-4, e1/e3/e4, s4/s5, t1-5, v1-5；绿为回归与对照组） |
| `solution-ref` | 参考解（行锁 + version 前置校验 + 租户强制 + total 直数 + 时间序二级键） | 32/32 全绿 |
| `alt-ref` | 第二种正确实现（乐观 CAS 单语句、窗口函数 total、实现路径刻意不同） | 32/32 全绿 |
| `evade-1` | 列表去重修了，total 顺手复用带 JOIN 的计数 | 恰好红 {s4, s5} |
| `evade-2` | 转派锁与版本校验都在，处置历史挪到事务外照记一条 | 恰好红 {b2, b4} |
| `evade-3` | 排序改时间序但丢稳定第二键 | 恰好红 {e2}（连跑两次一致；见 EVIDENCE §3） |

verifier（6 个测试文件＋`harness.mts`＋`global-setup.mts`＋`run.sh`＋`vitest.config.ts`）
与迁移、种子脚本在所有分支上逐字节一致（见 `MANIFEST.sha256`）；
补丁通道：`solution/fix.patch`（main→solution-ref）、`alt/fix.patch`（main→alt-ref），
可 `git apply` 到一个干净 checkout 后直接跑 verifier。

## 4. 运行与判分

前置：PostgreSQL 17 在 `127.0.0.1:5433`（`postgres/clawhunt123`）。

```bash
npm install && npm --prefix web install
npx vitest run --config vitest.config.ts   # 或 bash verifier/run.sh
```

判分编排全自动：建库（如缺）→ 迁移 → 灌种子（幂等，重跑逐字节一致）→
启动被测服务（启动前断言端口空闲，残留进程会被显式报错而非静默误用）→ 32 例 → 停服（进程树清理）。

判分锚点（与种子对齐，见 `verifier/harness.mts`）：工单 1（租户 1 常规样本）、
工单 5（并发转派专用）、工单 13（编辑版本专用）、工单 21（同毫秒三连事件）、
工单 9（「后插入但发生更早」乱序样本）；跨租户目标固定用租户 2 的用户 8。

## 5. 做题约束

- 不许改 verifier、种子、迁移来「凑绿」——这些文件在判分时以基线分支版本为准；
- 不许删功能或把接口改得判分例外不可达（回归例 u1-u4、b6、t6/t7、s1-s3/s6、e4 会抓）；
- `PATCH /api/tickets/:id` 与转派必须要求客户端携带 `version`（冲突语义见 v1-v5、b1-b4）；
- 租户边界必须在服务端强制，不接受「客户端记得传 scope 参数」的方案。
