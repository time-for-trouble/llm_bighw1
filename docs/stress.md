# 网页压力测试

启动工作台，点「新建巡检」→「网页压力测试」或[直达测试表单](http://127.0.0.1:8000/?v=stress#stress)。默认地址是 [W3C WAI 的 CityLights 改进前首页](https://www.w3.org/WAI/demos/bad/before/home.html)。优先获取在线 HTML，图片和样式使用[官方演示包](https://www.w3.org/WAI/demos/bad/bad.zip)。仅此默认地址在无法加载时回退到包内 HTML，界面会注明来源。

默认四种宽度，每种宽度渲染原版和四个独立版本，共 20 页。取消全部压力场景可只测宽度。点击表格单元格打开疑点和修复建议，切换「同宽原版」核对变化，点「批量」返回。选择「查看截图」可以按缺陷类型筛选。导出「全部复核记录」可保留各版本测量值和原始框。

## 示例实测

本机 Chromium 使用 W3C 官方快照时的结果如下。每列数值为横向超出视口的像素数。即使数值为 0，局部文字仍可能越过容器边界。在线版本、字体、操作系统与浏览器差异会影响结果。

| 版本 | 320 px | 390 px | 768 px | 1280 px | 具体观察 |
| --- | ---: | ---: | ---: | ---: | --- |
| 原版 | 480 | 410 | 32 | 0 | 页面至少占用 800 px，390 px 时导航文字重叠 |
| 德文长文本 | 499 | 429 | 51 | 0 | 1280 px 下顶部报告链接越界约 49 px，新闻标题越界约 36 px，合计 3 处越界、2 处重叠 |
| 图片加载失败 | 480 | 410 | 32 | 0 | 390 px 下 7 张首屏图片加载失败，4 个导航入口缺少替代文字，1 处标志占位变窄 |
| 字号 150% | 531 | 461 | 83 | 0 | 三个窄视口均比原版多超出 51 px |
| 文字间距 | 485 | 415 | 37 | 0 | 三个窄视口多超出 5 px，四种宽度各出现 1 处约 8 px 的局部文字越界 |

## 离线结算页

点击「离线结算页」切换至 `demo:checkout`，可复现以下情况。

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

{"url":"https://www.w3.org/WAI/demos/bad/before/home.html","widths":[320,390,768,1280],"scenarios":["german","images","font","spacing"],"font_scale":1.5}
```

每次选择 1 至 4 个不同的宽度，范围为 320 至 1920 px。字号倍率为 1 至 2，按元素原有的计算字号统一放大。页面在每种宽度重新渲染，宽度小于 768 px 时高度为 844 px，其余为 800 px。设备像素比固定为 1。

传入 `scenarios` 时，先生成各宽度的 100% 原版，再独立应用各项变化。空数组仅测原版。省略此字段时兼容旧接口，每个宽度仅按指定倍率生成一张图。

| 场景 | 方法 |
| --- | --- |
| `german` | 本地词表翻译常见标签和标题。其余符合条件的短控件文案追加德语长词模拟本地化。不会逐句翻译全文，也不会把网页文字送到模型。 |
| `images` | 拦截图片请求。统计原版首屏已成功显示且尺寸至少 24 × 20 px 的内容图片。仅在缺少替代说明或占位宽高任一缩至原来一半以下等情况下提示疑点。塌陷框标在原位置。 |
| `font` | 记录每个元素原始计算字号后统一放大，避免嵌套重复放大。若未选择大于 1 的倍率则使用 150%。 |
| `spacing` | 字距 0.12 em，词距 0.16 em，行高 1.5，段落下边距 2 em。 |

响应包含 `source`、`warnings` 和 `pages`。来源包括 `citylights_live`、`citylights_snapshot`、`live` 和 `demo`。每页返回 `width`、`height`、`font_scale`、`scenario`、`image`（PNG data URL）、`notes`、`metrics`、`new_count` 及 `defects`。测量值依次记录横向超出量、与同宽原版的差值、处理文案数和缺图数。疑点按顶部和左侧位置排序，坐标相对于原始截图。

压力版按同宽原版的 DOM 元素位置与问题类型匹配，重叠按元素对匹配。原版未见的疑点标记 `new`。原有越界加重时展示像素差值，避免重复计为新问题。不同宽度分别统计，首屏进出视野也可能影响数量。表中优先列出新增类型，详情页展示完整列表。所有网页测量均使用 DOM 规则，独立于截图模型。

## 判断与限制

- 范围为静态首屏。根据文字容器的溢出尺寸、文字行框交集、图片绘制比例和页面横向滚动宽度生成疑点。每页最多检查 2500 个后代元素和 350 个文字行框，最多返回 30 处疑点。
- 对于可识别的纯色组合，使用计算样式估计文字对比度。普通文字使用 4.5∶1，大号文字使用 3∶1。渐变、滤镜、部分透明效果、背景叠层和遮挡可能影响判断，需人工核对。阈值依据 [W3C WCAG 2.2 对比度说明](https://www.w3.org/WAI/WCAG22/Understanding/contrast-minimum.html)。
- 公开网址只接受 HTTP 或 HTTPS 默认端口上的最终页面。服务检查 DNS 结果并连到已校验的数字地址，保留原始 Host 和 TLS 主机名。禁止自动重定向、内网和保留地址、凭据、环境代理。访问策略参考 [OWASP 服务端请求防护指南](https://cheatsheetseries.owasp.org/cheatsheets/Server_Side_Request_Forgery_Prevention_Cheat_Sheet.html) 与 [HTTPX TLS 主机名扩展](https://www.python-httpx.org/advanced/extensions/#sni_hostname)。
- Chromium 离线渲染，禁用网页脚本、Service Worker 和跨站资源。服务只代取同源 CSS 与静态 PNG、JPEG、WebP，最多 16 次附加请求，缓存上限为 8 MB。单页 HTML 和 CSS 文件分别上限 1 MB，单张图片上限 2 MB。依赖登录、脚本或外站资源的页面建议改用截图巡检。网络拦截参考 [Playwright Python 网络文档](https://playwright.dev/python/docs/network#missing-network-events-and-service-workers)。
- 一次仅运行一个压力测试，每次限时 35 秒。单张 PNG 上限 4 MB，全部 PNG 上限 24 MB。超出限制时请减少场景或宽度。检验公开页面时启用 Chromium 沙箱。服务适合本地演示，部署至共享网络前需独立限制进出站访问和使用权限。

运行 `python -m pytest -q tests/app/test_stress.py` 可离线验证规则、截图、受限网络和参数边界。
