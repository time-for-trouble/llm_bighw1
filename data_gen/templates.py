"""
Rich, realistic HTML/CSS page templates for UI-Audit dataset synthesis.
All visual assets use crisp inline SVG data URIs so rendering works 100% offline.
"""

from __future__ import annotations

import base64
import random
from dataclasses import dataclass
from typing import Dict, List, Tuple


@dataclass
class PageSpec:
    template_name: str
    viewport: Tuple[int, int]
    html: str
    theme_name: str


THEMES: List[Dict[str, str]] = [
    {
        "name": "indigo_light",
        "bg": "#f8fafc",
        "surface": "#ffffff",
        "border": "#e2e8f0",
        "text": "#0f172a",
        "muted": "#475569",
        "primary": "#4f46e5",
        "primary_text": "#ffffff",
        "accent": "#0ea5e9",
        "soft": "#eef2ff",
    },
    {
        "name": "emerald_light",
        "bg": "#f4f7f5",
        "surface": "#ffffff",
        "border": "#dce7e0",
        "text": "#111827",
        "muted": "#4b5563",
        "primary": "#059669",
        "primary_text": "#ffffff",
        "accent": "#14b8a6",
        "soft": "#ecfdf5",
    },
    {
        "name": "amber_warm",
        "bg": "#fafaf9",
        "surface": "#ffffff",
        "border": "#e7e5e4",
        "text": "#1c1917",
        "muted": "#57534e",
        "primary": "#d97706",
        "primary_text": "#ffffff",
        "accent": "#f59e0b",
        "soft": "#fffbeb",
    },
    {
        "name": "slate_blue",
        "bg": "#f1f5f9",
        "surface": "#ffffff",
        "border": "#cbd5e1",
        "text": "#0f172a",
        "muted": "#334155",
        "primary": "#2563eb",
        "primary_text": "#ffffff",
        "accent": "#38bdf8",
        "soft": "#eff6ff",
    },
    {
        "name": "rose_modern",
        "bg": "#fff8f8",
        "surface": "#ffffff",
        "border": "#f3d5d8",
        "text": "#1f2937",
        "muted": "#4b5563",
        "primary": "#e11d48",
        "primary_text": "#ffffff",
        "accent": "#fb7185",
        "soft": "#fff1f2",
    },
]


def _svg_data_uri(svg: str) -> str:
    encoded = base64.b64encode(svg.encode("utf-8")).decode("ascii")
    return f"data:image/svg+xml;base64,{encoded}"


def _make_product_svg(accent: str, bg: str, label: str) -> str:
    svg = f"""<svg xmlns="http://www.w3.org/2000/svg" width="400" height="260" viewBox="0 0 400 260">
      <defs>
        <linearGradient id="g" x1="0" y1="0" x2="1" y2="1">
          <stop offset="0%" stop-color="{bg}"/>
          <stop offset="100%" stop-color="{accent}" stop-opacity="0.22"/>
        </linearGradient>
      </defs>
      <rect width="400" height="260" rx="12" fill="url(#g)"/>
      <circle cx="200" cy="112" r="58" fill="{accent}" fill-opacity="0.18"/>
      <rect x="148" y="76" width="104" height="72" rx="14" fill="{accent}"/>
      <circle cx="200" cy="112" r="20" fill="#ffffff" fill-opacity="0.9"/>
      <text x="200" y="210" text-anchor="middle" font-family="sans-serif" font-size="20" font-weight="700" fill="#1e293b">{label}</text>
    </svg>"""
    return _svg_data_uri(svg)


def _make_chart_svg(primary: str, accent: str) -> str:
    svg = f"""<svg xmlns="http://www.w3.org/2000/svg" width="520" height="200" viewBox="0 0 520 200">
      <rect width="520" height="200" rx="10" fill="#f8fafc"/>
      <line x1="40" y1="165" x2="490" y2="165" stroke="#cbd5e1" stroke-width="2"/>
      <line x1="40" y1="125" x2="490" y2="125" stroke="#e2e8f0" stroke-dasharray="4 4"/>
      <line x1="40" y1="85" x2="490" y2="85" stroke="#e2e8f0" stroke-dasharray="4 4"/>
      <line x1="40" y1="45" x2="490" y2="45" stroke="#e2e8f0" stroke-dasharray="4 4"/>
      <rect x="70" y="105" width="38" height="60" rx="6" fill="{primary}" fill-opacity="0.75"/>
      <rect x="145" y="78" width="38" height="87" rx="6" fill="{primary}" fill-opacity="0.85"/>
      <rect x="220" y="92" width="38" height="73" rx="6" fill="{primary}" fill-opacity="0.75"/>
      <rect x="295" y="55" width="38" height="110" rx="6" fill="{primary}"/>
      <rect x="370" y="68" width="38" height="97" rx="6" fill="{accent}"/>
      <rect x="445" y="42" width="38" height="123" rx="6" fill="{primary}"/>
    </svg>"""
    return _svg_data_uri(svg)


