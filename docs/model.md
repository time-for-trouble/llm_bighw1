# Agent B｜模型微调、推理与评测操作说明

工作台默认通过 SSH 调用服务器上固定版本的 Qwen2.5-VL-3B-Instruct。微调前禁用适配器，微调后启用项目训练的 QLoRA 最佳权重。图文实验结果见 [微调前后效果对比](../reports/model/微调前后效果对比.md)。

## 1. 文件入口

| 文件 | 功能 |
|---|---|
| `model/prepare_data.py` | 校验 A 的图片、标签与划分，执行真实 Qwen CPU 预处理 |
| `model/qwen_io.py` | 共享图像网格、坐标映射、提示词、assistant-only 标签和严格解析 |
| `model/train.py` | NF4 底座、语言注意力 LoRA、梯度训练、验证选型及保存复载 |
| `model/local_runtime.py` | 在同一 Qwen 底座上启用或禁用项目训练的适配器 |
| `app/ssh_qwen.py` | 校验两档模型身份并通过 SSH 隧道请求推理 |
| `model/runtime.py` | 复现旧版 OpenRouter 对照实验 |
| `configs/model/qlora.yaml` | 底座 revision、分辨率、优化器、LoRA 与训练超参数 |
| `eval/compare.py` | 两组逐图首次推理、配对指标、原始回答存档与离线复算 |
| `eval/plot_report.py` | 依据实际预测、真值与预处理记录重建图表 |

## 2. 当前机器运行 CPU 检查和 API 对照

在项目根目录，使用安装了应用依赖的 Python 环境。CPU 评测和画图额外需要 `requirements-eval.txt`。

```bash
python -m pip install -r requirements-app.txt -r requirements-eval.txt
python -m model.prepare_data --splits pilot dev_extra
python -m model.prepare_data --splits train val test --manifest-only
python -m pytest tests/model tests/app -q
```

如果浏览器测试环境已经安装系统 Chrome，Windows PowerShell 可以先设置 `$env:UI_AUDIT_CHROME_PATH="C:/Program Files/Google/Chrome/Application/chrome.exe"`，其他平台可以用 Playwright 安装 Chromium。

以下命令仅用于复现历史跨模型实验。运行时截图会发送至 OpenRouter，需配置 `OPENROUTER_API_KEY`。Qwen 工作台无需此配置。

```env
UI_AUDIT_PROVIDER=openrouter
UI_AUDIT_MODEL_MODULE=model.runtime
OPENROUTER_BASE_MODEL=google/gemma-3-4b-it
OPENROUTER_QLORA_MODEL=deepseek/deepseek-v4-flash-vision-exp
```

```bash
# 发起真实 API 调用，各图只请求一次
python -m eval.compare --backend openrouter --splits pilot dev_extra --output runs/openrouter-demo

# 读取仓库中已完成的结果重新算分，无网络请求
python -m eval.compare --backend openrouter --splits pilot dev_extra --output reports/model/openrouter-pilot --rescore

# 重建本轮指标图、典型图像定位框和预处理图
python -m eval.plot_report --run reports/model/openrouter-pilot --output reports/model/figures --labels Gemma DeepSeek --cases p0007 p0012 p0011 --processor-audit reports/model/preprocessing/pilot-processor-audit.json
```

### 真实处理器验证（CPU）

在独立 Python 环境安装 `torch`、`torchvision`、`transformers==4.57.1`、`PyYAML`、`Pillow`。第一次调用会从 Hugging Face 下载固定 revision 的 tokenizer、图像处理器和相关配置，无需模型权重。

```bash
python -m model.prepare_data --splits pilot dev_extra --processor --output runs/pilot-processor.json
```

可选地验证真实 PEFT 集成。安装 `peft==0.17.1` 与 `accelerate` 后在 PowerShell 执行以下命令，Linux/macOS 使用 `UI_AUDIT_TEST_REAL_PEFT=1 python -m pytest tests/model/test_qwen_integration.py -q`。

```powershell
$env:UI_AUDIT_TEST_REAL_PEFT="1"
python -m pytest tests/model/test_qwen_integration.py -q
```

该测试在 CPU 创建随机小型 Qwen 架构，一次 AdamW 更新后保存并复载真实 PEFT adapter，验证新旧适配器预测一致；它与正式 3B 权重训练相互独立。

## 3. 准备正式 GPU 环境和数据

