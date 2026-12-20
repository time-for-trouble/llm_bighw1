# UI-Audit 工作台 A Implementation Plan

> 验收环境使用 Chrome 和模拟截图引擎。结构化网页测量和像素对比独立运行，真实 GPU 推理准确率另测。

**Goal:** 将截图初筛改成可复核的三视图工作台，保留真实引擎契约，补充页面压力测试与版本对比。

**Architecture:** FastAPI 提供独立的模型、页面测量和像素差异端点。浏览器用同一个任务保存视图、原始结果和复核记录，离开任务后释放截图。

**Tech Stack:** Python、Pillow、FastAPI、Playwright、ES modules、CSS。

---

### 1. 数据与服务

- [x] 检查 `agent-a/demo/cases/index.json` 及训练划分，新增独立的案例和回放记录。`app/cases.py` 继续只发布公开元数据。
- [x] 在 `tests/app/test_compare.py` 用两张纯色图验证同图零差异、局部变化坐标、尺寸不一致和损坏输入。`app/compare.py` 用逐通道差异阈值与连通网格确定候选区域，单独返回变化像素总数。
- [x] 在 `app/main.py` 接入 `app/stress.py` 和对比接口。网页检查只加载受限静态资源，测试离线页面、多种宽度、字号与网络隔离。
- [x] 执行 `python -m pytest tests/app/test_api.py tests/app/test_compare.py tests/app/test_stress.py -q`。原有 mock、真实引擎错误和新接口测试均应通过。

### 2. 三视图与任务

- [x] 更新 `tests/app/test_browser_e2e.py`，用案例选择后等待显式巡检替代自动发起，用统一入口替代平台切换，保留坐标、复制、导出和错误恢复断言。
- [x] 在 `app/static/index.html`、`styles.css`、`glass.css`、`glass.js` 中落实已选的三栏、全幅和批量布局。手机使用页面选择器和上下排列的详情。
- [x] 在 `app/static/app.js`、`api.js`、`workspace.js` 实现顺序提交、取消、重试、证据与标注、原图和参考图同步、筛选复核。用独立判断记录保存误报、框偏移、确认和撤销。
- [x] 在 `app/static/exports.js` 保持单页原始响应可导出，另导出复核记录与原图尺寸标注。检查 mock 标记和报告归属。

### 3. 联调

- [x] 执行 `python -m pytest -q` 和 `python scripts/release/package_release.py --dry-run`，检查浏览器覆盖与打包边界。
- [x] 通过 `UI_AUDIT_ENGINE=mock python -m uvicorn app.main:app --host 127.0.0.1 --port 8000` 本地打开并检查常规、沉浸、批量视图及窄屏。更新 `README.md` 与 `docs/demo.md`，分别说明已有功能与实际验证范围。
