# UI-Audit 数据工程与验证文档（Agent A）

> **版本号**：`v1.0`（固定随机种子 `42`）  
> **数据许可证**：`MIT`（全部 23 套模板与确定性本地 PNG 图形均为本组原创，零外部网络请求、零第三方版权素材、零隐私/登录态截图）  
> **实际运行环境**：Windows · Node.js `v24.16.0` · Playwright `^1.51.1` · Chromium `159.0.8154.59` · `pngjs ^7.0.0`

---

## 1. 交付目录总览（位于 `agent-a/`）

```text
agent-a/
├── generator/                       可复现生成器、配置、来源清单、独立只读校验器、单元测试、依赖锁
│   ├── package.json & package-lock.json
│   ├── config/pilot.json            先导集配置（2 家族 × 5 类 + 2 条联调加样）
│   ├── config/v1.json               正式集配置（21 家族 × 100 张 = 2,100 张，seed=42）
│   ├── sources/manifest.json        23 套模板元数据、MIT 许可与模板源码 SHA-256
│   ├── src/                         rng / schema / quality / hash / png-utils / templates / injector / reports
│   ├── scripts/                     generate.cjs / verify.cjs / build-demo.cjs
│   └── test/generator.test.cjs      20 项单元测试（node:test）
├── data/v1/
│   ├── pilot.jsonl                  10 张先导样本（每类 2 张，供 B/C 坐标核对与试跑）
│   ├── dev_extra.jsonl              2 张联调加样（1 张正常图 + 1 张双缺陷图，单独存放）
│   ├── train.jsonl                  1,500 张训练集（15 个独立模板家族 f01–f15）
│   ├── val.jsonl                    300 张验证集（3 个独立模板家族 f16–f18）
│   ├── test.jsonl                   300 张封存测试集（3 个独立模板家族 f19–f21）
│   ├── images/                      全部无红框原图 PNG（命名 p0001..p0012, d0001..d2100，不暴露类别）
│   ├── evidence/<id>/               normal.png、fixed.png、annotated.png、inject.css、reference.css、measurements.json
│   ├── splits.json                  家族→集合映射、阈值快照、浏览器版本及全量 SHA-256 / dHash
│   └── external_app.schema.json     原生 App 外测集 JSON Schema（强制 css_hint=null）
├── demo/cases/
│   ├── index.json                   供 C 直接读取的 3 组已验证双缺陷回放索引（严格 7 字段）
│   └── <case-id>/                   input.png、normal.png、fixed.png、annotated.png、inject.css、reference.css、replay_verification.json
├── reports/data/
│   ├── distribution.md & summary.json     完整数据分布表（按划分、规则、视口、语言、21 家族）
│   ├── rejections.json                    生成阶段拒收记录（9 次精确重哈希重试，全部记录在案）
│   ├── dedup_report.json                  SHA-256 与跨集合 64-bit dHash 去重审计（全部为 0）
│   ├── spot_check_manifest.json & .md     分层抽检清单（210 张）与测试集复核队列（300 张）
│   ├── pilot_contact_sheet.html           先导集 4 列可视化核对表（正常 | 故障 | 标框 | 修复）
│   ├── sample_contact_sheet.html          21 家族代表样本 4 列可视化核对表（42 张）
│   └── external_app_status.md             原生 App 外测集采集与双人标注规范（诚实记录待办状态）
└── docs/data.md                     本文档
```

---

## 2. 实际运行命令与校验结果

在 `agent-a/generator/` 目录下按顺序执行以下可重复命令：

```bash
npm ci
npx playwright install chromium   # 若离线环境已装本机 Chrome/Edge，脚本自动检测回退并记录版本号
npm test
npm run pilot
npm run demo
npm run generate -- --seed 42 --config config/v1.json --force
npm run verify -- --root ../data/v1
```

> **防误覆盖保护**：若 `../data/v1/splits.json` 已存在且未传 `--force`，`npm run generate` 默认写入带时间戳的新版本目录 `../data/v1_run_<timestamp>`，避免覆盖已冻结数据集。

### 2.1 实测通过摘要