建议在独立 Python 3.11/3.12 Linux、WSL 或 CUDA 兼容环境中运行。安装与 NVIDIA 驱动及所需 CUDA 版本匹配的 [PyTorch](https://pytorch.org/get-started/locally/)，然后安装项目训练依赖。

```bash
python -m pip install -r requirements-model.txt
python -c "import torch; print(torch.__version__, torch.version.cuda, torch.cuda.is_available()); print(torch.cuda.get_device_name(0) if torch.cuda.is_available() else 'CUDA unavailable')"
```

首次尝试可选 16–24 GB 级 NVIDIA 显卡，实际 GPU 需求取决于图片面积、序列长度和冻结权重占用，应首先记录 pilot 的实测显存。

正式 PNG 在 Git 中被忽略，按 A 的 [数据说明](../agent-a/docs/data.md) 重建。从项目根目录执行。

```bash
cd agent-a/generator
npm ci
npx playwright install chromium
npm run generate -- --seed 42 --config config/v1.json --force
npm run verify -- --root ../data/v1
cd ../..
```

数据重建后执行正式图片校验，随后可对训练、验证图执行完整处理器预检。训练入口会再次检查所有正式集合的图片尺寸和 SHA-256、ID 和家族互斥、训练与验证目标框是否坍缩。

```bash
python -m model.prepare_data --splits train val test --output runs/formal-data-audit.json
python -m model.prepare_data --splits train val --processor --output runs/formal-processor-audit.json
```

## 4. 运行微调

先在真实 Qwen 3B 底座上试跑单图，确认权重、处理器、视觉网格与解码。

```bash
python -m model.smoke --input agent-a/data/v1/pilot.jsonl --mode base --limit 1 --output runs/base-smoke.jsonl
```

再用 12 张开发图做短训练验证，检查损失、梯度和适配器复载。训练和诊断评测使用同一批开发图，目的是检查工程链路及过拟合能力。这一轮不参与独立数据集成绩。

```bash
python -m model.train --config configs/model/qlora.yaml --pilot-smoke --epochs 10 --gradient-accumulation-steps 1 --output runs/smoke-v1
```

每轮保存的状态包括验证预测、IoU 明细、adapter 权重与签名、优化器及调度器状态。检查 `runs/smoke-v1/training_steps.jsonl`、`history.json`、`reload_check.json`。

确认工程链路成功后开始正式训练。

```bash
python -m model.train --config configs/model/qlora.yaml --output runs/qlora-v1
```

`runs/qlora-v1/best/` 保存被验证集选中的 QLoRA adapter、训练元数据、哈希和 processor 文件，`epoch-XX/` 保留每个候选及其验证记录。训练配置默认采用 4-bit NF4、rank 16 和 3 epochs。如果显存不足可在独立运行中降低 `max_pixels` 至 896×28×28，随后比较小文字图；评测所有模式时使用同一修改后的配置和相应训练 adapter。

单次运行使用独立输出目录，重跑时给出新的 `--output`。

## 5. 真实微调前后对照

```bash
python -m eval.compare --backend local --splits val --adapter runs/qlora-v1/best --output runs/compare-val
python -m eval.compare --backend local --splits test --adapter runs/qlora-v1/best --frozen --output runs/compare-test
```

正式评测依次加载两个模型，共用完全相同的量化策略、revision、视觉预算、prompt、greedy 解码和数据。验证与测试数据的清单及图片哈希需要匹配训练记录。测试集须在适配器和评测配置确定之后运行。

每次评测获得以下可重建的记录。

- `run.json` 记录模型、配置、训练 adapter 哈希和运行条件。
- `truth.jsonl` 记录实际评测真值。
- `base/predictions.jsonl` 与 `qlora/predictions.jsonl` 含原始回答、输出状态、原图像素结果、延迟和 GPU 显存。
- `metrics.json`、`by_class.csv`、`matches.jsonl` 和 `failure_cases.md` 提供主成绩、分层及失败分析。

```bash
python -m eval.plot_report --run runs/compare-test --output runs/compare-test/figures --labels Qwen-Base Qwen-QLoRA
```

可以在画图命令后增加 `--cases dXXXX dYYYY`，指定实际评测记录中的样本 ID 生成原图、真值、Base 和 QLoRA 定位框的对照图。

## 6. 在现有 UI 切换本地模型

macOS 使用[服务器微调对比启动器](../启动微调对比.command)，具体配置见 [README](../README.md)。只需启动一次即可选择「微调前」「微调后」或「两版都测」。如直接在 CUDA 主机运行工作台，可使用以下命令。

Windows PowerShell 的 Base 启动方式。

```powershell
$env:UI_AUDIT_PROVIDER="local"
$env:UI_AUDIT_MODEL_MODULE="model.local_runtime"
$env:UI_AUDIT_MODEL_CONFIG="configs/model/qlora.yaml"
$env:UI_AUDIT_ENGINE="base"
$env:UI_AUDIT_ADAPTER=""
python -m uvicorn app.main:app --host 127.0.0.1 --port 8000
```

确保当前 Base 进程的 `.env` 中 `UI_AUDIT_ADAPTER` 为空，然后在另一进程（或停止 Base 后）启动真实 QLoRA adapter。

```powershell
$env:UI_AUDIT_PROVIDER="local"
$env:UI_AUDIT_MODEL_MODULE="model.local_runtime"
$env:UI_AUDIT_MODEL_CONFIG="configs/model/qlora.yaml"
$env:UI_AUDIT_ENGINE="qlora"
$env:UI_AUDIT_ADAPTER="runs/qlora-v1/best"
python -m uvicorn app.main:app --host 127.0.0.1 --port 8000
```

Linux Bash 可以把相同变量放在启动命令前，例如 `UI_AUDIT_PROVIDER=local UI_AUDIT_MODEL_MODULE=model.local_runtime UI_AUDIT_ENGINE=qlora UI_AUDIT_ADAPTER=runs/qlora-v1/best python -m uvicorn app.main:app --host 127.0.0.1 --port 8000`。

正常加载后访问 [巡检工作台](http://127.0.0.1:8000/) 或 [健康接口](http://127.0.0.1:8000/api/v1/health)。若适配器缺失、哈希不符、模型和 revision 配置不匹配或 CUDA 加载失败，健康接口显示模型不可用。

本地路径采用模型处理后像素坐标，输出通过同一 Contract v1 还原为原图像素。C 端的接口、图形渲染和导出继续使用共享契约。
