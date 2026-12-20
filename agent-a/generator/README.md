# UI-Audit Data Generator (Agent A)

可复现的 UI 视觉缺陷合成数据生成器、像素级参考修复回放器与独立只读校验器。

## 环境要求

- Node.js `>= 20.0.0`（已在 Windows Node.js `v24.16.0` + Chromium `159` 实测通过）
- Playwright Chromium（或本机 Chrome/Edge，可通过 `PLAYWRIGHT_CHROMIUM_EXECUTABLE_PATH` 指定）

## 标准可复现命令

在 `agent-a/generator/` 目录下运行：

```bash
npm ci
npx playwright install chromium
npm test
npm run pilot
npm run generate -- --seed 42 --config config/v1.json
npm run demo
npm run verify -- --root ../data/v1
```

> **冻结保护机制**：若目标目录已存在 `splits.json`，`npm run generate` 默认写入带时间戳的新目录 `../data/v1_run_<timestamp>`，避免误覆盖已冻结数据集；仅在显式传入 `--force` 时才允许覆盖。

## 模块结构

- `config/pilot.json`、`config/v1.json`：随机种子、模板家族划分、视口列表与判定阈值配置
- `sources/manifest.json`：全部 23 套原创 MIT 模板（2 套先导 + 21 套正式）来源、许可与 SHA-256 记录
- `src/templates.cjs`：23 套独立布局家族、8 套主题色板、中英双语语料与确定性本地 PNG 图形合成
- `src/quality.cjs`：WCAG 2.2 SC 1.4.3 对比度计算与 5 类缺陷纯函数判定器、双缺陷四态干扰检测
- `src/injector.cjs`：Playwright 隔离渲染（禁外网、DPR=1、等待字体与图像解码及 2 帧稳定）、两层墨迹像素核验、同故障页独立 `reference.css` 回放与零像素差校验
- `src/hash.cjs`：SHA-256 与 64-bit dHash 感知哈希去重、跨集合模板泄漏检测
- `src/schema.cjs`：三人共用接口 v1 严格校验（枚举、整数像素框、排序、禁用精确色比/选择器断言、文件名脱敏）
- `scripts/generate.cjs`：先导集与正式 v1 数据集生成入口
- `src/demo-pages.cjs` 定义 12 个演示专用页面，与先导模板分开维护。
- `scripts/build-demo.cjs` 构建 15 个演示样例，含正常对照。[复现与校验说明](../demo/README.md)
- `test/gallery.test.cjs` 核对图库与正式 v1 三个分区的清单、模板家族及图片指纹。
- `scripts/verify.cjs`：独立只读磁盘校验器（发现任何违规非零退出）
- `test/generator.test.cjs`：20 项单元测试，覆盖全部核心边界与反例
