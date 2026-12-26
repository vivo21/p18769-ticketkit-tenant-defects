# 自查报告（SELF-CHECK，R1 冻结前）

自查时间：2026-12-26（本机）。结论：**判分链与交付物自洽，待主人放行。**

## 1. 测试能拦住缺陷（反向验证）

同一套 verifier 在 `main`（缺陷基线）上跑：**19 红**，红集
{b1-4, e1/e3/e4, s4/s5, t1-5, v1-5} 与五个缺陷一一对应、无游离红例
（`evidence/baseline-results.json`）。期望值不是由参考解自证生成的：
- events 组期望序直接查 DB（`ORDER BY created_at ASC, id ASC`），与 server 实现无关；
- stats 组期望值直接查库（直数 vs JOIN 两种口径都当场核了数：租户1 60 vs 82）；
- concurrency 组用两条独立连接真并发（非 mock）。

## 2. 数字当场回读

本文件与 TASK/EVIDENCE 里的每个数字都来自当场命令，台账 JSON 均入库：
基线台账与两份补丁复验台账在本分支 `evidence/` 下；其余五份分支台账在各分支
`evidence/<分支名>-results.json`（solution-ref / alt-ref / evade-1 / evade-2 / evade-3），
均可逐条 `node -e require(...)` 回读。

## 3. 全新空目录 clone 复验（AC2）

目录 `deliverables/_p18769-clone-check`（`git clone -b main`，非拷贝工作目录）：

- `MANIFEST.sha256` 按入库 blob 生成；全新 clone 上 `sha256sum -c` 39 个文件全部 OK
  （`.gitattributes` 生效，checkout 落盘即 LF；曾因本机 `core.autocrlf=true` 踩坑，见 §6.4）；
- `npm ci`：exit 0，added 205 packages in 7s；
- 种子连跑两次逐字节一致：`{"seed":20261225,"tenants":4,"users":28,"tickets":240,"actions":480,"comments":300,"events":1332}`；
- 台账 A（main 本体）：`32 tests, 13 passed, 19 failed`，红集与主工作区完全一致；
- 台账 B（`git apply solution/fix.patch`）：`32 passed (0 failed)`，`git apply -R` exit 0；
- 台账 C（`git apply alt/fix.patch`）：`32 passed (0 failed)`，`git apply -R` exit 0。

## 4. 判分器不可被做题者改动

六分支上 `verifier/*`、`vitest.config.ts`、`scripts/seed.mjs`、
`migrations/001_ticketkit.sql` 的 blob 哈希集合一致。复核命令与实测值：

```bash
git ls-tree -r --format='%(objectname)' <分支> -- verifier migrations scripts vitest.config.ts | sort | sha256sum
# 六分支（main/solution-ref/alt-ref/evade-1/evade-2/evade-3）输出完全相同：
# 002594c32269d847310bed4fabe9f12cabc19a3a3022b02b2fb6a30150d42c4a
```
`.gitattributes`（`* text=auto eol=lf`）已 cherry-pick 到六分支，跨平台 checkout 逐字节一致。

## 5. 反规避样本红得精确

- evade-1（total 复用 JOIN 计数）→ 恰好红 {s4, s5}；
- evade-2（审计历史挪事务外）→ 恰好红 {b2, b4}；
- evade-3（排序丢稳定第二键）→ 恰好红 {e2}，连跑两次一致；e4 未红的原因
  （执行计划巧合）已在 server.ts 头注与 EVIDENCE §3 如实说明。

## 6. 途中修复的工程问题（影响判分可信度，已根治）

1. **孤儿服务假绿**：`npx tsx` 经 shell 包装，`child.kill()` 只杀壳不杀 node 孙子，
   残留旧服务使 evade-1 首轮全绿。修复：global-setup 启动前断言端口空闲（孤儿显式报错），
   停服走 `taskkill /T` 进程树。修复以独立提交 cherry-pick 全分支，
   **六分支台账全部在新 harness 下重新生成**（此前的绿灯全部复核过）。
2. **种子锚点落错租户**（tid 20→租户4）：锚点统一到租户 1（tid≡1 mod 4），
   工单 21 同毫秒三连、工单 9 乱序样本经 SQL 直查核验成立。
3. **main 注释与代码不符**：d5 注释误写 `ORDER BY created_at 单列`，
   实际基线是 `ORDER BY id`，已更正（commit 536408d）。
4. **换行符指纹坑**：本机 `core.autocrlf=true` 使主工作区落盘 CRLF，
   首版 MANIFEST 按工作区文件哈希生成，全新 clone（LF）校验失败。
   修复：加 `.gitattributes`（`* text=auto eol=lf`）cherry-pick 六分支，
   MANIFEST 改按 `git cat-file blob` 入库内容生成；全新 clone 上校验 39/39 通过。

## 7. 文案与禁词

全文 grep：TASK 约定的工单禁词表三项零命中（含函数名、测试名、标题）。
UI 判分不依赖 mock 控制面板；`web/src/App.tsx` 无测试专用后门。

## 8. 已知边界（如实声明）

- 判分前提是本机 PostgreSQL 5433 可达；harness 支持环境变量覆盖，但跨机复验只在本机做过的环境下成立；
- `scripts/seedgen.mjs` 是种子的确定性随机工具库（被 seed.mjs 引用），非独立入口；
- 无构建产物一致性检查项：本单不交付 dist/（前端构建脚本 `npm run web:build` 存在但未纳入判分）。
