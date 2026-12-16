# UI-Audit (`try1` 分支阶段总结)

> **分支定位**：`try1` 是「UI-Audit：网页与 App 视觉 Bug 及无障碍多模态自动巡检助手」的**第一版可运行初始原型（MVP）与全流程工程框架**。
> 完整技术设计与 3 人分工规划详见 [IMPLEMENTATION_PLAN.md](./IMPLEMENTATION_PLAN.md)。

---

## 一、最终目标（我们要做成什么样？）

面向软件工程 / 前端自动化测试（QA）场景，打造一个**低算力可离线运行、具备清晰定量对比实验、且现场演示效果极佳的多模态 AI 巡检工作台**：

1. **核心功能**：用户拖入任意网页或 App 截图，系统精准识别 **6 类常见 UI 视觉与无障碍缺陷**（文字重叠、按钮/文字截断、WCAG 低对比度、容器横向越界溢出、图片拉伸变形、导航/控件错位），在原图上**画红框标注精确位置**，并输出**根因说明 + 可直接复制的 CSS 修复补丁**。
2. **核心大模型工程亮点（对应课程评分要求）**：
   - **零人工标注多模态数据合成流水线（Data Preprocessing）**：自动拉取开源真实网页 HTML，在 Headless Chrome 中动态分析 DOM 并程序化注入可控缺陷，自动导出像素级边界框与标准 JSON 标注。
   - **参数高效微调（QLoRA / LoRA）**：基于 `Qwen2.5-VL-3B-Instruct` 冻结 ViT 视觉编码器进行 4-bit QLoRA 微调，使 3B 轻量级模型在该垂直领域实现“以小博大”。
   - **轻量化端侧推理优化（Inference Optimization）**：4-bit 量化后可在普通 8GB 显存笔记本（如 RTX 4060 Laptop）上本地离线流畅运行，保护未上线原型图隐私。
3. **答辩与报告目标**：
   - 产出硬核消融对比表：`Zero-shot 基座` vs. `QLoRA 微调后` vs. `4-bit 量化版`（对比 JSON 合规率、干净页误报率 FPR、各类 F1、定位 mIoU、推理延迟与显存占用）。
   - 在真实第三方 App UI 缺陷集（如 OwlEye）与真实网页截图上展示跨域泛化能力及局限性分析（Limitations）。

---

## 二、当前已实现内容（`try1` 已完成部分）

目前**全流程代码框架、数据合成引擎与交互式 Web 演示工作台**已经搭建完成并通过端到端自检：

### 1. 零人工标注多模态数据合成引擎（`data_gen/`）
- **模板合成管线**：[templates.py](./data_gen/templates.py)、[bug_injector.py](./data_gen/bug_injector.py)、[generate_dataset.py](./data_gen/generate_dataset.py)、[cdp_renderer.mjs](./data_gen/cdp_renderer.mjs)
  - 内置 4 类仿真网页/移动端模板（SaaS 看板、电商商品流、结算表单、手机 App 动态页）及 5 套主题配色。
  - 已自动渲染生成 **12 张验证样本**（位于 `data/generated/`，含 6 类缺陷 + 2 张干净负样本 + 红框核验图 `vis/*.png` + 标准 `train/val/test.jsonl`）。
- **通用真实网页拉取与 DOM 动态注入管线**：[fetch_html_corpus.py](./data_gen/fetch_html_corpus.py)、[generic_injector.py](./data_gen/generic_injector.py)
  - 支持零依赖流式拉取 `HuggingFaceM4/WebSight`、`SALT-NLP/Design2Code-hf` 及 `franklinbill/OwlEye`（支持国内镜像 `--mirror`）。
  - 无需人工预埋属性，直接对**任意第三方真实 HTML 网页**自动识别 DOM 节点、动态计算深浅色 WCAG 2.1 低对比度、替换断网裂图、提取真实 CSS 选择器并注入 6 类缺陷。
  - 已实测拉取 20 份 `Design2Code` 真实网页并跑通全部 6 类缺陷自动注入与红框导出。

