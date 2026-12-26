# 任务轨迹（trajectory）

构建顺序与关键决策记录，供审评复核「缺陷是刻意埋的、不是功能缺陷溢出」。

1. **题面设定**：多租户客服工单，五缺陷互遮（租户边界 / 并发写 / 计数口径 / 乐观锁 / 排序稳定）。
   选择「可程序化验收」的缺陷组合（R19 偏好）：每个缺陷都有直接断言（状态码、行数、序列、并发返回码）。
2. **基线（main）**：Express 5 + pg 8 单文件服务；缺陷位置在 server.ts 注释标定。
   前端 React 18 最小可用（列表 / 转派 / 编辑冲突提示 / 分页），只为 UI 回归例服务。
3. **种子（scripts/seed.mjs）**：mulberry32（seed=20261225）确定性生成；
   刻意样本——工单 21 同毫秒三连事件、工单 9 「后插入但发生更早」乱序、
   评论分布使 JOIN 放大真实存在（租户1 60→82）。
   踩坑修正：初版锚点（tid%20）落在别的租户，改为 tid≡1 mod 4 归租户 1。
4. **verifier 32 例**：五缺陷组 24 例 + 回归/对照 8 例（t6/t7、b5/b6、e2、s1/s2/s3/s6、u1-u4 中部分复用）。
   期望值来源独立于被测实现：DB 直查、双连接真并发、JOIN/直数双口径对账。
5. **基线判分账**：19 红 / 13 绿；红集与缺陷一一对应。首轮 UI 四例「假红」
   是双 React 实例（web/node_modules 与根 node_modules），在 vitest 配置里 alias 强制单例修复；
   u2 假红是 act() 内断言时机问题，改同步 act 后断言。
6. **solution-ref**：行锁（FOR UPDATE）+ version 前置校验 + 租户强制 + total 直数 + (created_at,id) 二级键；32/32。
7. **alt-ref**：刻意不同路径——转派用单语句乐观 CAS（UPDATE ... WHERE version=$ 无显式锁）、
   total 用 COUNT(*) OVER() 窗口函数；同样 32/32。证明契约不是参考解自证。
8. **evade-1/2/3**：三种「半吊子修复」形态，实测红集 {s4,s5} / {b2,b4} / {e2}。
   evade-1 首轮假绿引出 harness 孤儿进程修复（见 EVIDENCE §3），六分支台账全部重跑。
9. **补丁通道**：solution/fix.patch、alt/fix.patch（main→两参考解，仅代码文件），
   主工作区与全新 clone 上 apply/-R 与判分均通过。
10. **文档五件套 + MANIFEST**：按 p19014 题包约定对齐；`.gitattributes` 保证跨平台 blob 一致。
