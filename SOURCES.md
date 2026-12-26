# 来源与授权说明（SOURCES）

## 1. 自写内容

- 全部业务源码（`server.ts`、`web/src/*`）、verifier 9 个文件
  （6 个测试文件 + `harness.mts` + `global-setup.mts` + `run.sh`）＋ `vitest.config.ts`、
  迁移 `migrations/001_ticketkit.sql`、种子 `scripts/seed.mjs`、`scripts/migrate.js`、
  文档与补丁：均为本题构建时自行编写，无复制粘贴的第三方代码。
- 业务设定（租户名 acme/globex/initech/umbrella、工单文案、用户命名）：虚构；
  种子数据全部由 `scripts/seed.mjs`（seed=20261225）程序生成，不含任何真实数据。

## 2. 第三方依赖与许可证（按已安装版本核对）

版本与许可证直接读取自 `node_modules/<pkg>/package.json`（命令见 EVIDENCE.md §0）：

| 包 | 版本 | 许可证 | 用途 |
|---|---|---|---|
| express | 5.1.0 | MIT | HTTP 服务 |
| pg | 8.13.1 | MIT | PostgreSQL 客户端 |
| typescript | 5.7.2 | Apache-2.0 | 类型检查 |
| tsx | 4.19.2 | MIT | 直接运行 TS 服务 |
| vitest | 2.1.8 | MIT | 判分框架 |
| jsdom | 25.0.1 | MIT | UI 用例 DOM 环境 |
| react / react-dom | 18.3.1 | MIT | 前端与 UI 判分 |
| vite | 5.4.11 | MIT | 前端构建（web/package.json 声明） |
| @vitejs/plugin-react | 4.3.4 | MIT | 前端构建插件 |
| @types/express 5.0.0 / @types/node 22.10.2 / @types/pg 8.11.10 / @types/react 18.3.12 / @types/react-dom 18.3.1 | — | MIT | 类型声明 |

说明：UI 判分不用 @testing-library，直接用 `react-dom/test-utils` 的 `act` +
原生 DOM 查询（见 `verifier/ui.test.ts` 头部注释），因此没有额外的测试库依赖。

## 3. 数据库

PostgreSQL 17.6 本机实例（127.0.0.1:5433）。口令 `clawhunt123` 是开发机测试口令，
不属于任何生产环境；题包内出现它是为了让判分编排零配置可跑（`verifier/harness.mts`
与 `scripts/seed.mjs` 均支持环境变量覆盖）。

## 4. 未使用

无字体、图标、图片、语料、外部 API 调用。前端样式为内联 CSS 字符串。
