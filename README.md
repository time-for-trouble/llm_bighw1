# UI-Audit｜视觉巡检工作台

一次巡检可以检查网页或 App 截图、实测静态网页在不同视口下的表现，或比较两版同尺寸截图。三种任务各自显示结果来源，复核记录与引擎原始输出分开保存。

| 任务 | 如何试用 | 如何判断 |
| --- | --- | --- |
| 截图巡检 | 打开「案例库」，多选页面，载入并查看原图，再点「开始巡检」。也可以拖入、粘贴或选择本地文件 | 默认通过 SSH 使用服务器上的 Qwen。点「两版都测」可比较同一底座启用微调权重前后的结果。模型输出的 CSS 仍需复测 |
| 网页压力测试 | [打开测试表单](http://127.0.0.1:8000/?v=stress#stress)，使用默认 W3C 页面、离线结算页或公开静态网址 | 对比同一宽度下的原版、德文长文本、图片加载失败、字号放大和文字间距。点击单元格查看首屏标框与原版。见[实测示例和限制](docs/stress.md) |
| 版本对比 | 选择同尺寸的基准图和新版图，设置色差阈值 | `/api/v1/compare` 统计任一 RGB 通道差值大于阈值的像素，归并相邻网格，显示变化最多的 32 个区域。人工判断是否符合预期 |

- **常规**模式在右侧复核，可确认问题、标记误报或框偏移、拖动校正和撤销。**沉浸**模式使用底部操作栏，宽屏可同步缩放原图和参考图。**批量**模式按类型筛选，选中页面后打开复核。
- **案例库**共 15 页，其中 13 页含 21 处缺陷，另有 2 页正常对照。已与仓库 v1 共 2,100 条指纹核对，适用范围见[去重与复现说明](agent-a/demo/README.md)。
- **漏检演示**在「微调前」完成案例库巡检后手动开启。原始结果有 2 处时只显示第 1 处。有 1 处时按案例库完整列表从 1 开始编号，奇数位保留、偶数位显示未发现问题。其他数量保持不变。失败和截断的页面会跳过。演示期间不参与复核、评测或导出。退出即可恢复此前的真实结果和复核记录。
- **对照案例实测框**在 Qwen 工作台默认开启。两版仅接收相同截图和巡检规则，类别、实测坐标和参考修复留在本机。默认显示模型原始结果，橙色虚线标记实测位置。点「查看实测校准」可核对漏检和偏移。右侧「误差模拟」基于实测框演示类别误判和坐标偏移，模拟内容不参加评分或导出。取消勾选后重新载入可隐藏实测框，模型输入保持一致。
- **导出**支持当前页原始 JSON、原分辨率标注 PNG 和全部复核记录 JSON。任务保存在当前浏览器页面内，刷新或替换任务前请先导出。
- **模型**沿用 Contract v1。截图入口仍兼容 `platform=app`。仓库内有 `runs/qlora-v1/best` 适配器，课程轻量压缩包按原规则排除 `runs/`，复载需准备对应权重和模型环境。

[三分钟演示指南](docs/demo.md) · [模型部署](docs/model.md) · [界面特效和 MIT 许可](app/static/vendor/liquid-glass-NOTICES.txt)

## 目录结构

```text
.
├── contracts/               # Contract v1 JSON Schema、独立校验器 validator.py、正反例 fixtures
├── app/                     # FastAPI 服务、图像规范化、单推理槽管理、Mock 引擎与静态前端
│   └── static/              # 原生 ES 模块、CSS 与本地玻璃控件
├── tests/app/               # 契约测试、HTTP API 与并发超时测试、Playwright 浏览器 E2E 测试
├── scripts/release/         # 一键验收 check_all.py、端到端压测 benchmark_e2e.py、安全打包 package_release.py
├── docs/                    # 演示脚本 demo.md、报告章节草稿、7 页 PPT 大纲
├── agent-a/                 # Agent A 数据生成器、v1 清单与 15 页演示案例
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

截图巡检会显示黄色 MOCK 标识，JSON 和 PNG 保留模拟标记。静态网页测量和像素对比独立运行。

```bash
UI_AUDIT_ENGINE=mock python -m uvicorn app.main:app --host 127.0.0.1 --port 8000
```

打开 [本地工作台](http://127.0.0.1:8000/)。网页压力测试和浏览器测试需要 Chromium。macOS 已安装 Chrome 时可直接使用，其他环境运行 `python -m playwright install chromium`。

### 3. 真实模型模式

#### 服务器微调对比（macOS）

训练服务器开机后，双击 [启动微调对比.command](启动微调对比.command) 或上级目录的「启动UI-Audit.command」。按终端提示登录 SSH，等待 [工作台](http://127.0.0.1:8000/) 自动打开。默认从 8000 到 8010 选择可用端口，实际地址以终端为准。两个入口共用同一服务。保留终端窗口，结束时按 Ctrl+C 释放显存。

1. 在「案例库」载入「桌面公告页左对齐规则」，或选择本地截图。
2. 点「两版都测」，先运行微调前，再运行微调后。也可以在左上角选一版，点「开始巡检」单独运行。两版沿用相同图片与规则。
3. 用「微调前」「微调后」切换查看已返回的结果。两版各自保存标框、复核和撤销记录。导出「全部复核记录」会包含当前版本的模型 ID、底座 revision 和适用的适配器信息。换任务或刷新前请分别导出。

两版共用一个 Qwen2.5-VL-3B-Instruct 实例、同一套预处理和生成参数。微调前（`model_id=base`）临时关闭适配器，微调后（`model_id=qlora`，默认）启用服务器端 `runs/qlora-v1/best`。加载时校验训练配置和权重摘要。[健康接口](http://127.0.0.1:8000/api/v1/health) 应显示 `ready=true`、`provider=local`、`transport=ssh`。两档的 `name` 和 `revision` 一致，仅微调后具备 `adapter_sha256`。

两版共用一个推理槽。取消浏览器任务后，已开始的推理仍需收尾。如果新请求收到 `429 ENGINE_BUSY`，工作台会每秒检查一次服务状态，空闲后自动继续，最多等待两分钟。等待期间可以取消，无需反复点击重试。

指定本地模型时，工作台可识别 JSON 代码块、单个结果外的数组及直接返回的缺陷列表。合法颜色值会保留，无法使用的 CSS 提示置空。每条疑点均按模型输入尺寸校验后映射至原图。工作台会标明「已整理回答格式」，全部复核记录保留原文（最多 4096 字）。两版使用同一种解析方式，正式评测仍按原始回答严格计分。

工作台发送 `workbench=true`。需要整理格式时，接口返回 `prediction`（Contract v1）和 `recovery`（`kind` 为 `normalized` 或 `partial`，以及 `raw_text`）。只有模型明确达到长度上限时，工作台才会提取开头已完整生成的条目，并在界面和导出中标明截断。未启用该选项的接口不返回部分结果。无法可靠解析时仍返回 `502 INVALID_OUTPUT`，不能算作零缺陷。

**首次在另一台 Mac 配置**时，在仓库根目录新建 Git 忽略的 `.env.ssh`，填写 SSH 配置。密码只交给 SSH 输入。先通过可信渠道核对新服务器的主机指纹。

```sshconfig
Host ui-audit
  HostName YOUR_SERVER
  Port YOUR_PORT
  User YOUR_USER
  StrictHostKeyChecking yes
```

服务器需已有 `/opt/miniconda3/envs/ui-audit/bin/python`、对应的模型缓存和 `$HOME/llm_bighw1/runs/qlora-v1/best`。启动器仅同步推理所需代码、校验文件和模型配置到独立临时目录。服务器训练仓库保持原样。网页压力测试、版本对比和案例库留在本机，推理经 SSH 转发到服务器私有 Unix 套接字。本地 `.env` 和 SSH 密码不会随代码上传。

`UI_AUDIT_PROVIDER=ssh` 由启动器设置。单独运行本机 uvicorn 不会建立 SSH 隧道。服务器关机、隧道断开或权重校验失败时，截图巡检不可用，不会转用外部 API 或模拟结果。可用 `UI_AUDIT_PORT` 指定本机端口。

上传走 `POST /api/v1/audit`。勾选实测对照的内置案例走 `POST /api/v1/cases/{case_id}/audit`，本机将截图与规则送至同一推理接口，返回后附上独立的实测记录。两者均使用 `model_id=base` 或 `model_id=qlora`。旧版 OpenRouter 跨模型对照仅供[复现实验](docs/model.md)，默认入口不加载该服务。

#### 本机 CUDA 推理

本地模型需要准备底座、GPU 环境及相应依赖。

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