| 检查项 | 命令 / 入口 | 实测结果 |
|---|---|---|
| 单元测试 | `npm test` | **20 / 20 通过**（8 个测试套件，耗时 160 ms），覆盖黑白 21∶1、同色 1∶1、WCAG 阈值两侧（4.5∶1 / 3.0∶1 未四舍五入）、刚好接触文字、隐藏溢出/省略号排除、`object-fit: cover` 排除、无规则错位排除、越界/零面积框拒绝、双注入干扰拒绝、重复与泄漏审计、Contract v1 校验 |
| 先导与联调样例 | `npm run pilot` | **12 / 12 通过**（`pilot.jsonl` 10 张每类 2 张 + `dev_extra.jsonl` 1 张正常 + 1 张双缺陷，0 拒收） |
| 演示回放样例 | `npm run demo` | **3 / 3 通过**（3 组双缺陷回放用例，参考 CSS 回放均达 `diffPixels === 0`） |
| 正式数据集 v1 | `npm run generate -- --seed 42 --config config/v1.json --force` | **2,100 / 2,100 验收通过**（470.7 s，9 次精确重复候选触发拒收与确定性重试） |
| 独立只读磁盘校验 | `npm run verify -- --root ../data/v1` | **退出码 0（0 errors）**：重读磁盘 2,112 张 PNG + 3 组 Demo + 全部 JSONL 与 `splits.json` |

### 2.2 冻结清单与 SHA-256 校验值

| 文件 | 条数 | SHA-256 |
|---|---:|---|
| `data/v1/train.jsonl` | 1,500 | `30885da270c000e336aa2edd89001ec3e2a3e9faf9cf8e7ab93017aaa5ff92f8` |
| `data/v1/val.jsonl` | 300 | `fa50dae3b5b5297cc424d5e21b9deccc6360f092395afcde3981ff8fe4a456cc` |
| `data/v1/test.jsonl` | 300 | `af550cd8e98194d71fc92f9e7a141d9e2e9137c982b2507e4e8d42e5ffed271e` |
| `data/v1/pilot.jsonl` | 10 | `be720220c5f31422be2d8272672cae60cb9400e499140d6efad98e72986413b8` |
| `data/v1/dev_extra.jsonl` | 2 | `50e38f1f33f2eeee26710e3be96630dfff0e2e95b7a232bd5fb9d548233cc50e` |
| `demo/cases/index.json` | 3 | `885cf05d64661c475cd4ce0db9308c9b504c4c498a8562a05b55fe5b6bad903f` |
| `generator/src/templates.cjs` | 23 家族 | `2cedd440e99e3331e662cb4a09671a996a77e3662acf3d4476020eb8702bc715` |

---

## 3. 数据分布与模板家族隔离设计

### 3.1 为什么采用模板家族隔离？

如果同一套网页模板仅通过换色或改文案同时出现在训练集与测试集，视觉语言模型极易记住页面局部坐标与固定控件外观，导致测试分数虚高却无法泛化到未见过的新网页。本项目严格按**模板家族（family）先划分集合、再生成样本**：

- **训练集（15 个独立家族，`f01`–`f15`，1,500 张）**：电商结算、SaaS 看板、账号安全设置、新闻专栏阅读、商品详情、在线课程、敏捷协作看板、酒店预订、SaaS 定价、会议报名、云盘文件管理、工单支持、金融理财、外卖点餐、开发者 API 控制台。
- **验证集（3 个独立家族，`f16`–`f18`，300 张）**：采用与训练集完全不同的页面骨架——招聘职位 Hero + 侧边申请栏（`f16`）、暗/亮双翼分屏艺术画廊（`f17`）、门诊时段网格与双排挂号页（`f18`）。
- **测试集（3 个独立家族，`f19`–`f21`，300 张）**：采用与训练/验证集均不相交的页面骨架——开源发布上下双带页（`f19`）、智能家居 4 联遥测 + 3 列 Bento 控制台（`f20`）、居中悬浮卡片式调研向导页（`f21`）。
- **先导与演示（2 个独立家族，`pf01`–`pf02`）**：仅用于 `pilot.jsonl`、`dev_extra.jsonl` 与 `demo/cases/`，不计入任何正式评测集。

### 3.2 实际通过统计表

