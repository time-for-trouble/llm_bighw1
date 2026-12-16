# UI-Audit · 网页与 App 视觉 Bug 及无障碍多模态自动巡检助手

> 面向大模型工程期末大作业的完整初始原型（MVP）与全流程代码框架。
> - 当前 `try1` 分支**已实现 / 未实现 / 最终目标**总结见 [TRY1_STATUS.md](./TRY1_STATUS.md)
> - 详细方案、评分对应与 3 人分工见 [IMPLEMENTATION_PLAN.md](./IMPLEMENTATION_PLAN.md)

## 目录结构

```text
big_hw/
├── IMPLEMENTATION_PLAN.md            # 完整课程大作业高分实施方案与3人分工表
├── requirements.txt                  # Python 依赖说明
├── data_gen/                         # [模块1] 零人工标注多模态 UI Bug 合成引擎
│   ├── templates.py                  # 4大类逼真网页/移动端 HTML 模板与多主题随机化
│   ├── bug_injector.py               # 6类视觉/无障碍 Bug 程序化注入器 + 标准 CSS 修复补丁
│   ├── cdp_renderer.mjs              # 零依赖本地 Chrome/Edge CDP 极速批渲染与精确坐标提取
│   └── generate_dataset.py           # 一键生成截图、可视化校验图与 train/val/test JSONL
├── training/                         # [模块2] 参数高效微调 (QLoRA / LoRA)
│   ├── train_qlora.py                # Qwen2.5-VL-3B-Instruct QLoRA 训练脚本 (冻结ViT/低显存)
│   └── llamafactory_qwen25vl_lora.yaml # LLaMA-Factory 一键微调配置
├── eval/                             # [模块3] 自动化定量评测
│   └── evaluate.py                   # 计算 JSON合规率 / 误报率 / 分类F1 / 定位mIoU / 延迟
├── backend/                          # [模块4] 推理引擎与 FastAPI 后端
│   ├── inference.py                  # 支持 MVP预检 / 本地 Qwen2.5-VL(+LoRA) / 远端 VLM API
│   └── app.py                        # FastAPI 服务端
└── frontend/                         # [模块5] 交互式前端巡检工作台
    └── index.html                    # Canvas 红框联动 + 严重度统计 + 一键复制 CSS 修复补丁
```

## 快速上手（Windows PowerShell）

### 1. 生成大规模高多样性数据集（两种方式）

#### 方式 A（强烈推荐 · 正式训练）：拉取真实开源网页 + 通用 DOM 自动注入
```powershell
# 1) 零依赖拉取开源现代网页语料（WebSight 风格现代干净，Design2Code 为真实网站）
python -m data_gen.fetch_html_corpus --source websight --limit 600 --mirror
python -m data_gen.fetch_html_corpus --source design2code --limit 300 --mirror

# 2) 用通用浏览器 DOM 注入引擎自动注入 6 类缺陷，生成 1500 张训练/验证/测试集
python -m data_gen.generic_injector --html-dir data/raw_html --output-dir data/real_generated --num-samples 1500

# 3) （可选）拉取真实众测 App UI 缺陷数据集 OwlEye 用于报告泛化评测
python -m data_gen.fetch_html_corpus --source owleye
```

#### 方式 B（快速体验）：使用内置离线模板快速合成
```powershell
python -m data_gen.generate_dataset --num-samples 12 --output-dir data/generated
```
生成后可直接打开 `data/real_generated/vis/` 或 `data/generated/vis/` 查看带红框的自动标注效果。

### 2. 启动 UI-Audit 交互式 Web 工作台
```powershell
python -m uvicorn backend.app:app --host 127.0.0.1 --port 8000
```
浏览器打开 `http://127.0.0.1:8000` 即可体验：
- 浏览合成样本并查看红框联动与 CSS 补丁一键复制
- 拖入任意网页/App 截图测试
- 顶部下拉框随时切换 **MVP 演示 / 本地 Qwen2.5-VL-3B (+ LoRA) / 远端 VLM API**

### 3. 运行 QLoRA 参数高效微调（推荐 Colab T4 16GB / AutoDL 4090 24GB）
```bash
pip install bitsandbytes accelerate qwen-vl-utils
python training/train_qlora.py \
    --model-name Qwen/Qwen2.5-VL-3B-Instruct \
    --train-file data/generated/train.jsonl \
    --val-file data/generated/val.jsonl \
    --output-dir outputs/qwen25vl-ui-audit-lora \
    --epochs 3 \
    --use-4bit \
    --freeze-vision
```

### 4. 运行消融评测（写入报告的核心对比数据）
```powershell
# 1) 测未微调基座 (Zero-shot)
python eval/evaluate.py --metadata data/generated/metadata.json --mode qwen_vl --model-name Qwen/Qwen2.5-VL-3B-Instruct

# 2) 测 QLoRA 微调后模型
python eval/evaluate.py --metadata data/generated/metadata.json --mode qwen_vl --model-name Qwen/Qwen2.5-VL-3B-Instruct --lora-path outputs/qwen25vl-ui-audit-lora
```