def _base_css(t: Dict[str, str]) -> str:
    return f"""
    * {{ box-sizing: border-box; margin: 0; padding: 0; }}
    body {{
      font-family: "Microsoft YaHei", "PingFang SC", "Segoe UI", system-ui, -apple-system, sans-serif;
      background: {t['bg']};
      color: {t['text']};
      line-height: 1.5;
      overflow-x: hidden;
    }}
    .navbar {{
      display: flex;
      align-items: center;
      justify-content: space-between;
      padding: 16px 32px;
      background: {t['surface']};
      border-bottom: 1px solid {t['border']};
    }}
    .brand {{ font-size: 20px; font-weight: 700; color: {t['primary']}; letter-spacing: -0.3px; }}
    .nav-links {{ display: flex; gap: 24px; align-items: center; }}
    .nav-item {{ font-size: 14px; font-weight: 500; color: {t['muted']}; text-decoration: none; padding: 6px 10px; border-radius: 8px; }}
    .nav-item.active {{ background: {t['soft']}; color: {t['primary']}; font-weight: 600; }}
    .btn {{
      display: inline-flex;
      align-items: center;
      justify-content: center;
      padding: 10px 18px;
      border-radius: 8px;
      font-size: 14px;
      font-weight: 600;
      border: 1px solid transparent;
      cursor: pointer;
    }}
    .btn-primary {{ background: {t['primary']}; color: {t['primary_text']}; }}
    .btn-outline {{ background: {t['surface']}; color: {t['text']}; border-color: {t['border']}; }}
    .card {{
      background: {t['surface']};
      border: 1px solid {t['border']};
      border-radius: 14px;
      padding: 20px;
      box-shadow: 0 1px 3px rgba(15, 23, 42, 0.04);
    }}
    .muted {{ color: {t['muted']}; font-size: 13px; }}
    """


