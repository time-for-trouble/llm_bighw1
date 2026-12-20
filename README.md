# UI-Audit｜网页与 App 截图的视觉缺陷巡检助手

UI-Audit 面向前端开发与测试人员，在上线前将单张 UI 截图转化为带原图像素边界框、中文现象解释、修复建议和（Web 模式下）候选 CSS 声明的可复查缺陷清单，同时通过独立模板家族验证 QLoRA 对小型视觉语言模型定位能力的真实收益。

> **当前仓库集成进度（诚实说明）**
> - **A · 数据与验证（`agent-a/`）**：已完成 23 套 MIT 模板生成器、2,100 张 v1 划分清单（15/3/3 家族零泄漏）、12 张入库先导图与 **3 组已验证零像素差的双缺陷演示回放样例**。
> - **B · 模型与评估（`model/`、`eval/`）**：已接入两组真实 OpenRouter 模型，完成 Qwen2.5-VL QLoRA 训练、数据预处理、本地复载与自动评测代码，以及 12 张先导图的真实 API 对照报告。正式 GPU 微调权重与独立测试集实测待训练。
> - **C · 应用与交付（根目录 `contracts/`、`app/`、`tests/app/`、`scripts/release/`、`docs/`）**：已完成共享契约、FastAPI 单推理槽后端、原生 HTML/SVG 巡检前端、全链路自动化测试（含真实浏览器 ≤ 1 CSS px 校验）、压测与安全打包脚本。

---

## 目录结构

```text
.
├── contracts/               # Contract v1 JSON Schema、独立校验器 validator.py、正反例 fixtures
├── app/                     # FastAPI 服务、图像规范化、单推理槽管理、Mock 引擎与静态前端
│   └── static/              # 原生 HTML/CSS/JS + SVG 巡检工作台
├── tests/app/               # 契约测试、HTTP API 与并发超时测试、Playwright 浏览器 E2E 测试
├── scripts/release/         # 一键验收 check_all.py、端到端压测 benchmark_e2e.py、安全打包 package_release.py
├── docs/                    # 演示脚本 demo.md、报告章节草稿、7 页 PPT 大纲
├── agent-a/                 # Agent A 数据生成器、v1 清单与 3 组内置演示回放样例
├── model/                   # OpenRouter 与本地 Qwen 运行时、QLoRA 训练与预处理
├── eval/                    # 成对比较、同类 IoU 评测与重建图表
├── configs/model/           # 固定 Qwen revision、QLoRA 超参数
├── reports/model/           # 实测指标、原始回答、图文报告
├── requirements-app.txt     # 轻量应用与测试依赖（与 GPU 训练依赖解耦）
├── requirements-model.txt   # 独立 GPU 训练依赖
└── pytest.ini               # 测试路径与导入配置
```

---

## 快速安装与启动（干净目录）

### 1. 安装轻量应用与测试依赖

建议使用独立虚拟环境（Python >= 3.11）：

```bash
python3 -m venv .venv
source .venv/bin/activate
python -m pip install -r requirements-app.txt
```

> 若使用 `uv`：`uv venv --python python3 .venv && uv pip install --python .venv/bin/python -r requirements-app.txt`。

### 2. 开发与界面联调模式（Mock）

页面顶部会常驻黄色「模拟数据（MOCK）」提示条，导出 JSON 与 PNG 均带有模拟标记：

```bash
UI_AUDIT_ENGINE=mock python -m uvicorn app.main:app --host 127.0.0.1 --port 8000
```

打开浏览器访问 `http://127.0.0.1:8000/`。

### 3. 真实模型模式

当前最小 Demo 通过 OpenRouter 接入两个视觉模型。基线用较小的
`google/gemma-3-4b-it`，目标组用 `deepseek/deepseek-v4-flash-vision-exp` 临时替代未来的
QLoRA 模型。两个模型都通过同一个 `model/runtime.py` 和 Contract v1 输出，便于后续只替换
目标模型配置，不改变 C 的应用和评测接口。

这一步是 Demo 的工程联调对照，不把两个不同底座的差异写成 QLoRA 的因果收益。正式报告中，
应再用同一 Qwen2.5-VL-3B 底座和同一测试集完成 base 对 qlora 的严格对照。

```bash
cp .env.example .env
# 编辑 .env，填写 OPENROUTER_API_KEY
# OpenRouter 目标模式不需要本地适配器目录，保留 UI_AUDIT_PROVIDER=openrouter

# 基线模型
UI_AUDIT_ENGINE=base python -m uvicorn app.main:app --host 127.0.0.1 --port 8000

# 目标模型（另开一次进程进行对照）
UI_AUDIT_ENGINE=qlora python -m uvicorn app.main:app --host 127.0.0.1 --port 8000
```

