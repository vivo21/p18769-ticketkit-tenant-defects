import { fileURLToPath } from "node:url";
import { defineConfig } from "vitest/config";

// 判分器专用配置：globalSetup 建库灌数起服；测试文件按字母序串行，
// 共享 provide("ds") 注入的判分状态。前端用例文件自带 jsdom 环境注释。
export default defineConfig({
  // web/ 自带依赖装过 react，若放任解析会出现两份 React 实例，
  // UI 用例的 useState 会读到 null——这是环境错配不是缺陷。强制单例。
  resolve: {
    alias: {
      react: fileURLToPath(new URL("./node_modules/react", import.meta.url)),
      "react-dom": fileURLToPath(new URL("./node_modules/react-dom", import.meta.url))
    }
  },
  test: {
    include: ["verifier/**/*.test.ts"],
    globalSetup: ["./verifier/global-setup.mts"],
    pool: "threads",
    fileParallelism: false,
    sequence: { concurrent: false },
    testTimeout: 30000,
    hookTimeout: 120000
  }
});