def build_saas_dashboard(rng: random.Random, theme: Dict[str, str]) -> PageSpec:
    brands = ["CloudPulse Pro", "DataDeck 工作台", "MetricFlow 控制台", "OpsVision 监控"]
    brand = rng.choice(brands)
    chart_uri = _make_chart_svg(theme["primary"], theme["accent"])
    kpis = [
        ("今日活跃用户", f"{rng.randint(12, 98)},{rng.randint(100, 999)}", "+14.2% 较上周"),
        ("接口平均耗时", f"{rng.randint(42, 185)} ms", "-8.6% 延迟优化"),
        ("订单转化率", f"{rng.uniform(3.1, 8.9):.2f}%", "+1.4% 环比提升"),
        ("自动化巡检通过率", f"{rng.uniform(94.0, 99.6):.1f}%", "共检测 1,240 项"),
    ]
    kpi_html = ""
    for idx, (label, val, delta) in enumerate(kpis):
        kpi_html += f"""
        <div class="card kpi-card" data-audit-id="kpi_card_{idx}" data-audit-role="card">
          <div class="muted" data-audit-id="kpi_label_{idx}" data-audit-role="contrast_text">{label}</div>
          <div class="kpi-value" data-audit-id="kpi_val_{idx}" data-audit-role="overlap_target">{val}</div>
          <div class="kpi-delta" data-audit-id="kpi_delta_{idx}" data-audit-role="overlap_sibling">{delta}</div>
        </div>
        """

    html = f"""<!DOCTYPE html>
<html lang="zh-CN">
<head>
  <meta charset="UTF-8" />
  <style>
    {_base_css(theme)}
    .container {{ max-width: 1180px; margin: 26px auto; padding: 0 24px; }}
    .page-header {{ display: flex; justify-content: space-between; align-items: center; margin-bottom: 22px; }}
    .page-title {{ font-size: 24px; font-weight: 700; }}
    .header-actions {{ display: flex; gap: 12px; align-items: center; }}
    .kpi-grid {{ display: grid; grid-template-columns: repeat(4, 1fr); gap: 16px; margin-bottom: 22px; }}
    .kpi-value {{ font-size: 28px; font-weight: 800; margin: 8px 0 4px; color: {theme['text']}; }}
    .kpi-delta {{ font-size: 12px; font-weight: 600; color: {theme['primary']}; }}
    .main-grid {{ display: grid; grid-template-columns: 2fr 1fr; gap: 20px; }}
    .section-title {{ font-size: 16px; font-weight: 700; margin-bottom: 12px; }}
    .chart-img {{ width: 100%; height: 210px; object-fit: contain; border-radius: 10px; display: block; }}
    .task-item {{ display: flex; justify-content: space-between; align-items: center; padding: 12px 0; border-bottom: 1px solid {theme['border']}; }}
    .task-item:last-child {{ border-bottom: none; }}
    .badge {{ font-size: 12px; padding: 4px 10px; border-radius: 999px; background: {theme['soft']}; color: {theme['primary']}; font-weight: 600; }}
    /* __INJECTED_BUG_CSS__ */
  </style>
</head>
<body>
  <header class="navbar">
    <div class="brand">{brand}</div>
    <nav class="nav-links">
      <a class="nav-item active" data-audit-id="nav_0" data-audit-role="nav_item">总览看板</a>
      <a class="nav-item" data-audit-id="nav_1" data-audit-role="nav_item">实时告警</a>
      <a class="nav-item" data-audit-id="nav_2" data-audit-role="nav_item">版本发布</a>
      <a class="nav-item" data-audit-id="nav_3" data-audit-role="nav_item">团队权限</a>
    </nav>
    <div class="header-actions">
      <button class="btn btn-outline" data-audit-id="btn_export" data-audit-role="button">导出周报数据</button>
      <button class="btn btn-primary" data-audit-id="btn_create" data-audit-role="button">新建巡检任务</button>
    </div>
  </header>
  <main class="container">
    <div class="page-header">
      <div>
        <h1 class="page-title" data-audit-id="main_heading" data-audit-role="overlap_target">生产环境运行健康总览</h1>
        <p class="muted" data-audit-id="main_subtitle" data-audit-role="overlap_sibling">实时追踪核心服务可用性、前端视觉回归状态与响应延迟指标</p>
      </div>
      <div class="header-actions">
        <button class="btn btn-outline" data-audit-id="btn_filter" data-audit-role="button">筛选近 7 天</button>
        <button class="btn btn-primary" data-audit-id="btn_deploy" data-audit-role="button">立即触发回归检测</button>
      </div>
    </div>
    <section class="kpi-grid">{kpi_html}</section>
    <section class="main-grid">
      <div class="card" data-audit-id="chart_card" data-audit-role="card">
        <div class="section-title">周度访问量与任务吞吐趋势</div>
        <img class="chart-img" src="{chart_uri}" alt="吞吐趋势图" data-audit-id="main_chart_img" data-audit-role="image" />
        <p class="muted" style="margin-top: 10px;" data-audit-id="chart_desc" data-audit-role="overflow_text">
          统计周期覆盖本周一至周日全量灰度流量，异常波动已自动关联至发布流水线编号 #2026-Q4。
        </p>
      </div>
      <div class="card" data-audit-id="side_card" data-audit-role="card">
        <div class="section-title">待处理发布检查项</div>
        <div class="task-item">
          <span data-audit-id="task_text_0" data-audit-role="overflow_text">结算页移动端按钮适配与文字换行校验</span>
          <span class="badge" data-audit-id="badge_0" data-audit-role="contrast_text">待审核</span>
        </div>
        <div class="task-item">
          <span data-audit-id="task_text_1" data-audit-role="contrast_text">登录页深浅色模式对比度达标检查</span>
          <span class="badge">通过</span>
        </div>
        <div class="task-item">
          <span data-audit-id="task_text_2" data-audit-role="contrast_text">商品详情头图比例与懒加载检查</span>
          <span class="badge">进行中</span>
        </div>
      </div>
    </section>
  </main>
</body>
</html>"""
    return PageSpec("saas_dashboard", (1200, 760), html, theme["name"])


