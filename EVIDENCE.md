# 证据链（EVIDENCE）

所有数字来自当场执行的命令与原始 JSON 台账（`evidence/*.json`），未做美化。
命令均可在本机逐条复跑。判分器与种子在所有分支逐字节一致（`MANIFEST.sha256` 可对账）。

## 0. 环境台账

| 项 | 实测值 | 复核命令 |
|---|---|---|
| Node.js | v22.23.4 | `node --version` |
| npm | 10.9.9 | `npm --version` |
| git | 2.55.0.windows.3 | `git --version` |
| PostgreSQL | 17.6 @ 127.0.0.1:5433（postgres/clawhunt123，测试口令见 SOURCES.md） | `netstat -ano \| grep 5433` |
| OS | Windows（Git Bash） | — |

依赖版本与许可证（读自 `node_modules/<pkg>/package.json`，与 SOURCES.md 一致）：
express 5.1.0 MIT / pg 8.13.1 MIT / react・react-dom 18.3.1 MIT / typescript 5.7.2 Apache-2.0 /
vitest 2.1.8 MIT / tsx 4.19.2 MIT / jsdom 25.0.1 MIT / vite（web）5.4.11 MIT。

## 1. 种子幂等与锚点核验

```bash
node scripts/seed.mjs   # 连跑两次，输出逐字节一致：
# {"seed":20261225,"tenants":4,"users":28,"tickets":240,"actions":480,"comments":300,"events":1332}
```

锚点抽查（node + pg 直查库，判分前完成）：

- 工单 21 存在同毫秒三连事件：
  `SELECT created_at,count(*) FROM events WHERE ticket_id=21 GROUP BY created_at HAVING count(*)>=3` → 1 组×3；
- 工单 9 乱序样本成立：按 id 升序 ≠ 按 (created_at,id) 升序（时间序首条 id 大于插入序首条）；
- 锚点工单 1/5/13/21/9 全部属租户 1（acme），租户 2 成员 id 8（globex-agent1）/14（admin）就位；
- JOIN 放大真实存在：租户 1 全量 `LEFT JOIN comments` 计数 82 vs 直数 60；
  handling 状态下多评论工单 23 单——s4/s5 的放大口径可复现。

## 2. 六分支判分台账（vitest JSON reporter 原文）

| 台账文件 | 分支 | 结果 | 红例集合 |
|---|---|---|---|
| `evidence/baseline-results.json` | `main` | 19 failed / 13 passed (32) | b1 b2 b3 b4 e1 e3 e4 s4 s5 t1 t2 t3 t4 t5 v1 v2 v3 v4 v5 |
| `evidence/solution-ref-results.json` | `solution-ref` | 32 passed (32) | — |
| `evidence/alt-ref-results.json` | `alt-ref` | 32 passed (32) | — |
| `evidence/evade-1-results.json` | `evade-1` | 30 passed / 2 failed (32) | s4 s5 |
| `evidence/evade-2-results.json` | `evade-2` | 30 passed / 2 failed (32) | b2 b4 |
| `evidence/evade-3-results.json` | `evade-3` | 31 passed / 1 failed (32) | e2 |

基线 13 个绿例是回归与对照组（t6/t7、b5/b6、e2、s1/s2/s3/s6、u1-u4），
不是基线「真本事」——它们钉的是边界与既有功能，防止做题者删功能凑绿。

红绿归因（基线）：t1-t5=d1（租户边界）；b1-b4=d2（并发双写）；s4/s5=d3（total 放大）；
v1-v5=d4（丢更新）；e1/e3/e4=d5（插入序当时间序）。无游离红例。

## 3. evade 红例稳定性

- `evade-1`：{s4, s5}。首轮曾「全绿」，排查发现 8140 端口挂着上一轮遗留的孤儿服务
  （`npx tsx` 经 shell 包装，`child.kill()` 只杀壳不杀 node 孙子），判分打在了旧代码上。
  修复 harness（启动前断言端口空闲、停服走 `taskkill /T` 进程树）后重跑，
  并将该修复 cherry-pick 到全部分支、**六分支台账全部在新 harness 下重新生成**。
- `evade-3`：{e2}，连跑两次一致（e3run1/e3run2 对账后删除临时文件）。
  e4 未红的原因如实记录：小 LIMIT 走 top-K 计划时同毫秒组顺序恰好与全量扫描一致，
  属执行计划巧合而非规避失效；e2 的翻页边界断言（page_size=2 跨页拼接不重不漏+同毫秒组连续升序）
  在小 LIMIT 下必然命中，因此红集稳定。

## 4. 补丁通道复验（main 工作区）

```bash
git apply solution/fix.patch   # 干净应用
# 判分：32 passed / 0 failed → evidence/ledger-main+fix-patch.json
git apply -R solution/fix.patch # exit 0

git apply alt/fix.patch         # 干净应用
# 判分：32 passed / 0 failed → evidence/ledger-main+alt-patch.json
git apply -R alt/fix.patch      # exit 0
```

## 5. 判分器一致性

六个分支上 `verifier/`（6 test + harness + global-setup + run.sh）、`vitest.config.ts`、
`scripts/seed.mjs`、`migrations/001_ticketkit.sql` 的 git blob 哈希集合一致。复核命令：

```bash
git ls-tree -r --format='%(objectname)' <分支> -- verifier migrations scripts vitest.config.ts | sort | sha256sum
# 六分支输出完全相同：002594c32269d847310bed4fabe9f12cabc19a3a3022b02b2fb6a30150d42c4a
```

做题者无法通过改判分文件获利。

## 6. 全新空目录 clone 复验

见 `SELF-CHECK.md` §3（独立 clone、非拷贝工作目录，三台账 + 种子幂等 + `npm ci` 全链路）。

## 7. 2027-01-02 独立运行验证（订单消息 #7298 补证）

回应客诉助手消息 #7298：全新空目录、匿名 https clone（受验版本 `4173f2b`）上独立重跑全部 8 个判分场景，
结果与本文件 §2 台账逐例一致（main 19 红/13 绿红集逐例一致；两补丁通道各 32/32 且 `git apply -R` 可逆；
solution-ref / alt-ref 各 32/32；evade-1 恰红 {s4,s5}、evade-2 恰红 {b2,b4}、evade-3 恰红 {e2}）。

- 验证记录（环境版本、复现步骤、预期 vs 实际、文件/行号地图、脱敏说明、买家复验方法）：
  `evidence/verify-2027-01-02.md`
- 脱敏运行日志 9 份：`evidence/verify-2027-01-02/{env,main,main-solution-patch,main-alt-patch,
  solution-ref,alt-ref,evade-1,evade-2,evade-3}.log`
- 本次只新增证据与文档：代码、verifier、种子、迁移、依赖零改动；MANIFEST 重生成。