| 集合 | 独立家族 | 正常图 | 单缺陷图 | 双缺陷图 | 图片合计 | overlap | clipping | contrast | distortion | misalignment |
|---|---:|---:|---:|---:|---:|---:|---:|---:|---:|---:|
| `train` | 15 | 450 | 750 | 300 | **1,500** | 270 | 270 | 270 | 270 | 270 |
| `val` | 3 | 90 | 150 | 60 | **300** | 54 | 54 | 54 | 54 | 54 |
| `test` | 3 | 90 | 150 | 60 | **300** | 54 | 54 | 54 | 54 | 54 |
| **总计** | **21** | **630** | **1,050** | **420** | **2,100** | **378** | **378** | **378** | **378** | **378** |

- **视口均衡**：`390×844`（525 张）、`430×932`（525 张）、`1280×800`（525 张）、`1440×900`（525 张）——移动端 **1,050 张（50.0%）** / 桌面端 **1,050 张（50.0%）**。
- **双语覆盖**：中文 **1,253 张** / 英文 **847 张**，正文 14–17 CSS px 常规字重。
- **按规则正负分布（防止看到 `left_group` 就猜错位）**：
  - `rule = "none"`：1,092 张（正常 462、单缺陷 504、双缺陷 126、`element_misalignment` 严格为 **0**）。
  - `rule = "left_group"`：1,008 张（正常 168、单缺陷 546、双缺陷 294、其中含 `element_misalignment` 框 378 个，其余 630 张为无错位的正常或其他缺陷样本）。
- **易误报正常例（Hard Negatives）**：每家族 30 张正常图中包含合理 `text-overflow: ellipsis` 标签、合规浅灰文字（WCAG 4.75–5.45∶1）、等比 `object-fit: cover` 裁剪以及 `rule = "none"` 下的刻意居中/偏移按钮。

---

## 4. 标签来源、判定阈值与工程校准记录

### 4.1 渲染隔离与标签生成链路

1. **受控渲染**：每个样本在独立 Playwright `BrowserContext` 中渲染，`deviceScaleFactor: 1`，通过 `page.route` 拦截除 `data:` / `about:` 外的一切外部请求；等待 `document.fonts.ready`、全部 `<img>` `decode()` 及两帧 `requestAnimationFrame`，强制关闭动画、过渡与光标，固定 `window.scrollTo(0, 0)`，以 `fullPage: false, scale: "css"` 截取视口原图。
2. **五类缺陷判定与最终校准阈值**（`config/v1.json` 固化）：
   - **`text_overlap`**：`Range.getClientRects()` 行框交集满足宽 ≥ 12 px、高 ≥ 3 px、面积 ≥ 48 px²；再在交集区域内分别以 `visibility: hidden` 隐藏一层（保持布局不变），实测两层均贡献 ≥ 12 个非背景文字墨迹像素，彻底排除空白相交。
   - **`text_clipping`**：`overflow-x` 为 `hidden/clip`、排除 `text-overflow: ellipsis`、`scrollWidth - clientWidth >= 2 px`，且文本 `Range` 末字符右边界超出按钮内裁剪边界 ≥ 1 px。
   - **`low_contrast`**：按 WCAG 2.2 SC 1.4.3 未四舍五入精确计算相对亮度比；仅对已知纯色不透明底上的 14–17 px 常规静文本注入（正常 ≥ 4.6∶1，注入后严格落于 1.55–2.75∶1）。精确色比仅写入旁路 `evidence/<id>/measurements.json`，训练标签 `explanation` 中严禁出现任何精确比值或 CSS 类名。
   - **`image_distortion`**：使用本地确定性合成 PNG 图形（含圆环与网格参照），扣除边框与内边距得到内容区；排除 `cover`/`contain`/`scale-down`/`none`，仅在 `object-fit: fill` 且 $\max(r, 1/r) \ge 1.25$ 时标注内容区。
   - **`element_misalignment`**：仅在 `rule === "left_group"` 页面判定；正常态同组标题、正文与主按钮左边缘差 ≤ 2 px；注入后横向偏移 ≥ 24 px，且无兄弟元素碰撞、不出视口。
3. **双缺陷四态独立核验**：所有 420 张双缺陷样本均使用两个互异 DOM 节点，依次验证 `only A`、`only B`、`A + B`（重新测框且两框无重叠遮挡、无第三类副产物）、`undo A`、`undo B` 五种状态。
4. **独立参考 CSS 回放**：在保持 `inject.css` 挂载的**同一故障页**上加载独立的 `reference.css`，复测所有目标与邻近元素并截屏 `fixed.png`，强制校验 `diffPixels(normal.png, fixed.png) === 0`（严禁通过复制 `normal.png` 伪造修复图）。