def build_ecommerce_grid(rng: random.Random, theme: Dict[str, str]) -> PageSpec:
    products = [
        ("降噪蓝牙耳机 Pro", "¥ 599", "主动降噪 48dB · 40小时长续航 · 多设备无缝切换", "Headphones"),
        ("机械键盘 75% 铝坨坨", "¥ 429", "热插拔轴体 · 三模无线连接 · RGB 背光客制化", "Keyboard"),
        ("4K 便携显示器 15.6寸", "¥ 1,199", "100% sRGB 广色域 · Type-C 一线直连办公", "Monitor"),
    ]
    cards_html = ""
    for i, (title, price, desc, svg_label) in enumerate(products):
        img_uri = _make_product_svg(theme["primary"], theme["soft"], svg_label)
        cards_html += f"""
        <article class="card product-card" data-audit-id="prod_card_{i}" data-audit-role="card">
          <img class="product-img" src="{img_uri}" alt="{title}" data-audit-id="prod_img_{i}" data-audit-role="image" />
          <h3 class="product-title" data-audit-id="prod_title_{i}" data-audit-role="overlap_target">{title}</h3>
          <p class="muted product-desc" data-audit-id="prod_desc_{i}" data-audit-role="overlap_sibling">{desc}</p>
          <div class="product-footer">
            <span class="price" data-audit-id="prod_price_{i}" data-audit-role="contrast_text">{price}</span>
            <button class="btn btn-primary" data-audit-id="prod_btn_{i}" data-audit-role="button">加入购物车并结算</button>
          </div>
        </article>
        """

    html = f"""<!DOCTYPE html>
<html lang="zh-CN">
<head>
  <meta charset="UTF-8" />
  <style>
    {_base_css(theme)}
    .container {{ max-width: 1120px; margin: 28px auto; padding: 0 24px; }}
    .hero {{ display: flex; justify-content: space-between; align-items: center; background: {theme['soft']}; border: 1px solid {theme['border']}; border-radius: 16px; padding: 24px 28px; margin-bottom: 24px; }}
    .hero h1 {{ font-size: 24px; font-weight: 800; margin-bottom: 6px; }}
    .product-grid {{ display: grid; grid-template-columns: repeat(3, 1fr); gap: 20px; }}
    .product-card {{ display: flex; flex-direction: column; gap: 10px; }}
    .product-img {{ width: 100%; height: 185px; object-fit: cover; border-radius: 10px; display: block; }}
    .product-title {{ font-size: 17px; font-weight: 700; }}
    .product-desc {{ min-height: 40px; }}
    .product-footer {{ display: flex; justify-content: space-between; align-items: center; margin-top: 8px; gap: 8px; }}
    .price {{ font-size: 20px; font-weight: 800; color: {theme['primary']}; }}
    /* __INJECTED_BUG_CSS__ */
  </style>
</head>
<body>
  <header class="navbar">
    <div class="brand">TechMart 极客严选</div>
    <nav class="nav-links">
      <a class="nav-item active" data-audit-id="nav_0" data-audit-role="nav_item">热销数码</a>
      <a class="nav-item" data-audit-id="nav_1" data-audit-role="nav_item">外设装备</a>
      <a class="nav-item" data-audit-id="nav_2" data-audit-role="nav_item">企业采购</a>
      <a class="nav-item" data-audit-id="nav_3" data-audit-role="nav_item">售后服务</a>
    </nav>
    <button class="btn btn-outline" data-audit-id="btn_cart" data-audit-role="button">查看购物车 (3)</button>
  </header>
  <main class="container">
    <section class="hero" data-audit-id="hero_banner" data-audit-role="card">
      <div>
        <h1 data-audit-id="hero_title" data-audit-role="overlap_target">冬季开发者桌面效率装备节</h1>
        <p class="muted" data-audit-id="hero_sub" data-audit-role="overlap_sibling">全场精选硬件支持 7 天无理由退换，学生认证立享额外 9 折优惠。</p>
      </div>
      <button class="btn btn-primary" data-audit-id="btn_promo" data-audit-role="button">领取学生专属优惠券</button>
    </section>
    <section class="product-grid">{cards_html}</section>
  </main>
</body>
</html>"""
    return PageSpec("ecommerce_grid", (1200, 760), html, theme["name"])