Windows PowerShell 使用 `$env:UI_AUDIT_ENGINE="base"` 或 `$env:UI_AUDIT_ENGINE="qlora"`。
API Key 只由后端读取，不从浏览器提交。微调完成后可接入可访问的微调模型端点，或通过已实现的
`model.local_runtime` 在本地直接复载适配器。

OpenRouter 临时模型使用相同的 JSON Schema 和 0–1000 归一化坐标提示。运行时校验后转换为
Contract v1 所需的原图像素坐标。模型输出非法时，服务返回 `502 INVALID_OUTPUT`。
发布包仅保留 `.env.example`，排除真实 `.env` 及其他 `.env.*` 配置文件。

本地模型入口已实现，正式权重训练完成后可使用：

- **Qwen2.5-VL-3B 原始底座**：
  ```bash
  UI_AUDIT_PROVIDER=local UI_AUDIT_MODEL_MODULE=model.local_runtime UI_AUDIT_ADAPTER= UI_AUDIT_ENGINE=base python -m uvicorn app.main:app --host 127.0.0.1 --port 8000
  ```
- **Qwen2.5-VL-3B + QLoRA 微调适配器**：
  ```bash
  UI_AUDIT_PROVIDER=local UI_AUDIT_MODEL_MODULE=model.local_runtime UI_AUDIT_ENGINE=qlora UI_AUDIT_ADAPTER=runs/qlora-v1/best python -m uvicorn app.main:app --host 127.0.0.1 --port 8000
  ```

> 若配置的模型模块无法加载或本地适配器无效，`/api/v1/health` 会返回 `ready: false`，`/api/v1/audit` 返回 `503 MODEL_UNAVAILABLE`。

### 4. 模型训练与效果对比

- [模型微调、推理和评测操作说明](docs/model.md) 提供 CPU 预检、GPU 训练以及 Windows PowerShell 本地服务启动命令。
- [微调前后效果图文对比](reports/model/微调前后效果对比.md) 提供真实 API 先导实验、真实 Qwen 数据预处理、典型截图、评测方法与正式 QLoRA 对照模板。
- [课程实操演示视频](reports/demo/README.md) 提供 80 秒课堂精简版、完整实录和实际导出文件。

---

## 手工接口联调示例

```bash
curl -s http://127.0.0.1:8000/api/v1/health
curl -s -F file=@contracts/fixtures/button.png -F platform=web -F rule=none http://127.0.0.1:8000/api/v1/audit
```

示例返回（Mock 模式）：

```json
{
  "version": "1.0",
  "width": 1000,
  "height": 600,
  "platform": "web",
  "rule": "none",
  "engine": "mock",
  "elapsed_ms": 1,
  "result": {
    "defects": [
      {
        "type": "text_clipping",
        "bbox": [100, 240, 300, 292],
        "explanation": "按钮右侧的文字被截断，可能是可用宽度不足。",
        "repair_advice": "按内容扩展按钮，检查窄屏换行。",
        "css_hint": "width: auto; white-space: normal;"
      }
    ]
  }
}
```

---

## 自动化测试、压测与发布打包

```bash
# 运行全部契约、FastAPI 接口与 Playwright 浏览器 E2E 测试
python -m pytest tests/app -v

# 一键验收（测试 + 打包预检）
python scripts/release/check_all.py

# 端到端延时基准测试（支持 mock / base / qlora，默认 >= 30 张预热）
python scripts/release/benchmark_e2e.py --engine mock --count 30

# 生成 < 200 MB 的干净提交压缩包（自动检查绝对路径泄漏并解压复验）
python scripts/release/package_release.py
```

### 给 Agent B 的模型接口约定

Agent B 的 `model/runtime.py`（OpenRouter）和 `model/local_runtime.py`（本地 Qwen）均提供：
- `load_engine(mode, adapter_dir=None)` -> 返回带 `predict(image: PIL.Image.Image, rule: str = "none") -> dict` 的常驻引擎实例。
- `InvalidOutputError`（映射为 HTTP `502 INVALID_OUTPUT`）与 `ModelUnavailableError`（映射为 HTTP `503 MODEL_UNAVAILABLE`）。
- 可直接 `from contracts.validator import parse_strict_json, validate_result, sort_defects` 复用共享校验器，无需引入 FastAPI 依赖。

---

## 数据与开源许可

- `agent-a/` 内的 23 套网页模板与确定性本地图形均采用 `MIT` 协议原创生成，零第三方版权素材、零外部网络请求、零真实用户隐私截图。
- 如需在本地重建全部 2,100 张 v1 训练集图像，请参阅 [agent-a/docs/data.md](agent-a/docs/data.md)。