### 2. QLoRA 参数高效微调与消融评测代码（`training/` & `eval/`）
- [train_qlora.py](./training/train_qlora.py)：完整的 `Qwen2.5-VL-3B-Instruct` 4-bit QLoRA 训练脚本（冻结 ViT、仅对回复 JSON 计算 Loss 掩码、支持显存分辨率上限控制）。
- [llamafactory_qwen25vl_lora.yaml](./training/llamafactory_qwen25vl_lora.yaml)：适配 Colab / AutoDL 的 LLaMA-Factory 一键训练配置。
- [evaluate.py](./eval/evaluate.py)：自动化定量评测脚本，支持计算 JSON 合规率、FPR、Macro/Micro F1、mIoU 与平均推理耗时。

### 3. FastAPI 后端与交互式前端巡检工作台（`backend/` & `frontend/`）
- [inference.py](./backend/inference.py) & [app.py](./backend/app.py)：统一推理引擎，支持一键切换 **MVP 演示/OpenCV 预检**、**本地 Qwen2.5-VL (+ LoRA)**、**OpenAI 兼容 VLM API** 三种模式。
- [index.html](./frontend/index.html)：暗色交互式工作台，支持拖图上传、内置样本一键巡检、Canvas 红框与右侧缺陷卡片悬停/点击联动、一键复制 CSS 补丁、原始 JSON 视图切换。
- [smoke_test.py](./tests/smoke_test.py)：后端与前端端到端自检脚本，全部接口 `[PASS]`。

---

## 三、尚未实现 / 接下来的待办清单（TODO）

以下为核心模型训练、实验对比与答辩交付阶段尚未执行的内容：

- [ ] **1. 批量拉取并生成大规模正式数据集（1500+ 张）**
  - 拉取 600 份 `WebSight` + 200 份 `Design2Code` 真实网页，运行 `generic_injector.py` 生成 1500 张训练/验证/测试集，并人工抽检标注质量。
- [ ] **2. 下载基座模型并跑「未微调 Zero-shot 基线评测」**
  - 下载 `Qwen/Qwen2.5-VL-3B-Instruct`，在独立测试集上运行 `eval/evaluate.py` 记录微调前的各项指标基线。
- [ ] **3. 执行正式 QLoRA 微调（尚未开始训练）**
  - 在云端 16GB/24GB GPU（Colab T4 / AutoDL 4090）上运行 `training/train_qlora.py` 训练 2–3 个 Epoch，导出约 50MB 的 LoRA 权重（`outputs/qwen25vl-ui-audit-lora/`）。
- [ ] **4. 接入微调权重 & 完成量化推理与消融对比**
  - 在本地 RTX 4060 8GB 上以 4-bit 量化加载 `Qwen2.5-VL-3B + LoRA`，跑出完整的 `Zero-shot vs. LoRA vs. 量化` 对比实验表（准确率、定位 mIoU、延迟、显存）。
  - 在 `OwlEye` 真实众测 App 截图和真实网站截屏上做跨域泛化测试，整理失败案例（Limitations）。
- [ ] **5. 升级 Demo 现场对比功能 & 撰写交付材料**
  - 在前端工作台增加“微调前（Base）vs. 微调后（LoRA）同屏对比”视图。
  - 完成书面项目报告（PDF）、7 分钟答辩 PPT、3 人团队分工表、1 分钟备用演示录屏，并确保最终提交压缩包 ≤ 200 MB。

---

## 四、快速体验当前 `try1` 原型

```powershell
# 启动交互式 Web 工作台（默认加载 data/generated 下的 12 张示例样本）
python -m uvicorn backend.app:app --host 127.0.0.1 --port 8000
```

浏览器访问 `http://127.0.0.1:8000` 即可体验拖拽截图、红框联动与 CSS 补丁一键复制（当前默认使用演示预览/OpenCV 预检模式，接入训练好的 LoRA 权重后在页面顶部切换至 `本地 Qwen2.5-VL-3B (+ LoRA)` 即可）。