def build_checkout_form(rng: random.Random, theme: Dict[str, str]) -> PageSpec:
    plan_name = rng.choice(["团队专业版 Pro", "企业协作套餐", "AI 算力月度包"])
    price = rng.choice(["¥ 299 / 月", "¥ 599 / 月", "¥ 199 / 月"])
    html = f"""<!DOCTYPE html>
<html lang="zh-CN">
<head>
  <meta charset="UTF-8" />
  <style>
    {_base_css(theme)}
    .wrap {{ max-width: 960px; margin: 36px auto; padding: 0 24px; display: grid; grid-template-columns: 1.5fr 1fr; gap: 24px; }}
    .form-title {{ font-size: 22px; font-weight: 800; margin-bottom: 6px; }}
    .field-group {{ margin-top: 16px; }}
    .field-label {{ display: block; font-size: 13px; font-weight: 600; margin-bottom: 6px; color: {theme['text']}; }}
    .input {{ width: 100%; padding: 10px 12px; border: 1px solid {theme['border']}; border-radius: 8px; font-size: 14px; background: {theme['surface']}; color: {theme['text']}; }}
    .row-2 {{ display: grid; grid-template-columns: 1fr 1fr; gap: 12px; }}
    .actions {{ display: flex; gap: 12px; margin-top: 22px; align-items: center; }}
    .summary-row {{ display: flex; justify-content: space-between; padding: 10px 0; border-bottom: 1px solid {theme['border']}; font-size: 14px; }}
    .total {{ font-size: 22px; font-weight: 800; color: {theme['primary']}; }}
    .notice {{ margin-top: 16px; padding: 12px; border-radius: 10px; background: {theme['soft']}; font-size: 13px; color: {theme['text']}; }}
    /* __INJECTED_BUG_CSS__ */
  </style>
</head>
<body>
  <header class="navbar">
    <div class="brand">NimbusPay 订阅结算</div>
    <nav class="nav-links">
      <a class="nav-item" data-audit-id="nav_0" data-audit-role="nav_item">选择方案</a>
      <a class="nav-item active" data-audit-id="nav_1" data-audit-role="nav_item">填写账单信息</a>
      <a class="nav-item" data-audit-id="nav_2" data-audit-role="nav_item">确认支付</a>
    </nav>
    <button class="btn btn-outline" data-audit-id="btn_help" data-audit-role="button">联系在线客服</button>
  </header>
  <main class="wrap">
    <section class="card" data-audit-id="form_card" data-audit-role="card">
      <h1 class="form-title" data-audit-id="form_heading" data-audit-role="overlap_target">填写开票与支付信息</h1>
      <p class="muted" data-audit-id="form_sub" data-audit-role="overlap_sibling">所有敏感信息均通过本地端到端加密传输，支付成功后立即生效。</p>
      <div class="field-group">
        <label class="field-label" data-audit-id="lbl_name" data-audit-role="contrast_text">联系人姓名</label>
        <input class="input" value="张明轩" data-audit-id="inp_name" data-audit-role="nav_item" />
      </div>
      <div class="field-group row-2">
        <div>
          <label class="field-label" data-audit-id="lbl_email" data-audit-role="contrast_text">接收电子发票邮箱</label>
          <input class="input" value="team-billing@example.com" />
        </div>
        <div>
          <label class="field-label" data-audit-id="lbl_phone" data-audit-role="contrast_text">联系电话</label>
          <input class="input" value="138-0013-8000" />
        </div>
      </div>
      <div class="field-group">
        <label class="field-label" data-audit-id="lbl_company" data-audit-role="contrast_text">公司 / 学校抬头</label>
        <input class="input" value="人工智能工程实验室" />
      </div>
      <div class="actions">
        <button class="btn btn-primary" data-audit-id="btn_submit" data-audit-role="button">确认并完成安全支付</button>
        <button class="btn btn-outline" data-audit-id="btn_cancel" data-audit-role="button">返回修改方案</button>
      </div>
    </section>
    <aside class="card" data-audit-id="summary_card" data-audit-role="card">
      <h2 style="font-size: 17px; font-weight: 700; margin-bottom: 12px;">订单明细</h2>
      <div class="summary-row"><span>已选方案</span><strong>{plan_name}</strong></div>
      <div class="summary-row"><span>计费周期</span><span>按月自动续费</span></div>
      <div class="summary-row"><span>立减优惠</span><span>- ¥ 50.00</span></div>
      <div class="summary-row" style="border-bottom: none; padding-top: 16px;">
        <span>应付总额</span>
        <span class="total" data-audit-id="total_price" data-audit-role="contrast_text">{price}</span>
      </div>
      <div class="notice" data-audit-id="billing_notice" data-audit-role="overflow_text">
        提示：您可以在任意计费周期结束前 24 小时随时在控制台一键取消订阅，不收取额外违约金。
      </div>
    </aside>
  </main>
</body>
</html>"""
    return PageSpec("checkout_form", (1080, 720), html, theme["name"])


