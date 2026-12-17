# UI-Audit 现场演示与交接指南（Agent C）

> 本文档对应 7 分钟课堂汇报中由 **C 负责的最后 3 分钟（4:00–7:00）** 实操演示、录屏预案及与 A/B 组员合流后的补全步骤。

## 1. 演示前环境核验（提前 5 分钟执行）

1. 在项目根目录激活虚拟环境并检查健康状态：
   - 正式演示（B 模型与权重就绪后）：
     ```bash
     UI_AUDIT_ENGINE=qlora UI_AUDIT_ADAPTER=runs/best .venv/bin/python -m uvicorn app.main:app --host 127.0.0.1 --port 8000
     ```
   - 联调预演（仅 C 端开发与界面核验时，页面会常驻醒目的「模拟数据」标识）：
     ```bash
     UI_AUDIT_ENGINE=mock .venv/bin/python -m uvicorn app.main:app --host 127.0.0.1 --port 8000
     ```
2. 验证健康接口与服务就绪：
   ```bash
   curl -s http://127.0.0.1:8000/api/v1/health
   ```
   确认 `ready` 为 `true`；正式演示时确认 `engine` 为 `qlora` 且 `model_loaded` 为 `true`。
3. 浏览器打开 `http://127.0.0.1:8000/`（推荐全屏 1280×720 或 1440×900），预加载一次样例使模型完成预热。

---

## 2. 4:00–7:00 三分钟分镜脚本

### 4:00–5:40｜双缺陷网页截图现场巡检与导出
1. **拖入未在内置样例中训练过的双缺陷截图**（或直接点击内置样例 `窄屏电商结算页（文字截断 + 低对比度）`——前端同样走真实 `POST /api/v1/audit` 上传请求）。
2. **指明界面交互**：
   - 左侧原图上按 `[x1, y1, x2, y2]` 原图像素精确叠加编号框（SVG `viewBox` 与图片共享变换层，高对比轮廓 + 虚线区分）。
   - 右侧卡片依次点击或用键盘 `Tab` / `Enter` 聚焦第 1、2 项，演示双向高亮与局部放大定位，随后点击「还原全图」。
   - 说明 Web 模式下的候选 CSS 声明仅以纯文本展示，必须提示「需选中真实元素后复测」，点击「复制 CSS」展示即时反馈。
3. **点击「导出 JSON」与「导出标框 PNG」**：强调 PNG 在原图分辨率的离屏 Canvas 上绘制，不因页面缩放损失精度；JSON 保留版本、引擎、规则与实测耗时。

### 5:40–6:30｜参考修复对照、正常图与 App 边界
1. **展开「查看参考修复」**：
   - 说明该抽屉仅在点击后读取 `agent-a/demo/cases/` 的已验证数据，页面明确标注 **「由数据生成器应用已知补丁后复测（非模型修复结果）」**，展示故障图 / 正常图 / 修复图与参考补丁。
   - 指出「模型候选离线回放」状态槽位（若尚未完成离线回放，诚实显示「未验证」）。
2. **切换至正常无缺陷截图**：展示状态区明确显示 **「本次未发现目标缺陷」** 及检测范围提醒（不覆盖键盘焦点、屏幕阅读器语义或完整可访问性）。
3. **切换顶部平台为「原生 App」**：展示候选 CSS 入口与参考修复抽屉彻底消失，明确原生 App 仅做纯图初筛与布局建议，不猜测 CSS 选择器或属性。

### 6:30–7:00｜实测结论、局限与下一步
1. 总结当前实测范围：核心覆盖文字重叠、文字截断、疑似低对比度、图片拉伸与受控 `left_group` 对齐规则；展示至少一个失败/漏检案例并诚实说明模型定位局限。
2. 说明下一步：扩大真实页面/原生 App 授权外测集、接入源码唯一节点匹配实现模型候选 CSS 自动复测闭环。

---

## 3. 录屏与现场故障回退预案

- **必须提前录制一份真实完整流程视频**（分辨率 1280×720，含冷启动后的真实拖图、点框、导出、正常图、App 切换与参考修复展开）。
- 若现场出现 GPU 显存异常或网络中断：
  - **严禁偷偷切换为 `mock` 冒充真实模型！**
  - 立即切换播放预先录制的真实演示视频，并在画面/口头明确标注「预录真实推理回放」。

---

## 4. 等 A / B 队友合流后的补全清单

1. **接入 B 的模型 (`model/runtime.py`)**：
   - 运行 `UI_AUDIT_ENGINE=base .venv/bin/python -m uvicorn app.main:app` 与 `UI_AUDIT_ENGINE=qlora UI_AUDIT_ADAPTER=runs/best ...`，对正常、单缺陷、双缺陷、移动网页各跑一例并保留截图与 JSON 日志。
   - 执行 `benchmark_e2e.py` 采集预热后 ≥ 30 张的真实端到端 `P50 / P95` 耗时：
     ```bash
     .venv/bin/python scripts/release/benchmark_e2e.py --engine base --input agent-a/data/v1/test.jsonl --count 30 --output dist/bench_base.json
     .venv/bin/python scripts/release/benchmark_e2e.py --engine qlora --adapter runs/best --input agent-a/data/v1/test.jsonl --count 30 --output dist/bench_qlora.json
     ```
2. **接入 A 的离线候选回放与 App 外测结果（可选进阶）**：
   - 若 A 生成模型候选离线回放 JSON，放入 `agent-a/demo/replays/` 或通过 `UI_AUDIT_REPLAY_DIR` 指定即可在前端自动显示。
3. **最终打包与复验**：
   - 运行 `.venv/bin/python scripts/release/check_all.py` 与 `.venv/bin/python scripts/release/package_release.py` 生成小于 200 MB 的提交压缩包并跨环境解压复测。