### 4.2 工程排错实录（报告技术亮点素材）

1. **Blink 局部重绘 1-LSB 抗锯齿抖动排查**：在首批 `pilot` 闭环试产中，`text_clipping` 恢复校验暴露出 `recovery_pixel_mismatch: 79`（390×844 共 329,160 像素中有 79 个圆角抗锯齿边缘像素出现 RGB 1-LSB 偏差，如 `142` vs `143`），尽管所有 DOM 边界框完全一致。排查定位为中间态 `bug.png` 截图触发了 Blink/Skia 局部脏矩形图块缓存；在挂载 `reference.css` 后触发一次整帧重排重绘（不移除故障样式），全部 2,112 张样本与 3 组 Demo 均稳定达到 **`diffPixels === 0`（100% 像素级精确还原）**。
2. **跨集合感知哈希（dHash）防泄漏审计与架构升级**：首次全量生成时，64-bit dHash 审计拦截出大量跨集合近重复对，经人工比对原始截图发现不同家族在桌面端共用了相似的双栏网格与底部留白结构。据此将验证集（`f16`–`f18`）与测试集（`f19`–`f21`）升级为 6 套结构互不相交的真实网页布局（并针对性将 `f19` 与 `f16` 的两对残余近邻进一步隔离，最小跨集合汉明距离提升至 ≥ 5），最终在 2,100 张全量独立验证中实现 **跨集合家族交叉 = 0、SHA-256 重复 = 0、跨集合 dHash 近重复（Hamming ≤ 4）= 0**。

---

## 5. 给队友的交接入口

### 5.1 给 Agent B（模型与评估）
- **先导冒烟**：直接读取 `agent-a/data/v1/pilot.jsonl`（10 张）与 `agent-a/data/v1/dev_extra.jsonl`（正常 + 双缺陷），核对 `reports/data/pilot_contact_sheet.html` 中的像素框。
- **正式训练与评测**：读取 `agent-a/data/v1/{train,val,test}.jsonl` 与 `splits.json`。所有 `images/*.png` 均无红框、命名不含类别，坐标为原图整数像素 `[x1, y1, x2, y2]`（右下不含），按 `(y1, x1, type)` 排序。

### 5.2 给 Agent C（应用与交付）
- **内置回放样例**：读取 `agent-a/demo/cases/index.json`（含 3 组已通过零像素差复测的双缺陷网页样例，覆盖窄屏结算、桌面左对齐规则、文字重叠场景）。
- **展示边界**：仅将 `image` 与 `rule` 送入真实模型推理；用户点击“查看参考修复”后才读取 `normal`、`fixed` 与 `reference_css`，并明确标注“由数据生成器应用已知补丁后复测”，与模型预测建议分开呈现。

---

## 6. 尚未验证与待协作项（诚实清单）

严格遵守“未生成或未验证的部分明确记录，不编造通过记录”的原则，以下事项需在团队后续联调阶段完成：

1. **人工抽检与测试集逐图复核**：`reports/data/spot_check_manifest.json` 已按家族分层抽出 210 张（每家族 10 张，覆盖 5 类、正常、双缺陷与移动端）及全部 300 张 `test.jsonl` 复核队列，当前程序自动化校验均为 `PASSED`，人工复核字段如实标记为 `PENDING_HUMAN_REVIEW`，待 A/B/C 联合逐图抽检并填报分歧仲裁记录。
2. **原生 App 外测集（目标 20 张）**：需与 Agent C 共同采集有明确授权、完成脱敏的原生 App 截图并执行双人独立标框，规范与 Schema 见 `reports/data/external_app_status.md` 与 `data/v1/external_app.schema.json`。
3. **进阶实验（模型候选 CSS 独立回放）**：需在 Agent B 交付 `base` / `qlora` 真实预测结果后，按固定规则在离线副本上做唯一节点匹配与白名单 CSS 声明复测。
4. **最终报告 PDF 汇总**：本文档第 3–4 节与 `reports/data/distribution.md` 已就绪作为报告的数据工程章节，待 Agent B 交付实验结果章节、Agent C 交付系统与演示章节后统一汇总排版为最终 PDF。