def build_mobile_app_feed(rng: random.Random, theme: Dict[str, str]) -> PageSpec:
    banner_uri = _make_product_svg(theme["primary"], theme["soft"], "UI-Audit Mobile")
    html = f"""<!DOCTYPE html>
<html lang="zh-CN">
<head>
  <meta charset="UTF-8" />
  <style>
    {_base_css(theme)}
    body {{ background: {theme['bg']}; }}
    .mobile-shell {{ width: 100%; min-height: 100vh; padding: 16px; display: flex; flex-direction: column; gap: 14px; }}
    .top-bar {{ display: flex; justify-content: space-between; align-items: center; padding: 8px 4px; }}
    .app-title {{ font-size: 19px; font-weight: 800; color: {theme['text']}; }}
    .pill-row {{ display: flex; gap: 8px; align-items: center; }}
    .pill {{ padding: 6px 12px; border-radius: 999px; font-size: 13px; background: {theme['surface']}; border: 1px solid {theme['border']}; color: {theme['muted']}; font-weight: 600; }}
    .pill.active {{ background: {theme['primary']}; color: #fff; border-color: {theme['primary']}; }}
    .banner-img {{ width: 100%; height: 170px; object-fit: cover; border-radius: 12px; display: block; margin-bottom: 10px; }}
    .feed-title {{ font-size: 17px; font-weight: 700; margin-bottom: 4px; }}
    .action-bar {{ display: flex; gap: 10px; margin-top: 12px; }}
    /* __INJECTED_BUG_CSS__ */
  </style>
</head>
<body>
  <div class="mobile-shell">
    <div class="top-bar">
      <div class="app-title">校园智生活 App</div>
      <button class="btn btn-outline" style="padding: 6px 12px; font-size: 12px;" data-audit-id="mob_notify" data-audit-role="button">消息通知</button>
    </div>
    <div class="pill-row">
      <span class="pill active" data-audit-id="pill_0" data-audit-role="nav_item">推荐</span>
      <span class="pill" data-audit-id="pill_1" data-audit-role="nav_item">课程表</span>
      <span class="pill" data-audit-id="pill_2" data-audit-role="nav_item">实验室预约</span>
      <span class="pill" data-audit-id="pill_3" data-audit-role="nav_item">失物招领</span>
    </div>
    <div class="card" data-audit-id="mob_card_0" data-audit-role="card">
      <img class="banner-img" src="{banner_uri}" alt="活动横幅" data-audit-id="mob_img_0" data-audit-role="image" />
      <h2 class="feed-title" data-audit-id="mob_title_0" data-audit-role="overlap_target">2026 秋季 AI 工程创新挑战赛报名开启</h2>
      <p class="muted" data-audit-id="mob_desc_0" data-audit-role="overlap_sibling">3–5 人自由组队，聚焦多模态推理与轻量模型端侧部署，本周五晚截止提交。</p>
      <div class="action-bar">
        <button class="btn btn-primary" style="flex: 1;" data-audit-id="mob_btn_join" data-audit-role="button">立即组队报名参加</button>
        <button class="btn btn-outline" data-audit-id="mob_btn_detail" data-audit-role="button">查看赛制说明</button>
      </div>
    </div>
    <div class="card" data-audit-id="mob_card_1" data-audit-role="card">
      <h3 class="feed-title" data-audit-id="mob_title_1" data-audit-role="contrast_text">图书馆自习室余位实时提醒</h3>
      <p class="muted" data-audit-id="mob_overflow_1" data-audit-role="overflow_text">
        当前三楼东区研讨室剩余座位 14 个，四楼静音区剩余 6 个，支持扫码入座与临时离座保留 30 分钟。
      </p>
    </div>
  </div>
</body>
</html>"""
    return PageSpec("mobile_app_feed", (540, 820), html, theme["name"])


TEMPLATE_BUILDERS = [
    build_saas_dashboard,
    build_ecommerce_grid,
    build_checkout_form,
    build_mobile_app_feed,
]


def sample_random_page(rng: random.Random) -> PageSpec:
    theme = rng.choice(THEMES)
    builder = rng.choice(TEMPLATE_BUILDERS)
    return builder(rng, theme)
