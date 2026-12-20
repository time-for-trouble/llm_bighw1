# 网页压力测试

在工作台点「新建巡检」→「网页压力测试」，保留 `demo:checkout` 即可离线运行。示例页包含窄屏回归，适合先对比宽度，再改变字号复测。

| 示例条件 | 预期观察 |
| --- | --- |
| 1280 px，100% 字号 | 付款按钮文案完整 |
| 390 px，100% 字号 | 付款按钮文字裁切，取消说明对比度不足 |
| 320 px，100% 字号 | 行程卡片又超出视口右边缘 |
| 1280 px，150% 字号 | 增大字号也会触发按钮文字裁切 |

## 接口

安装 `requirements-app.txt`，运行 `python -m playwright install chromium`。macOS 已安装 Google Chrome 时可直接使用。也可通过服务端的 `UI_AUDIT_CHROME_PATH` 指定 Chromium 可执行文件。

```http
POST /api/v1/stress
Content-Type: application/json

{"url":"demo:checkout","widths":[320,390,768,1280],"font_scale":1.5}
```

每次选择 1 至 4 个不同的宽度，范围为 320 至 1920 px。字号倍率为 1 至 2，按元素原有的计算字号统一放大。页面在每种宽度重新渲染，宽度小于 768 px 时高度为 844 px，其余为 800 px。设备像素比固定为 1。

响应包含 `pages` 和 `warnings`。每项页面有 `width`、`height`、`font_scale`、`image`（PNG data URL）及 `defects`。疑点沿用截图的原图像素坐标，按顶部和左侧位置排序。此接口使用 DOM 规则，独立于模型推理和训练数据。额外的 `horizontal_overflow` 仅用于网页压力测试。

## 判断与限制

- 范围为静态首屏。根据文字容器的溢出尺寸、文字行框交集、图片绘制比例和页面横向滚动宽度生成疑点。每页最多检查 2500 个后代元素和 350 个文字行框，最多返回 30 处疑点。
- 对于可识别的纯色组合，使用计算样式估计文字对比度。普通文字使用 4.5∶1，大号文字使用 3∶1。渐变、滤镜、部分透明效果、背景叠层和遮挡可能影响判断，需人工核对。阈值依据 [W3C WCAG 2.2 对比度说明](https://www.w3.org/WAI/WCAG22/Understanding/contrast-minimum.html)。
- 公开网址只接受 HTTP 或 HTTPS 默认端口上的最终页面。服务检查 DNS 结果并连到已校验的数字地址，保留原始 Host 和 TLS 主机名。禁止自动重定向、内网和保留地址、凭据、环境代理。访问策略参考 [OWASP 服务端请求防护指南](https://cheatsheetseries.owasp.org/cheatsheets/Server_Side_Request_Forgery_Prevention_Cheat_Sheet.html) 与 [HTTPX TLS 主机名扩展](https://www.python-httpx.org/advanced/extensions/#sni_hostname)。
- Chromium 离线渲染，禁用网页脚本、Service Worker 和跨站资源。服务只代取同源 CSS 与静态 PNG、JPEG、WebP，最多 16 次附加请求，缓存上限为 8 MB。单页 HTML 和 CSS 文件分别上限 1 MB，单张图片上限 2 MB。依赖登录、脚本或外站资源的页面建议改用截图巡检。网络拦截参考 [Playwright Python 网络文档](https://playwright.dev/python/docs/network#missing-network-events-and-service-workers)。
- 一次仅运行一个压力测试，每次限时 35 秒。检验公开页面时启用 Chromium 沙箱。服务适合本地演示，部署至共享网络前需独立限制进出站访问和使用权限。

运行 `python -m pytest -q tests/app/test_stress.py` 可离线验证规则、截图、受限网络和参数边界。
