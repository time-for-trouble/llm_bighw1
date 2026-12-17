'use strict';

const { makeSyntheticPngDataUri } = require('./png-utils.cjs');
const { contrastRatio } = require('./quality.cjs');

/**
 * 23 Independent Web Page Template Families:
 * - Pilot (2): pf01, pf02
 * - Train (15): f01 .. f15
 * - Val (3):   f16 .. f18
 * - Test (3):  f19 .. f21
 *
 * Each family is an original, MIT-licensed self-contained HTML/CSS archetype with
 * distinct structural layout, visual language, domain copy (zh + en), theme palettes,
 * deterministic synthetic PNG artwork, and 5 independent target DOM slots.
 */

const THEME_PALETTES = [
  // Light neutral slate
  { id: 'slate_light', pageBg: '#f4f6f9', cardBg: '#ffffff', altBg: '#eef2f6', headerBg: '#0f172a', headerFg: '#f8fafc', text: '#111827', muted: '#475569', border: '#dbe2ea', accent: '#2563eb', accentFg: '#ffffff', accent2: '#0ea5e9', noticeBg: '#f8fafc', badgeBg: '#dbeafe', badgeFg: '#1d4ed8' },
  // Warm sand & terracotta
  { id: 'warm_sand', pageBg: '#faf7f2', cardBg: '#ffffff', altBg: '#f4ede4', headerBg: '#3b2416', headerFg: '#fff8f1', text: '#1f1916', muted: '#574c45', border: '#e6d8c8', accent: '#c2410c', accentFg: '#ffffff', accent2: '#f59e0b', noticeBg: '#fffbeb', badgeBg: '#ffedd5', badgeFg: '#9a3412' },
  // Mint emerald
  { id: 'mint_clinic', pageBg: '#f0f7f4', cardBg: '#ffffff', altBg: '#e4f2ec', headerBg: '#064e3b', headerFg: '#ecfdf5', text: '#0f2922', muted: '#3c5a51', border: '#cde4da', accent: '#047857', accentFg: '#ffffff', accent2: '#10b981', noticeBg: '#ecfdf5', badgeBg: '#d1fae5', badgeFg: '#065f46' },
  // Indigo studio
  { id: 'indigo_pro', pageBg: '#f3f4fa', cardBg: '#ffffff', altBg: '#e8eaf6', headerBg: '#1e1b4b', headerFg: '#eef2ff', text: '#18182b', muted: '#4b4d6b', border: '#d6d9ec', accent: '#4f46e5', accentFg: '#ffffff', accent2: '#7c3aed', noticeBg: '#eef2ff', badgeBg: '#e0e7ff', badgeFg: '#3730a3' },
  // Editorial paper
  { id: 'paper_press', pageBg: '#f6f5f0', cardBg: '#fffefb', altBg: '#ece9df', headerBg: '#1c1917', headerFg: '#fafaf9', text: '#1c1917', muted: '#524e4a', border: '#d8d3c8', accent: '#b91c1c', accentFg: '#ffffff', accent2: '#d97706', noticeBg: '#fafaf9', badgeBg: '#fee2e2', badgeFg: '#991b1b' },
  // Dark developer console
  { id: 'midnight_dev', pageBg: '#0b1120', cardBg: '#111827', altBg: '#1e293b', headerBg: '#020617', headerFg: '#f1f5f9', text: '#f1f5f9', muted: '#cbd5e1', border: '#334155', accent: '#0284c7', accentFg: '#ffffff', accent2: '#38bdf8', noticeBg: '#1e293b', badgeBg: '#0c4a6e', badgeFg: '#e0f2fe' },
  // Charcoal amber
  { id: 'obsidian_gold', pageBg: '#141417', cardBg: '#1d1e24', altBg: '#272932', headerBg: '#0a0a0d', headerFg: '#fafafa', text: '#f4f4f5', muted: '#c4c4cc', border: '#3a3c47', accent: '#b45309', accentFg: '#ffffff', accent2: '#f59e0b', noticeBg: '#24262f', badgeBg: '#451a03', badgeFg: '#fef3c7' },
  // Ocean teal
  { id: 'ocean_teal', pageBg: '#eef6f8', cardBg: '#ffffff', altBg: '#dfeef2', headerBg: '#134e4a', headerFg: '#f0fdfa', text: '#102a33', muted: '#42606b', border: '#c5dce3', accent: '#0f766e', accentFg: '#ffffff', accent2: '#06b6d4', noticeBg: '#f0fdfa', badgeBg: '#ccfbf1', badgeFg: '#115e59' },
];

/**
 * Dynamically pick a foreground hex color on `bgHex` whose WCAG 2.2 contrast ratio
 * falls inside [minRatio, maxRatio]. Guarantees exact WCAG compliance or controlled failure.
 */
function pickColorForContrastRange(bgHex, minRatio, maxRatio, preferDark = null) {
  const rBg = parseInt(bgHex.slice(1, 3), 16);
  const gBg = parseInt(bgHex.slice(3, 5), 16);
  const bBg = parseInt(bgHex.slice(5, 7), 16);
  const isLightBg = (0.2126 * rBg + 0.7152 * gBg + 0.0722 * bBg) > 128;
  const goDark = preferDark !== null ? preferDark : isLightBg;
  const targetRgb = goDark ? [15, 23, 42] : [248, 250, 252];

  // Sweep interpolation factor t in [0.05, 1.0]
  let best = null;
  const mid = (minRatio + maxRatio) / 2;
  for (let i = 1; i <= 200; i++) {
    const t = i / 200;
    const r = Math.round(rBg + (targetRgb[0] - rBg) * t);
    const g = Math.round(gBg + (targetRgb[1] - gBg) * t);
    const b = Math.round(bBg + (targetRgb[2] - bBg) * t);
    const hex = '#' + [r, g, b].map((v) => v.toString(16).padStart(2, '0')).join('');
    const ratio = contrastRatio(hex, bgHex);
    if (ratio >= minRatio && ratio <= maxRatio) {
      if (!best || Math.abs(ratio - mid) < Math.abs(best.ratio - mid)) {
        best = { hex, ratio };
      }
    }
  }
  if (best) return best;
  // Fallback extreme
  const fallbackHex = goDark ? '#111827' : '#f8fafc';
  return { hex: fallbackHex, ratio: contrastRatio(fallbackHex, bgHex) };
}

/**
 * Family definitions: 2 pilot + 21 formal families.
 * Each has distinct layoutShell, headerStyle, cardRadius, imgAspect, imageStyle, and rich zh/en copy banks.
 */
const FAMILIES = {
  // ======================= PILOT FAMILIES (2) =======================
  pf01: {
    id: 'pf01',
    split: 'pilot',
    name: '会员订阅确认页',
    domain: 'membership_checkout',
    layoutShell: 'split_checkout',
    headerStyle: 'solid_bar',
    cardRadius: 10,
    imgNatural: [360, 220],
    imgStyle: 2,
    palettes: [0, 3, 1],
    zh: {
      brand: '星辰云会员',
      nav: ['套餐', '订单', '发票'],
      tag: '年度尊享计划 · 自动续费可随时关闭',
      overlapHead: ['订阅权益与计费周期说明', '升级团队版后的席位变更规则', '当前订单包含的云端服务清单'],
      overlapBody: ['开通后立即生效，账单周期内可随时调整席位数量并按日折算差价。', '包含高速同步空间、版本历史保留与专属技术支持通道。', '支持对公转账与增值税电子普通发票自动开具。'],
      clipBtn: ['确认订单并立即开通', '下载年度账单明细表', '切换对公支付并结算'],
      contrastText: ['优惠码已自动抵扣首年服务费，次年将按标准年费价格续期。', '若需开具企业抬头电子发票，请在支付完成后七日内提交信息。', '当前价格已包含基础存储额度，超出部分按实际用量按月计费。'],
      alignTitle: ['完成订阅支付', '核对账户并确认开通'],
      alignBody: ['请核对上方订阅周期与抵扣金额，点击下方按钮进入安全收银台。', '提交后系统将锁定当前优惠费率，并在三分钟内完成权益发放。'],
      alignBtn: ['立即支付', '确认开通'],
      meta: [['订单号', 'SUB-2026-0842'], ['应付金额', '¥ 468.00']],
    },
    en: {
      brand: 'NovaCloud Pro',
      nav: ['Plans', 'Billing', 'Invoices'],
      tag: 'Annual Workspace Tier · Cancel anytime',
      overlapHead: ['Subscription Scope & Renewal Schedule', 'Workspace Seat Proration Policy', 'Included Cloud Storage & Audit Tools'],
      overlapBody: ['Your plan activates right away and seats can be adjusted with daily proration.', 'Includes version history, priority support, and encrypted team backups.', 'Automated PDF receipts are sent to the workspace billing contact.'],
      clipBtn: ['Confirm Order & Subscribe', 'Download Full Billing Sheet', 'Apply Voucher & Continue'],
      contrastText: ['Promotional credit applies to the first billing term before standard renewal.', 'Company tax details can be added on the invoice page within seven days.', 'Storage beyond the included quota is metered monthly at standard rates.'],
      alignTitle: ['Complete Subscription', 'Review & Activate Plan'],
      alignBody: ['Verify the billing period and discount summary above before continuing.', 'Your promotional rate is locked once payment authorization succeeds.'],
      alignBtn: ['Pay Now', 'Activate'],
      meta: [['Order ID', 'SUB-2026-0842'], ['Total Due', '$68.00']],
    },
  },
  pf02: {
    id: 'pf02',
    split: 'pilot',
    name: '企业通知公告中心',
    domain: 'enterprise_notice',
    layoutShell: 'sidebar_shell',
    headerStyle: 'minimal_border',
    cardRadius: 6,
    imgNatural: [380, 220],
    imgStyle: 3,
    palettes: [2, 0, 5],
    zh: {
      brand: '协通内网公告',
      nav: ['全部通知', '研发部', '运维通告'],
      tag: '全员必读 · 2026 第四季度维护窗口',
      overlapHead: ['核心集群例行升级与维护安排', '跨区网络切换期间的注意事项', '研发环境镜像仓库迁移进度说明'],
      overlapBody: ['本周六凌晨两点至四点将进行主干路由维护，期间部分报表查询可能短暂延迟。', '请各业务线负责人提前确认值班联系人，并暂停非必要定时批处理任务。', '维护完成后系统将自动恢复队列消费，无需人工重启服务节点。'],
      clipBtn: ['查看完整影响服务清单', '导出维护窗口排期日历', '订阅集群状态变更提醒'],
      contrastText: ['如在升级窗口外发现登录异常，请优先核对单点登录令牌有效期。', '本次变更不涉及生产数据库表结构修改，历史数据保持只读可用。', '外部回调接口将保留双轨兼容十四天，请尽快升级客户端版本。'],
      alignTitle: ['确认已阅本次公告', '提交部门值班反馈'],
      alignBody: ['阅读上方维护窗口安排后，请点击下方按钮完成团队回执登记。', '所有研发与测试小组需在周五下午六点前完成确认。'],
      alignBtn: ['确认已阅', '登记回执'],
      meta: [['发布部门', '基础架构组'], ['优先级', 'P1 重要']],
    },
    en: {
      brand: 'SyncOps Bulletin',
      nav: ['All Notices', 'Platform', 'Security'],
      tag: 'Mandatory Read · Q4 Maintenance Window',
      overlapHead: ['Core Cluster Upgrade & Maintenance Plan', 'Cross-Region Failover Operational Notes', 'Container Registry Migration Timeline'],
      overlapBody: ['Scheduled routing maintenance runs Saturday 02:00–04:00 UTC with brief reporting delays.', 'Team leads should verify on-call contacts and pause non-critical nightly batch jobs.', 'Queued tasks resume automatically once primary health checks turn green.'],
      clipBtn: ['Inspect Affected Services List', 'Export Maintenance Calendar', 'Subscribe to Status Alerts'],
      contrastText: ['Check SSO token expiration first if sign-in fails outside the maintenance window.', 'Production database schemas remain unchanged and read replicas stay online.', 'Legacy webhook endpoints remain supported for fourteen days after cutover.'],
      alignTitle: ['Acknowledge Bulletin', 'Confirm On-Call Readiness'],
      alignBody: ['After reviewing the upgrade schedule above, record your team acknowledgement.', 'All engineering squads must confirm readiness prior to Friday 18:00.'],
      alignBtn: ['Acknowledge', 'Confirm'],
      meta: [['Published By', 'Infra Ops'], ['Severity', 'High']],
    },
  },

  // ======================= TRAIN FAMILIES (15: f01..f15) =======================
  f01: {
    id: 'f01',
    split: 'train',
    name: '电商结算页',
    domain: 'ecommerce_checkout',
    layoutShell: 'split_checkout',
    headerStyle: 'solid_bar',
    cardRadius: 12,
    imgNatural: [360, 240],
    imgStyle: 2,
    palettes: [1, 0, 4, 2],
    zh: {
      brand: '优品严选商城',
      nav: ['购物车', '确认订单', '支付'],
      tag: '限时满减活动 · 预计次日送达',
      overlapHead: ['商品配送与保价服务明细', '极速冷链包装及签收须知', '跨境直邮清关与税费说明'],
      overlapBody: ['本订单由中心仓直发，支持七天无理由退换及上门取件服务。', '签收时请核对外箱封签是否完好，如有破损可直接拒收并联系客服。', '已自动为您匹配顺丰次日达线路，预计明天下午六点前派送。'],
      clipBtn: ['确认订单并立即付款', '查看可用优惠券与津贴', '修改收货地址与配送时段'],
      contrastText: ['平台优惠券与店铺满减已自动叠加，部分特价配件不参与折上折。', '电子发票将在确认收货后自动推送至您绑定的个人邮箱。', '提交订单后请在十五分钟内完成支付，逾期库存将自动释放。'],
      alignTitle: ['确认结算信息', '提交并前往收银台'],
      alignBody: ['请核对收件人信息、商品数量和优惠抵扣，确认无误后点击下方按钮。', '支持快捷银行卡、余额及企业采购卡组合支付。'],
      alignBtn: ['提交订单', '去付款'],
      meta: [['共 3 件商品', '运费免邮'], ['实付总额', '¥ 329.00']],
    },
    en: {
      brand: 'Verve Market',
      nav: ['Cart', 'Checkout', 'Payment'],
      tag: 'Seasonal Promo · Express Delivery Eligible',
      overlapHead: ['Shipping Method & Package Protection', 'Express Courier Handling Guidelines', 'Order Summary & Return Eligibility'],
      overlapBody: ['Dispatched directly from the regional hub with free 14-day return pickup.', 'Inspect the tamper seal upon arrival and contact support for damaged parcels.', 'Estimated arrival is tomorrow before 18:00 via tracked priority courier.'],
      clipBtn: ['Confirm Order & Pay Now', 'Browse Eligible Promo Codes', 'Change Delivery Time Slot'],
      contrastText: ['Storewide discounts apply automatically; clearance items are excluded.', 'Digital receipts are delivered to your account email once the parcel ships.', 'Inventory is reserved for fifteen minutes after checkout initiation.'],
      alignTitle: ['Finalize Your Order', 'Proceed to Secure Checkout'],
      alignBody: ['Review shipping details and applied savings above before placing the order.', 'Credit cards, wallet balance, and corporate vouchers are supported.'],
      alignBtn: ['Place Order', 'Pay Now'],
      meta: [['Items (3)', 'Free Ship'], ['Order Total', '$142.50']],
    },
  },
  f02: {
    id: 'f02',
    split: 'train',
    name: 'SaaS 数据仪表盘',
    domain: 'analytics_dashboard',
    layoutShell: 'sidebar_shell',
    headerStyle: 'minimal_border',
    cardRadius: 8,
    imgNatural: [400, 240],
    imgStyle: 3,
    palettes: [0, 5, 3, 7],
    zh: {
      brand: 'MetricPulse 洞察',
      nav: ['概览', '漏斗', '留存', '告警'],
      tag: '实时口径 · 最近 30 天转化趋势',
      overlapHead: ['活跃用户留存与渠道归因摘要', '本周核心转化漏斗波动解析', '移动端首屏耗时与跳出率对比'],
      overlapBody: ['过去七天自然搜索与站内推荐带来六成以上新增激活，次日留存环比提升。', '支付环节转化较上周略有回落，建议结合移动端慢查询日志定位原因。', '所有指标均已剔除内部测试账号与爬虫流量，每十分钟刷新一次。'],
      clipBtn: ['导出完整多维分析报表', '配置自定义异常波动告警', '同步当前看板至周报模板'],
      contrastText: ['统计口径按北京时间零点切分，跨时区用户归属以首次触发事件为准。', '样本量低于一百条的细分维度已自动隐藏置信区间以避免误导。', '历史明细数据保留一百八十天，归档报表可在下载中心随时获取。'],
      alignTitle: ['发布本周经营简报', '刷新指标并生成快照'],
      alignBody: ['确认上方图表筛选条件无误后，可将当前视图分享给产品与增长团队。', '生成的只读快照链接默认有效七天，并记录访问审计日志。'],
      alignBtn: ['分享简报', '生成快照'],
      meta: [['DAU', '48,920'], ['转化率', '6.42%']],
    },
    en: {
      brand: 'MetricPulse BI',
      nav: ['Overview', 'Funnels', 'Cohorts', 'Alerts'],
      tag: 'Live Pipeline · Trailing 30-Day Performance',
      overlapHead: ['Retention Trend & Channel Attribution', 'Weekly Checkout Funnel Variance Notes', 'Mobile Latency vs Bounce Rate Summary'],
      overlapBody: ['Organic search and referral campaigns drove over sixty percent of activations.', 'Checkout completion dipped slightly mid-week; correlate with mobile API traces.', 'Internal QA traffic and synthetic probes are excluded automatically.'],
      clipBtn: ['Export Full Cohort CSV Report', 'Configure Anomaly Alert Rules', 'Pin Chart to Executive Digest'],
      contrastText: ['Daily buckets align to UTC midnight based on each user first session timestamp.', 'Segments under one hundred events omit confidence intervals automatically.', 'Raw event logs are retained for 180 days with archive exports available.'],
      alignTitle: ['Publish Weekly Snapshot', 'Share Dashboard View'],
      alignBody: ['Verify the active date filters above before distributing this report link.', 'Read-only snapshots expire in seven days and log viewer access.'],
      alignBtn: ['Share Link', 'Publish'],
      meta: [['Active Users', '48,920'], ['Conversion', '6.42%']],
    },
  },
  f03: {
    id: 'f03',
    split: 'train',
    name: '账号与安全设置页',
    domain: 'account_settings',
    layoutShell: 'settings_tabs',
    headerStyle: 'clean_light',
    cardRadius: 8,
    imgNatural: [320, 200],
    imgStyle: 0,
    palettes: [0, 3, 2, 5],
    zh: {
      brand: '云盾账号中心',
      nav: ['资料', '安全', '设备', '授权'],
      tag: '双重验证已开启 · 上次登录来自上海',
      overlapHead: ['登录保护与可信设备管理策略', '二次验证恢复码与密钥轮换', '第三方应用访问权限审计记录'],
      overlapBody: ['当新设备尝试登录您的账号时，系统将要求动态口令或硬件安全密钥确认。', '建议每季度检查一次已授权会话，并及时移除不再使用的旧终端。', '若遗失验证器设备，可使用离线保存的十组一次性恢复码找回权限。'],
      clipBtn: ['重新生成十组离线恢复码', '管理已绑定的硬件安全密钥', '查看近九十天登录审计日志'],
      contrastText: ['关闭二次验证将同步降低部分敏感财务接口的调用额度上限。', '系统不会以短信或邮件形式向您索取动态验证码或主密码。', '修改主邮箱后，原有待处理的团队邀请链接需要重新发送确认。'],
      alignTitle: ['保存安全策略变更', '应用当前账号保护配置'],
      alignBody: ['修改上方安全选项后，请点击下方按钮立即保存并同步至所有在线设备。', '保存后除本机外的活跃令牌将在下次刷新时重新校验。'],
      alignBtn: ['保存设置', '立即应用'],
      meta: [['安全等级', '高'], ['可信设备', '3 台']],
    },
    en: {
      brand: 'ShieldID Console',
      nav: ['Profile', 'Security', 'Devices', 'Tokens'],
      tag: '2FA Active · Last sign-in from Seattle',
      overlapHead: ['Sign-In Protection & Trusted Devices', 'Two-Factor Recovery Codes & Passkeys', 'Connected OAuth Applications Audit'],
      overlapBody: ['Unrecognized devices require a hardware passkey or time-based verification code.', 'Review active sessions quarterly and revoke access for retired laptops.', 'Store offline backup codes securely in case your authenticator is lost.'],
      clipBtn: ['Regenerate Offline Backup Codes', 'Manage Hardware Security Keys', 'Review 90-Day Access History'],
      contrastText: ['Disabling two-factor authentication restricts high-privilege billing endpoints.', 'Support staff will never request your master password or one-time codes.', 'Changing the primary email invalidates pending workspace invitations.'],
      alignTitle: ['Save Security Preferences', 'Apply Account Policy'],
      alignBody: ['Review the authentication rules above before applying changes across sessions.', 'Other active devices will re-authenticate on their next token refresh.'],
      alignBtn: ['Save Changes', 'Apply Policy'],
      meta: [['Trust Score', 'Strong'], ['Devices', '3 Active']],
    },
  },
  f04: {
    id: 'f04',
    split: 'train',
    name: '文章与新闻阅读页',
    domain: 'editorial_article',
    layoutShell: 'editorial_press',
    headerStyle: 'masthead',
    cardRadius: 4,
    imgNatural: [420, 220],
    imgStyle: 1,
    palettes: [4, 1, 0, 7],
    zh: {
      brand: '前沿观察周刊',
      nav: ['深度', '设计', '工程', '专栏'],
      tag: '专题报道 · 2026 年 12 月刊',
      overlapHead: ['界面可读性如何在小屏时代重塑产品体验', '移动端排版网格与视觉层次的演进观察', '从像素回归到语义巡检的前端质检变迁'],
      overlapBody: ['随着多端设备分辨率碎片化加剧，固定宽度的按钮和硬编码间距正成为常见故障源。', '越来越多设计系统开始在构建前引入自动化视觉抽检，以降低线上回归成本。', '本文结合多家工程团队的实践案例，梳理界面缺陷的高发场景与排查思路。'],
      clipBtn: ['收藏本文并加入离线阅读列表', '订阅设计工程每周精选专栏', '下载本期深度报告完整合集'],
      contrastText: ['本文观点仅代表作者个人观察，引用数据均来自公开技术白皮书。', '订阅读者可在个人书架查看历史合集，随时在邮件底部一键退订。', '如需转载本文图表或段落，请保留原始出处与作者署名信息。'],
      alignTitle: ['加入每周读者通讯', '获取下期专题推送'],
      alignBody: ['每周五上午发送一篇精选设计工程长文，无广告弹窗，随时可取消订阅。', '点击下方按钮即可将本专栏加入您的默认订阅清单。'],
      alignBtn: ['订阅专栏', '加入书架'],
      meta: [['作者', '林知夏'], ['阅读约', '6 分钟']],
    },
    en: {
      brand: 'Frontline Review',
      nav: ['Essays', 'Design', 'Systems', 'Archive'],
      tag: 'Feature Story · December 2026 Issue',
      overlapHead: ['How Mobile Typography Shapes Product Trust', 'Responsive Grid Systems Under Real Copy Load', 'From Pixel Diffs to Semantic Visual Audits'],
      overlapBody: ['As viewport diversity widens, rigid button widths and tight margins trigger frequent regressions.', 'Engineering teams increasingly pair design tokens with automated visual verification.', 'We examine field studies showing where layout defects slip past functional tests.'],
      clipBtn: ['Bookmark & Save for Offline Reading', 'Subscribe to Weekly Design Dispatch', 'Download Full Issue PDF Bundle'],
      contrastText: ['Views expressed are those of the contributors using publicly available benchmarks.', 'Subscribers can browse past digests online or opt out in one click.', 'Attribution is required when republishing diagrams or quoted excerpts.'],
      alignTitle: ['Join the Weekly Dispatch', 'Follow This Column'],
      alignBody: ['One deeply reported engineering essay every Friday morning with zero clutter.', 'Click below to add this series to your personal reading digest.'],
      alignBtn: ['Subscribe', 'Follow'],
      meta: [['Byline', 'Maya Lin'], ['Read Time', '6 min']],
    },
  },
  f05: {
    id: 'f05',
    split: 'train',
    name: '商品详情页',
    domain: 'product_detail',
    layoutShell: 'gallery_buybox',
    headerStyle: 'clean_light',
    cardRadius: 10,
    imgNatural: [360, 270],
    imgStyle: 2,
    palettes: [1, 0, 2, 3],
    zh: {
      brand: '森物工业设计',
      nav: ['新品', '桌面设备', '配件', '售后'],
      tag: '2026 旗舰款 · 两年官方质保',
      overlapHead: ['航空级铝合金机身与静音散热结构', '三模低延迟无线连接与长效续航', '可拆卸磁吸腕托与人体工学倾角'],
      overlapBody: ['整机采用 CNC 一体精雕工艺，表面阳极氧化处理细腻耐磨，适配多种桌面风格。', '内置四千毫安时电池，在关闭背光模式下可连续使用超过三周无需频繁充电。', '出厂预润滑轴体搭配双层消音垫，提供干脆利落且不扰人的敲击手感。'],
      clipBtn: ['加入购物车并选择以旧换新', '查看详细参数与包装清单表', '预约线下门店真机体验时段'],
      contrastText: ['官方提供十五天无理由退换及两年核心部件免费保修服务。', '不同批次键帽字符印刷可能存在极细微色差，均属于正常工艺范围。', '礼盒定制刻字订单需额外增加两个工作日排产，不支持中途改字。'],
      alignTitle: ['立即选购旗舰套装', '确认版本并加入购物袋'],
      alignBody: ['当前配色现货充足，下午四点前下单当日顺丰发出。', '支持花呗及主流信用卡六期免息分期。'],
      alignBtn: ['立即购买', '加入购物袋'],
      meta: [['规格', '深空灰 · 84键'], ['售价', '¥ 899']],
    },
    en: {
      brand: 'NordCraft Gear',
      nav: ['New', 'Desk', 'Accessories', 'Care'],
      tag: '2026 Flagship · 2-Year Direct Warranty',
      overlapHead: ['CNC Anodized Aluminum Chassis & Acoustic Foam', 'Tri-Mode Wireless Connectivity & Battery Life', 'Magnetic Wrist Rest & Ergonomic Tilt Angles'],
      overlapBody: ['Machined from a single aluminum block with a matte bead-blasted finish built to last.', 'The 4000mAh internal cell delivers over three weeks of cord-free daily productivity.', 'Factory-lubed tactile switches pair with dual silicone gaskets for quiet typing.'],
      clipBtn: ['Add to Cart with Trade-In Credit', 'Compare Full Technical Spec Sheet', 'Reserve In-Store Hands-On Demo'],
      contrastText: ['Includes a 30-day return window and two years of direct hardware coverage.', 'Minor tonal variation across anodized batches is a natural part of finishing.', 'Custom laser-engraved orders require two additional business days before shipping.'],
      alignTitle: ['Order the Studio Edition', 'Select Bundle & Continue'],
      alignBody: ['In stock for same-day dispatch on orders placed before 16:00 local time.', 'Zero-interest installments available at checkout.'],
      alignBtn: ['Buy Now', 'Add to Bag'],
      meta: [['Edition', 'Graphite 84'], ['Price', '$189.00']],
    },
  },
  f06: {
    id: 'f06',
    split: 'train',
    name: '在线课程详情页',
    domain: 'course_landing',
    layoutShell: 'hero_banner_cards',
    headerStyle: 'solid_bar',
    cardRadius: 10,
    imgNatural: [380, 220],
    imgStyle: 0,
    palettes: [3, 0, 7, 1],
    zh: {
      brand: '极光公开课',
      nav: ['课程库', '训练营', '学习路径'],
      tag: '实战进阶 · 含 12 个端到端项目',
      overlapHead: ['多模态应用工程与模型微调实战', '从数据清洗到低显存部署的完整链路', '课程大纲、实验环境与答疑机制'],
      overlapBody: ['本课程围绕真实工程案例展开，涵盖数据构建、量化微调与接口联调等核心环节。', '每周配备代码评审与实验检查表，帮助学员在普通单卡环境下跑通完整闭环。', '完课并提交结业项目的同学可获得电子结业证书及开源作品集指导。'],
      clipBtn: ['免费试看前三节实战导学课', '下载完整十六周课程大纲手册', '加入本期学习社群并领取资料'],
      contrastText: ['课程视频与配套代码仓库长期有效，不限制回放次数与设备数量。', '实验章节默认提供本地轻量脚本与云端 GPU 启动模板两种方案。', '开课七日内且观看进度未满两成时，可在个人中心自助申请全额退费。'],
      alignTitle: ['立即报名本期课程', '锁定早鸟优惠名额'],
      alignBody: ['本期实战营将于下周一正式开营，助教团队全程跟踪代码作业。', '点击下方按钮完成报名并解锁预习资料包。'],
      alignBtn: ['立即报名', '加入课程'],
      meta: [['课时', '36 节'], ['学员评分', '4.9 / 5.0']],
    },
    en: {
      brand: 'Aurora Academy',
      nav: ['Catalog', 'Bootcamps', 'Tracks'],
      tag: 'Hands-On Track · 12 Guided Labs',
      overlapHead: ['Applied Multimodal Systems & Fine-Tuning', 'Data Pipelines to Quantized Local Serving', 'Curriculum Scope, Labs & Mentorship'],
      overlapBody: ['Walk through real production workflows covering dataset hygiene, QLoRA, and APIs.', 'Weekly rubrics and reproducible notebooks run smoothly on single-GPU setups.', 'Graduates earn a verifiable certificate and portfolio architecture review.'],
      clipBtn: ['Preview First Three Lab Modules', 'Download 16-Week Syllabus PDF', 'Join Cohort Study Group Now'],
      contrastText: ['Lifetime access to recorded lectures and starter repositories is included.', 'Each lab provides both a local CPU fallback script and a GPU notebook.', 'Full self-service refunds are available within seven days under twenty percent progress.'],
      alignTitle: ['Enroll in Next Cohort', 'Reserve Your Seat'],
      alignBody: ['Live office hours kick off next Monday with dedicated mentor code reviews.', 'Confirm enrollment below to unlock the setup checklist immediately.'],
      alignBtn: ['Enroll Now', 'Join Track'],
      meta: [['Lessons', '36 Modules'], ['Rating', '4.9 / 5.0']],
    },
  },
  f07: {
    id: 'f07',
    split: 'train',
    name: '团队协作任务页',
    domain: 'project_task',
    layoutShell: 'sidebar_shell',
    headerStyle: 'clean_light',
    cardRadius: 6,
    imgNatural: [380, 220],
    imgStyle: 3,
    palettes: [0, 3, 5, 2],
    zh: {
      brand: 'FlowBoard 协作',
      nav: ['需求池', '迭代看板', '缺陷', '里程碑'],
      tag: 'UI-418 · 当前迭代 Sprint 14',
      overlapHead: ['移动端结账页按钮截断与对齐修复', '视觉走查回归用例补充与验收标准', '联调环境接口错误码映射核对'],
      overlapBody: ['在 390 像素窄屏下主操作按钮文案出现右侧裁切，需放宽宽度并允许必要折行。', '同时复核同组标题、正文与确认按钮的左边缘一致性，确保符合设计规范。', '请在合并前附上桌面与移动双视口截图对比，并运行自动化校验测试。'],
      clipBtn: ['关联代码合并请求并触发构建', '导出当前迭代所有待验收清单', '指派视觉质检人员进行二次复核'],
      contrastText: ['任务状态流转至待发布前，必须通过全部单元测试与端到端冒烟检查。', '优先级变更将自动通知所属模块负责人及迭代协调人。', '历史评论记录与附件版本默认归档保存，不支持彻底删除。'],
      alignTitle: ['推进任务状态', '提交验收并通知测试'],
      alignBody: ['完成本地验证与截图核对后，可将此工单流转至下一验收阶段。', '流转后系统会在协作群内自动推送变更卡片。'],
      alignBtn: ['提交验收', '标记完成'],
      meta: [['负责人', '陈默'], ['截止日', '12月20日']],
    },
    en: {
      brand: 'FlowBoard PM',
      nav: ['Backlog', 'Board', 'Issues', 'Releases'],
      tag: 'UI-418 · Active Sprint 14',
      overlapHead: ['Fix Narrow-Viewport Button Clipping & Alignment', 'Add Visual QA Regression Coverage Notes', 'Verify Error Code Mapping on Staging'],
      overlapBody: ['At 390px viewport width the checkout CTA clips trailing characters and needs flexible width.', 'Confirm left-edge alignment across heading, body text, and primary action button.', 'Attach mobile and desktop verification captures before merging the pull request.'],
      clipBtn: ['Link Pull Request & Trigger CI', 'Export Sprint QA Checklist CSV', 'Request Design Reviewer Sign-Off'],
      contrastText: ['Unit tests and smoke checks must pass before moving issues to Ready for Release.', 'Priority changes automatically notify the component owner and sprint lead.', 'Comment revisions and uploaded artifacts are archived for audit traceability.'],
      alignTitle: ['Advance Issue Status', 'Hand Off to QA'],
      alignBody: ['Once local checks pass, transition this ticket to Ready for Verification.', 'Connected team channels will receive an automated status card.'],
      alignBtn: ['Move to QA', 'Mark Ready'],
      meta: [['Assignee', 'M. Chen'], ['Due Date', 'Dec 20']],
    },
  },
  f08: {
    id: 'f08',
    split: 'train',
    name: '酒店民宿预订页',
    domain: 'hotel_booking',
    layoutShell: 'split_checkout',
    headerStyle: 'solid_bar',
    cardRadius: 12,
    imgNatural: [400, 250],
    imgStyle: 1,
    palettes: [7, 1, 2, 0],
    zh: {
      brand: '栖山旅居',
      nav: ['目的地', '精选房源', '行程单'],
      tag: '海景大床房 · 含双人早餐',
      overlapHead: ['房型设施说明与退改保障政策', '入住办理时间与免费接驳班车', '周边步行可达景点与餐饮推荐'],
      overlapBody: ['房间位于高层东侧，配备全景落地窗、独立浴缸及全屋智能温控系统。', '入住前四十八小时可免费取消并全额退还房费，逾期将收取首晚费用。', '前台全天二十四小时开放，如需延迟退房请提前半日致电礼宾部确认。'],
      clipBtn: ['查看全部房型设施与平面图', '对比含早与不含早连住价格', '联系酒店礼宾部预约接机服务'],
      contrastText: ['房价已包含服务费与基础税费，当地城市环保税需在前台单独缴纳。', '根据住宿登记规定，每位入住宾客均需出示有效身份证件原件。', '加床及儿童洗漱用品数量有限，建议在提交预订时同步备注需求。'],
      alignTitle: ['确认入住日期与房型', '锁定今日优惠房价'],
      alignBody: ['核对入住离店日期与人数无误后，点击下方按钮立即保留房间。', '支持到店现付或在线担保，无需预先扣除押金。'],
      alignBtn: ['立即预订', '保留房间'],
      meta: [['2 晚总价', '¥ 1,280'], ['评分', '4.8 超赞']],
    },
    en: {
      brand: 'HarborStay',
      nav: ['Stays', 'Collections', 'Trips'],
      tag: 'Ocean View King · Breakfast Included',
      overlapHead: ['Suite Amenities & Flexible Cancellation Policy', 'Check-In Hours & Complimentary Airport Shuttle', 'Walkable Landmarks & Dining Highlights'],
      overlapBody: ['East-facing upper floor suite featuring panoramic windows and climate control.', 'Cancel up to 48 hours prior to arrival for a full refund with zero penalty.', 'Front desk operates 24/7; late checkout requests are confirmed based on availability.'],
      clipBtn: ['Inspect Room Floorplan & Amenities', 'Compare Multi-Night Rate Plans', 'Schedule Complimentary Shuttle'],
      contrastText: ['Nightly rates include standard service charges; local city tax is collected on site.', 'All registered guests must present government-issued photo ID at check-in.', 'Extra cribs are limited and should be requested in the booking notes.'],
      alignTitle: ['Confirm Stay Details', 'Reserve This Suite'],
      alignBody: ['Verify your arrival dates and guest count above to hold today rate.', 'No deposit is charged until the free cancellation window closes.'],
      alignBtn: ['Book Stay', 'Reserve'],
      meta: [['2 Nights', '$340.00'], ['Guest Score', '4.8 / 5']],
    },
  },
  f09: {
    id: 'f09',
    split: 'train',
    name: 'SaaS 套餐定价页',
    domain: 'pricing_plans',
    layoutShell: 'hero_banner_cards',
    headerStyle: 'clean_light',
    cardRadius: 12,
    imgNatural: [380, 220],
    imgStyle: 3,
    palettes: [3, 0, 5, 7],
    zh: {
      brand: 'KiteCloud 云平台',
      nav: ['产品', '定价', '客户案例', '文档'],
      tag: '按年计费立省 20% · 14 天免费试用',
      overlapHead: ['团队专业版配额与并发计算说明', '企业定制部署与专属服务等级协议', '按量超额计费规则与预算预警设置'],
      overlapBody: ['专业版包含无限协作项目、自动化构建流水线及每日增量备份恢复能力。', '支持随时从基础版平滑升级，已付费用将自动折算抵扣剩余周期。', '管理员可在计费面板设定月度预算上限，达到八成时自动发送邮件提醒。'],
      clipBtn: ['对比全部版本功能与配额明细', '预约架构师获取企业专属报价', '下载合规资质与安全白皮书'],
      contrastText: ['试用期结束后若未主动绑定支付方式，账号将自动降级为只读免费版。', '页面所示价格均不含地区增值税，结算时将依据开票地区自动计算。', '开源非营利组织可凭仓库认证信息申请免费团队版赞助配额。'],
      alignTitle: ['开启 14 天免费试用', '升级至团队专业版'],
      alignBody: ['无需绑定信用卡即可完整体验全部团队协作与自动化巡检能力。', '随时可在工作区设置中调整席位或切换计费周期。'],
      alignBtn: ['免费试用', '立即升级'],
      meta: [['团队版', '¥ 99 / 席位'], ['可用性 SLA', '99.95%']],
    },
    en: {
      brand: 'KiteCloud',
      nav: ['Product', 'Pricing', 'Stories', 'Docs'],
      tag: 'Save 20% Annually · 14-Day Free Trial',
      overlapHead: ['Team Pro Quotas & Parallel Build Runners', 'Enterprise Dedicated VPC & Uptime SLA', 'Usage-Based Overage & Budget Alerts'],
      overlapBody: ['Team Pro unlocks unlimited repositories, automated pipelines, and daily backups.', 'Upgrade seamlessly from Starter with unused balance credited automatically.', 'Admins can enforce monthly spend caps with automated threshold notifications.'],
      clipBtn: ['Compare Full Tier Feature Matrix', 'Contact Sales for Custom Quote', 'Download SOC2 Security Brief'],
      contrastText: ['Accounts revert to the read-only free tier after trial unless billing is added.', 'Listed prices exclude applicable regional sales tax calculated at checkout.', 'Verified open-source maintainers qualify for complimentary team seats.'],
      alignTitle: ['Start 14-Day Free Trial', 'Upgrade to Team Pro'],
      alignBody: ['No credit card required to explore full team collaboration and CI workflows.', 'Adjust seats or switch billing cadence anytime from workspace settings.'],
      alignBtn: ['Start Trial', 'Upgrade'],
      meta: [['Team Pro', '$19 / seat'], ['Uptime SLA', '99.95%']],
    },
  },
  f10: {
    id: 'f10',
    split: 'train',
    name: '活动报名与日程页',
    domain: 'event_registration',
    layoutShell: 'ticket_split',
    headerStyle: 'solid_bar',
    cardRadius: 10,
    imgNatural: [380, 220],
    imgStyle: 0,
    palettes: [1, 3, 4, 6],
    zh: {
      brand: '2026 前端工程峰会',
      nav: ['议程', '讲师', '会场', '购票'],
      tag: '12 月 28 日 · 上海国际会议中心',
      overlapHead: ['主会场主题演讲与下午分论坛安排', '参会签到流程与现场工作坊须知', '往届演讲回放与大会资料获取方式'],
      overlapBody: ['上午聚焦大模型工程实践与多端体验优化，下午设四个实战工作坊分会场。', '凭电子票二维码于主厅签到处换取参会胸牌及大会定制技术手册。', '所有购票参会者均可在会后两周内观看完整高清录播与讲师课件。'],
      clipBtn: ['查看完整两天议程与讲师介绍', '申请团体购票优惠与对公发票', '导出大会日程至个人日历应用'],
      contrastText: ['早鸟票一经售出不支持退票，可在开会前七日内免费转让给同行同事。', '工作坊席位按现场签到顺序安排，建议自备充满电的笔记本电脑。', '会场提供免费饮用水与茶歇，午餐需凭餐券于二层宴会厅领取。'],
      alignTitle: ['登记参会门票', '锁定个人早鸟席位'],
      alignBody: ['填写姓名与邮箱即可锁定参会资格，电子签到码将实时发送至您的手机。', '学生与开源贡献者可凭证明享五折参会票价。'],
      alignBtn: ['立即报名', '购买门票'],
      meta: [['早鸟票', '¥ 299'], ['余票', '42 席']],
    },
    en: {
      brand: 'Frontend Summit 26',
      nav: ['Agenda', 'Speakers', 'Venue', 'Tickets'],
      tag: 'Dec 28 · Harbor Convention Center',
      overlapHead: ['Main Stage Keynotes & Afternoon Workshops', 'Badge Pickup & Hands-On Lab Checklist', 'Session Recordings & Slide Deck Access'],
      overlapBody: ['Morning talks cover AI engineering and visual QA; afternoon tracks feature live labs.', 'Present your QR pass at the main lobby desk to collect your conference badge.', 'Ticket holders receive full HD video replays and slide downloads after the event.'],
      clipBtn: ['Browse Full Two-Day Session Guide', 'Request Group Pass & Invoice', 'Add Summit Schedule to Calendar'],
      contrastText: ['Early-bird passes are non-refundable but may be reassigned up to seven days prior.', 'Workshop seating is first come, first served; bring a charged laptop.', 'Refreshments are served in the atrium; lunch vouchers are included in badges.'],
      alignTitle: ['Register Your Pass', 'Claim Early-Bird Seat'],
      alignBody: ['Reserve your conference pass today and receive your digital check-in QR code.', 'Student and open-source contributor discounts apply at verification.'],
      alignBtn: ['Register', 'Get Pass'],
      meta: [['Early Bird', '$79.00'], ['Remaining', '42 Seats']],
    },
  },
  f11: {
    id: 'f11',
    split: 'train',
    name: '云存储文件管理页',
    domain: 'cloud_drive',
    layoutShell: 'sidebar_shell',
    headerStyle: 'clean_light',
    cardRadius: 8,
    imgNatural: [360, 240],
    imgStyle: 2,
    palettes: [0, 7, 2, 5],
    zh: {
      brand: '轻盘 TeamDrive',
      nav: ['我的文件', '共享空间', '近期', '回收站'],
      tag: '已用 42.6 GB / 200 GB · 自动同步中',
      overlapHead: ['设计稿源包与评审版本历史记录', '外部访客只读分享链接权限说明', '大文件断点续传与跨端缓存策略'],
      overlapBody: ['当前目录已开启三十天历史版本回溯，误删或覆盖的稿件可一键还原。', '团队成员默认拥有评论与下载权限，外部协作方需通过访问密码校验。', '开启本地智能缓存后，常用素材将在后台静默同步以节省等待时间。'],
      clipBtn: ['批量打包下载当前选中文件夹', '生成带有效期的加密外链地址', '清理三十天前旧版本释放空间'],
      contrastText: ['回收站中的文件将在三十天后彻底清除，清除后无法通过工单恢复。', '单次网页端上传支持最大十吉字节文件，超大归档建议使用桌面客户端。', '修改共享目录权限后，已失效的旧链接将立即停止预览与下载。'],
      alignTitle: ['同步并共享当前目录', '邀请协作成员查看'],
      alignBody: ['确认上方文件版本与权限范围后，点击下方按钮将目录共享给项目组。', '成员接收通知后可直接在浏览器中在线预览标注。'],
      alignBtn: ['共享目录', '上传文件'],
      meta: [['文件数', '128 项'], ['版本', 'v14 最新']],
    },
    en: {
      brand: 'TeamDrive Vault',
      nav: ['My Files', 'Shared', 'Recent', 'Trash'],
      tag: '42.6 GB of 200 GB Used · Syncing',
      overlapHead: ['Design Asset Bundle & Revision History', 'External Read-Only Link Permissions', 'Chunked Uploads & Offline Sync Rules'],
      overlapBody: ['Thirty-day version history is enabled so overwritten assets restore in one click.', 'Workspace members can comment and download; external guests require a passcode.', 'Smart local caching syncs active folders quietly in the background.'],
      clipBtn: ['Download Selected Folder Archive', 'Create Expiring Encrypted Link', 'Purge Old Revisions to Free Space'],
      contrastText: ['Items in Trash are permanently removed after thirty days without recovery.', 'Browser uploads support files up to 10 GB; use the desktop app for larger archives.', 'Revoking folder access immediately disables previously distributed links.'],
      alignTitle: ['Share Project Folder', 'Sync Workspace Assets'],
      alignBody: ['Confirm the active revision and access scope above before sharing with reviewers.', 'Invited collaborators can inspect previews directly in the browser.'],
      alignBtn: ['Share Folder', 'Upload'],
      meta: [['Items', '128 Files'], ['Revision', 'v14 Latest']],
    },
  },
  f12: {
    id: 'f12',
    split: 'train',
    name: '帮助中心工单提交页',
    domain: 'support_ticket',
    layoutShell: 'settings_tabs',
    headerStyle: 'solid_bar',
    cardRadius: 8,
    imgNatural: [380, 220],
    imgStyle: 3,
    palettes: [2, 0, 7, 1],
    zh: {
      brand: '微光客户支持',
      nav: ['知识库', '提交工单', '服务状态'],
      tag: '平均首次响应 25 分钟 · 工作日全天',
      overlapHead: ['提交技术排查工单前的自检步骤', '日志截图采集与脱敏处理建议', '紧急生产故障升级与值班电话'],
      overlapBody: ['请在描述中注明问题发生时间、浏览器版本及复现步骤，以便工程师快速定位。', '上传页面截图前建议遮盖客户手机号、令牌密钥等敏感业务字段。', '若影响核心线上交易，请将优先级设为高并同步附上请求追踪编号。'],
      clipBtn: ['查看相似故障自助排查知识库', '上传本地诊断日志与截图压缩包', '查询历史已提交工单处理进度'],
      contrastText: ['普通咨询工单按提交顺序在工作日处理，周末仅响应一级故障告警。', '工单关闭后七日内若问题复现，可直接回复邮件重新开启同一单号。', '附件单文件限制二十兆字节以内，支持常见图片与纯文本日志格式。'],
      alignTitle: ['提交新支持工单', '发送排查请求给工程师'],
      alignBody: ['确认问题分类与复现信息已填写完整，点击下方按钮立即创建工单。', '创建成功后系统将发送受理编号至您的联系邮箱。'],
      alignBtn: ['提交工单', '立即发送'],
      meta: [['当前队列', '畅通'], ['服务等级', '标准支持']],
    },
    en: {
      brand: 'Lumen Helpdesk',
      nav: ['Docs', 'New Ticket', 'Status'],
      tag: 'Avg First Reply 25 min · Mon–Fri',
      overlapHead: ['Pre-Submission Troubleshooting Checklist', 'Capturing Logs & Redacting Sensitive Data', 'Escalating Production-Critical Outages'],
      overlapBody: ['Include timestamps, browser version, and reproduction steps for faster triage.', 'Mask API tokens, emails, and customer records before attaching screenshots.', 'For checkout or login outages, attach the request trace ID for priority routing.'],
      clipBtn: ['Search Related Knowledge Articles', 'Attach Diagnostic Logs & Captures', 'Track Existing Support Tickets'],
      contrastText: ['Standard requests are answered in order on weekdays; Sev-1 runs 24/7.', 'Closed tickets can be reopened within seven days by replying to the thread.', 'Attachments up to 20 MB are accepted in PNG, JPEG, PDF, or plain text logs.'],
      alignTitle: ['Submit Support Ticket', 'Send to Engineering'],
      alignBody: ['Verify the category and reproduction summary above before creating the case.', 'A tracking reference will be emailed as soon as the ticket is logged.'],
      alignBtn: ['Submit Ticket', 'Send Case'],
      meta: [['Queue', 'Normal'], ['Plan', 'Standard']],
    },
  },
  f13: {
    id: 'f13',
    split: 'train',
    name: '金融理财产品页',
    domain: 'fintech_portfolio',
    layoutShell: 'split_checkout',
    headerStyle: 'minimal_border',
    cardRadius: 10,
    imgNatural: [400, 230],
    imgStyle: 3,
    palettes: [6, 0, 5, 7],
    zh: {
      brand: '衡信财富管理',
      nav: ['总览', '稳健精选', '持仓', '账单'],
      tag: 'R2 中低风险 · 每日开放申赎',
      overlapHead: ['资产配置比例与历史净值波动分析', '申购确认规则与赎回到账周期说明', '管理费率结构及阶梯持有优惠'],
      overlapBody: ['组合以高等级利率债与同业存单为主，兼顾流动性与中长期稳健收益目标。', '交易日十五点前提交的申购申请按当日净值确认，十五点后顺延至下一交易日。', '连续持有满九十天可免除赎回手续费，分红方式支持现金分红或红利再投资。'],
      clipBtn: ['查看完整持仓明细与季度报告', '试算不同持有周期的预估费用', '下载产品说明书与风险揭示书'],
      contrastText: ['历史业绩表现不代表未来收益承诺，投资前请结合自身风险承受能力审慎决策。', '如遇法定节假日，净值披露与赎回资金划转将按交易所休市安排顺延。', '本页面展示数据仅供参考，最终确认份额以登记结算机构回执为准。'],
      alignTitle: ['发起定投或单笔申购', '确认风险测评并继续'],
      alignBody: ['请先阅读上方费率与开放规则，确认符合您的资金使用计划后继续操作。', '资金全程由合作银行专户托管，支持绑定储蓄卡快捷转入。'],
      alignBtn: ['立即申购', '设置定投'],
      meta: [['起购金额', '¥ 1,000'], ['风险等级', 'R2 稳健']],
    },
    en: {
      brand: 'Meridian Wealth',
      nav: ['Summary', 'Portfolios', 'Holdings', 'Ledger'],
      tag: 'Moderate-Low Risk · Daily Liquidity',
      overlapHead: ['Asset Allocation & Historical Volatility', 'Subscription Cutoff & Settlement Window', 'Management Fee Schedule & Holding Tiers'],
      overlapBody: ['Balanced around investment-grade treasuries and short-duration money instruments.', 'Orders placed before 15:00 market time settle at the same-day closing NAV.', 'Redemption fees are waived after ninety calendar days of continuous holding.'],
      clipBtn: ['Inspect Quarterly Holdings Report', 'Estimate Fee Impact Over Time', 'Download Official Prospectus PDF'],
      contrastText: ['Past performance does not guarantee future returns; review risk suitability first.', 'Market holidays defer NAV publication and settlement to the next business day.', 'Displayed figures are indicative until confirmed by the transfer agent.'],
      alignTitle: ['Start Recurring Plan', 'Review & Subscribe'],
      alignBody: ['Confirm the fee schedule and liquidity window above before funding your order.', 'Client assets remain ring-fenced with our regulated custodian bank.'],
      alignBtn: ['Invest Now', 'Set Schedule'],
      meta: [['Minimum', '$500.00'], ['Risk Tier', 'Tier 2']],
    },
  },
  f14: {
    id: 'f14',
    split: 'train',
    name: '美食外卖店铺页',
    domain: 'food_delivery',
    layoutShell: 'gallery_buybox',
    headerStyle: 'solid_bar',
    cardRadius: 14,
    imgNatural: [380, 240],
    imgStyle: 1,
    palettes: [1, 4, 2, 0],
    zh: {
      brand: '味巷精选外送',
      nav: ['招牌套餐', '小食饮品', '评价'],
      tag: '营业中 · 预计 28 分钟送达',
      overlapHead: ['现烤谷饲牛排轻食能量碗双人餐', '食材溯源说明与常见过敏原提示', '保温配送包装与准时达保障服务'],
      overlapBody: ['甄选当日新鲜低温慢煮鸡胸与炭烤时蔬，搭配自制黑椒油醋汁，少油低负担。', '所有餐品下单后现做现装，使用可降解防漏餐盒保持主菜温热与沙拉爽脆。', '如需去葱蒜、少辣或分装酱料，请在结算页备注栏中勾选偏好选项。'],
      clipBtn: ['自定义配菜口味与加购饮品', '查看商家食品经营许可与后厨', '领取本店满六十减十五元红包'],
      contrastText: ['配送费根据实时距离与高峰时段动态计算，会员订单自动减免基础运费。', '本套餐含坚果碎与芝麻酱料，对相关食材过敏的顾客请务必提前备注。', '商家出餐后暂不支持修改地址，如需协助请第一时间联系骑手或客服。'],
      alignTitle: ['选好餐品立即下单', '加入餐篮并去结算'],
      alignBody: ['当前厨房出餐顺畅，现在下单预计半小时内送达您的办公楼前台。', '支持无接触放置指定外卖柜并拍照通知。'],
      alignBtn: ['去结算', '加入餐篮'],
      meta: [['起送', '¥ 25'], ['月售', '2,480+']],
    },
    en: {
      brand: 'BistroLane Eats',
      nav: ['Combos', 'Sides', 'Reviews'],
      tag: 'Open Now · Est. 28 min delivery',
      overlapHead: ['Chargrilled Steak & Harvest Grain Bowl', 'Ingredient Sourcing & Allergen Notice', 'Insulated Packaging & On-Time Promise'],
      overlapBody: ['Prepared to order with slow-roasted greens, warm grains, and house citrus dressing.', 'Packed in compostable vented containers so hot entrees stay crisp in transit.', 'Select dressing-on-the-side or spice preferences before checking out.'],
      clipBtn: ['Customize Toppings & Add Drinks', 'View Kitchen Hygiene & Permits', 'Claim $6 Off Orders Over $35'],
      contrastText: ['Delivery fees vary by distance and peak demand; members save on base fees.', 'Contains toasted sesame and tree nuts; specify allergies in checkout notes.', 'Address edits lock once the kitchen starts cooking your order.'],
      alignTitle: ['Ready to Order?', 'Add Combo to Basket'],
      alignBody: ['Kitchen prep times are currently short with tracked courier drop-off.', 'Contactless lobby delivery with photo confirmation is available.'],
      alignBtn: ['Checkout', 'Add to Bag'],
      meta: [['Min Order', '$15.00'], ['Rating', '4.9 ★']],
    },
  },
  f15: {
    id: 'f15',
    split: 'train',
    name: '开发者 API 控制台',
    domain: 'developer_api',
    layoutShell: 'sidebar_shell',
    headerStyle: 'minimal_border',
    cardRadius: 6,
    imgNatural: [400, 220],
    imgStyle: 0,
    palettes: [5, 6, 0, 3],
    zh: {
      brand: 'DevGate API',
      nav: ['密钥', '用量', '日志', 'Webhook'],
      tag: 'v2.4 稳定版 · 华东节点健康',
      overlapHead: ['接口鉴权令牌生命周期与轮换规范', '并发限流窗口与指数退避重试建议', '多模态推理端点延迟与状态码说明'],
      overlapBody: ['生产密钥仅在创建时完整展示一次，请妥善注入环境变量并避免提交至代码库。', '默认单项目限流为每分钟六百次请求，触发限流时响应头将返回建议等待秒数。', '建议对服务端超时错误采用带随机抖动的指数退避重试，避免瞬时雪崩。'],
      clipBtn: ['创建新的只读测试环境访问密钥', '导出近七天错误请求追踪样本', '配置签名校验与异步回调地址'],
      contrastText: ['吊销旧密钥将在六十秒内于全部边缘网关生效，请先完成新密钥灰度切换。', '沙箱环境不会产生实际计费，但返回结果仅用于联调结构验证。', '超过三十天未活跃的临时调试令牌将被系统自动标记为待清理状态。'],
      alignTitle: ['签发生产访问密钥', '更新网关限流配置'],
      alignBody: ['请确认已为当前应用分配最小必要权限，再点击下方按钮生成密钥。', '所有密钥变更均会写入组织安全审计日志。'],
      alignBtn: ['生成密钥', '保存配置'],
      meta: [['今日调用', '18,420'], ['成功率', '99.92%']],
    },
    en: {
      brand: 'DevGate Console',
      nav: ['API Keys', 'Usage', 'Logs', 'Webhooks'],
      tag: 'v2.4 Stable · US-East Healthy',
      overlapHead: ['Token Lifecycle & Zero-Downtime Rotation', 'Rate Limit Windows & Exponential Backoff', 'Multimodal Endpoint Latency & Error Codes'],
      overlapBody: ['Production keys display once upon creation; inject via secrets rather than git.', 'Default project quota allows 600 requests per minute with Retry-After headers.', 'Use jittered exponential backoff on 503/504 errors to prevent thundering herds.'],
      clipBtn: ['Create Scoped Sandbox API Key', 'Export 7-Day Failed Trace JSON', 'Configure Webhook Signing Secret'],
      contrastText: ['Revoked tokens propagate across edge gateways within sixty seconds.', 'Sandbox traffic is free of charge and returns deterministic mock payloads.', 'Unused temporary tokens expire automatically after thirty idle days.'],
      alignTitle: ['Issue Production Key', 'Update Gateway Policy'],
      alignBody: ['Verify least-privilege scopes above before minting a new credential.', 'Every credential action is recorded in your organization audit trail.'],
      alignBtn: ['Create Key', 'Save Rules'],
      meta: [['Calls Today', '18,420'], ['Success', '99.92%']],
    },
  },

  // ======================= VAL FAMILIES (3: f16..f18) =======================
  f16: {
    id: 'f16',
    split: 'val',
    name: '招聘职位详情页',
    domain: 'job_listing',
    layoutShell: 'val_job_portal',
    headerStyle: 'clean_light',
    cardRadius: 10,
    imgNatural: [380, 230],
    imgStyle: 0,
    palettes: [3, 0, 2, 1],
    zh: {
      brand: '伯乐直聘空间',
      nav: ['热招职位', '团队文化', '校招', '进度'],
      tag: '杭州 / 混合办公 · 高级前端工程师',
      overlapHead: ['岗位核心职责与跨团队协作方向', '期望具备的技术栈与工程实践经验', '面试流程、福利待遇与成长支持'],
      overlapBody: ['负责核心设计系统与自动化视觉质检工具的架构演进，提升大团队交付质量。', '与算法及测试同学紧密协作，落地低延迟交互工作台与高质量可视化组件。', '团队坚持代码评审与文档沉淀，提供年度技术大会预算及灵活远程办公日。'],
      clipBtn: ['上传简历附件并填写内推编号', '收藏该职位并订阅相似岗位提醒', '查看研发团队技术博客与开源项目'],
      contrastText: ['投递后五个工作日内无论是否进入面试，招聘团队均会通过邮件反馈进展。', '简历文件支持常见文档与便携格式，个人隐私信息仅用于本次招聘评估。', '同一候选人半年内最多可同时申请两个不同方向的技术岗位。'],
      alignTitle: ['立即投递此职位', '发送简历给招聘团队'],
      alignBody: ['确认上方岗位职责与工作地点符合预期后，点击下方按钮快速提交申请。', '支持直接关联个人技术主页或开源作品集链接。'],
      alignBtn: ['立即投递', '申请职位'],
      meta: [['薪资范围', '30k–48k'], ['经验要求', '3–5 年']],
    },
    en: {
      brand: 'TalentCraft',
      nav: ['Open Roles', 'Culture', 'Campus', 'Status'],
      tag: 'Hybrid · Senior Frontend Engineer',
      overlapHead: ['Core Responsibilities & Design System Scope', 'Preferred Engineering Background & Tooling', 'Interview Loop & Annual Learning Stipend'],
      overlapBody: ['Lead architecture for component libraries and automated visual QA workflows.', 'Partner closely with ML and QA engineers to ship responsive inspection tools.', 'We value clear RFCs, thoughtful code reviews, and flexible hybrid schedules.'],
      clipBtn: ['Upload Resume & Referral Code', 'Save Role & Enable Job Alerts', 'Explore Engineering Tech Blog'],
      contrastText: ['Every applicant receives a direct email update within five business days.', 'Candidate information is retained strictly for recruiting evaluation purposes.', 'Applicants may apply to up to two engineering tracks within six months.'],
      alignTitle: ['Apply for This Role', 'Submit Your Profile'],
      alignBody: ['Review the team mission and location details above to start a quick application.', 'Portfolio links and open-source repositories are warmly welcomed.'],
      alignBtn: ['Apply Now', 'Submit CV'],
      meta: [['Comp Range', '$155k–190k'], ['Experience', '3–5 yrs']],
    },
  },
  f17: {
    id: 'f17',
    split: 'val',
    name: '数字艺术画廊页',
    domain: 'art_gallery',
    layoutShell: 'val_gallery_split',
    headerStyle: 'masthead',
    cardRadius: 2,
    imgNatural: [340, 260],
    imgStyle: 2,
    palettes: [4, 6, 1, 0],
    zh: {
      brand: '白盒当代艺术馆',
      nav: ['当前展览', '藏品', '预约', '出版'],
      tag: '冬季特展 · 几何与光影的秩序',
      overlapHead: ['策展人导言：算法构成与空间韵律', '展厅动线规划与沉浸式光影装置', '限量版画编号发行与收藏证书'],
      overlapBody: ['本次展览汇集十二位新媒体艺术家的四十余件作品，探索网格比例与色彩呼吸感。', '主展厅采用自然采光与低反射玻璃陈列，建议预留九十分钟放慢脚步细细观摩。', '每逢周六下午两点设免费公益导览，观众可在入口处自助领取无线讲解器。'],
      clipBtn: ['预约周末免费策展人导览名额', '浏览全部参展作品高清图录', '下载展厅语音导览与交通指南'],
      contrastText: ['展厅内允许关闭闪光灯拍摄留念，请勿携带三脚架或自拍杆入场。', '周二为常设闭馆维护日，法定节假日开放安排另行在官网公告栏通知。', '学生与六十五岁以上长者可凭有效证件在现场窗口享半价入场优惠。'],
      alignTitle: ['预约观展时段', '获取电子入场凭证'],
      alignBody: ['选择入场日期后即可免费锁定观展时段，现场扫码快速核验入馆。', '每位观众单日最多可为同行亲友预约四张入场券。'],
      alignBtn: ['预约入馆', '领取门票'],
      meta: [['展期', '12.01–02.28'], ['地点', '三号展厅']],
    },
    en: {
      brand: 'WhiteCube Gallery',
      nav: ['Exhibitions', 'Archive', 'Visit', 'Print'],
      tag: 'Winter Show · Order of Light & Grid',
      overlapHead: ['Curator Note: Algorithmic Form & Rhythm', 'Gallery Route & Spatial Light Installations', 'Signed Edition Prints & Provenance'],
      overlapBody: ['Featuring forty works by twelve digital artists examining proportion and color balance.', 'Main halls use diffused daylight; plan roughly ninety minutes for the full route.', 'Complimentary guided tours begin every Saturday at 14:00 from the north atrium.'],
      clipBtn: ['Reserve Saturday Curator Tour Slot', 'Browse Full Digital Exhibition Index', 'Download Audio Guide & Transit Map'],
      contrastText: ['Non-flash photography is welcome; tripods and large backpacks must be checked.', 'Galleries close Tuesdays for conservation unless noted for public holidays.', 'Students and seniors qualify for half-price entry at the welcome desk.'],
      alignTitle: ['Book Timed Entry', 'Get Digital Pass'],
      alignBody: ['Select an arrival window to guarantee entry and skip the lobby line.', 'Up to four timed passes may be reserved per visitor per day.'],
      alignBtn: ['Reserve Pass', 'Book Visit'],
      meta: [['Dates', 'Dec 1 – Feb 28'], ['Hall', 'Gallery 3']],
    },
  },
  f18: {
    id: 'f18',
    split: 'val',
    name: '医疗预约挂号页',
    domain: 'clinic_booking',
    layoutShell: 'val_clinic_portal',
    headerStyle: 'clean_light',
    cardRadius: 12,
    imgNatural: [360, 220],
    imgStyle: 1,
    palettes: [2, 7, 0, 3],
    zh: {
      brand: '安和互联网医院',
      nav: ['预约挂号', '报告查询', '复诊配药'],
      tag: '眼科视光门诊 · 支持医保结算',
      overlapHead: ['就诊前视力检查与散瞳准备须知', '候诊报到流程与电子医保凭证使用', '主诊医师专业方向与出诊时间表'],
      overlapBody: ['初次配镜或眼底复查患者建议提前二十分钟抵达二层自助机完成基础验光。', '如需进行散瞳检查，检查后数小时内可能出现短暂畏光，请勿自行驾车返程。', '携带既往检查报告或旧眼镜度数单有助于医生更准确评估屈光变化趋势。'],
      clipBtn: ['查看近七天可约专家号源排班', '绑定家庭成员电子医保就诊卡', '下载初次就诊携带材料清单表'],
      contrastText: ['就诊前一日下午五点前可免费取消预约，爽约累计三次将暂停线上挂号。', '线上问诊建议仅作健康参考，如遇突发剧烈眼痛请立即前往急诊科处理。', '检验与影像报告出具后将第一时间推送提醒，可在报告中心查看原件。'],
      alignTitle: ['确认预约时段', '登记就诊人并锁定号源'],
      alignBody: ['核对科室、医师及上午就诊时段无误后，点击下方按钮完成挂号确认。', '预约成功后请按短信提示时段前往分诊台签到。'],
      alignBtn: ['确认挂号', '立即预约'],
      meta: [['诊查费', '¥ 50.00'], ['院区', '东院二层']],
    },
    en: {
      brand: 'CareBridge Clinic',
      nav: ['Appointments', 'Lab Results', 'Refills'],
      tag: 'Optometry Clinic · Insurance Accepted',
      overlapHead: ['Pre-Visit Eye Exam & Dilation Checklist', 'Arrival Check-In & Digital Insurance Card', 'Attending Specialist Hours & Focus Areas'],
      overlapBody: ['Arrive twenty minutes early to complete baseline vision screening at Desk B.', 'Pupil dilation can cause brief light sensitivity; arrange a ride home if needed.', 'Bring prior prescription cards or current eyewear for accurate comparison.'],
      clipBtn: ['Browse Next 7-Day Specialist Slots', 'Link Family Member Insurance Card', 'Download New Patient Intake Form'],
      contrastText: ['Appointments may be canceled without fee up to 24 hours before check-in.', 'Portal guidance does not replace emergency care for sudden vision loss.', 'Diagnostic summaries appear in your patient portal once signed by the doctor.'],
      alignTitle: ['Confirm Appointment', 'Lock Selected Time Slot'],
      alignBody: ['Review clinic location, provider, and morning slot above before confirming.', 'A check-in barcode will be sent via SMS upon confirmation.'],
      alignBtn: ['Confirm Slot', 'Book Visit'],
      meta: [['Copay Est.', '$25.00'], ['Suite', 'East Wing 2F']],
    },
  },

  // ======================= TEST FAMILIES (3: f19..f21) =======================
  f19: {
    id: 'f19',
    split: 'test',
    name: '开源项目发布说明页',
    domain: 'release_notes',
    layoutShell: 'test_oss_release',
    headerStyle: 'minimal_border',
    cardRadius: 6,
    imgNatural: [400, 220],
    imgStyle: 3,
    palettes: [5, 6, 3, 0],
    zh: {
      brand: 'CanvasLint OSS',
      nav: ['代码', '发布', '讨论', '文档'],
      tag: 'v3.2.0 正式版 · Apache-2.0 许可',
      overlapHead: ['本次版本的核心改进与破坏性变更说明', '从 v2.x 升级至 v3.2 的配置迁移步骤', '二进制校验值核对与插件兼容矩阵'],
      overlapBody: ['新增多视口并发截图管线，显著缩短大型前端仓库的夜间视觉回归耗时。', '默认校验器现已强制要求显式声明对齐规则，旧版隐式推导开关将在下月移除。', '所有预编译发行包均附带 SHA-256 校验文件，建议在持续集成中自动比对。'],
      clipBtn: ['查看完整提交记录与贡献者名单', '下载各平台预编译二进制归档包', '复制自动化配置迁移命令行脚本'],
      contrastText: ['本版本需要 Node.js 20 或更高运行时，旧版长期支持分支将继续接收安全补丁。', '第三方插件作者请核对新版钩子签名变更，避免在构建阶段触发类型告警。', '如在升级过程中遇到兼容性问题，请附带最小复现仓库在讨论区反馈。'],
      alignTitle: ['下载 v3.2.0 发行版', '获取最新稳定版本'],
      alignBody: ['确认上方运行环境与迁移事项后，可立即获取当前平台的稳定安装包。', '同时支持通过包管理器直接升级至最新标签。'],
      alignBtn: ['下载安装包', '升级版本'],
      meta: [['标签', 'v3.2.0'], ['发布日', '2026-12-16']],
    },
    en: {
      brand: 'CanvasLint OSS',
      nav: ['Code', 'Releases', 'Discussions', 'Docs'],
      tag: 'v3.2.0 Latest · Apache-2.0 License',
      overlapHead: ['Release Highlights & Breaking Changes', 'Configuration Migration Guide from v2.x', 'Artifact Checksums & Plugin Compatibility'],
      overlapBody: ['Introduces parallel viewport rendering to speed up nightly visual regression runs.', 'Strict alignment rule declarations are now required; legacy implicit mode is deprecated.', 'Every release archive ships with signed SHA-256 digests for CI verification.'],
      clipBtn: ['Inspect Full Changelog & Contributors', 'Download Prebuilt Platform Binaries', 'Copy Automated Config Migration CLI'],
      contrastText: ['Requires Node.js 20 or newer; the previous LTS branch still receives security fixes.', 'Plugin maintainers should review updated hook signatures before publishing.', 'Open an issue with a minimal reproduction repository if regressions occur.'],
      alignTitle: ['Download v3.2.0 Release', 'Get Stable Build'],
      alignBody: ['Review runtime requirements above before downloading the latest stable archive.', 'Also published to the package registry under the latest tag.'],
      alignBtn: ['Download', 'Install v3.2'],
      meta: [['Release', 'v3.2.0'], ['Published', 'Dec 16, 2026']],
    },
  },
  f20: {
    id: 'f20',
    split: 'test',
    name: '智能家居设备控制页',
    domain: 'smart_home',
    layoutShell: 'test_iot_bento',
    headerStyle: 'solid_bar',
    cardRadius: 14,
    imgNatural: [360, 230],
    imgStyle: 0,
    palettes: [7, 5, 2, 6],
    zh: {
      brand: 'HomePulse 智家',
      nav: ['房间', '场景', '能耗', '自动化'],
      tag: '客厅主控 · 室内 23.5°C / 湿度 48%',
      overlapHead: ['夜间恒温节能场景与新风联动策略', '离线本地中枢执行与固件升级状态', '本月用电峰谷分布与异常负载提醒'],
      overlapBody: ['开启睡眠模式后，客厅主灯将柔和渐暗并自动关闭非必要待机插座电源。', '核心自动化规则已下发至家庭局域网中枢，断网情况下仍可按时触发执行。', '空调滤网累计运行时长接近提醒阈值，建议本周末抽空清洗以保持风量。'],
      clipBtn: ['编辑全部定时自动化与触发条件', '导出近三个月分时能耗统计图表', '检查全屋十二台设备固件更新'],
      contrastText: ['固件静默升级仅在凌晨低峰时段执行，不会中断正在运行的安防传感监控。', '能耗估算依据设备额定功率与插头采样计算，与电网抄表可能存在微小偏差。', '共享家庭成员的远程控制权限可随时在权限管理页单独开启或收回。'],
      alignTitle: ['应用当前客厅场景', '同步配置至全部设备'],
      alignBody: ['核对上方温度、灯光及插座联动设置后，点击下方按钮立即下发指令。', '设备将在两秒内完成状态切换并回传实时读数。'],
      alignBtn: ['立即应用', '同步场景'],
      meta: [['在线设备', '12 / 12'], ['今日耗电', '4.6 kWh']],
    },
    en: {
      brand: 'HomePulse Hub',
      nav: ['Rooms', 'Scenes', 'Energy', 'Routines'],
      tag: 'Living Room · 23.5°C / 48% Humidity',
      overlapHead: ['Night Eco Climate & Air Purifier Routine', 'Local Hub Execution & Firmware Health', 'Monthly Peak Tariff & Load Diagnostics'],
      overlapBody: ['Activating Sleep Mode dims overhead fixtures and powers down idle media outlets.', 'Core schedules run directly on your local hub so routines persist offline.', 'HVAC intake filter hours are nearing service threshold; rinse this weekend.'],
      clipBtn: ['Edit Trigger Rules & Time Schedules', 'Export 90-Day Energy Usage Report', 'Check Firmware Across 12 Devices'],
      contrastText: ['Background firmware updates install overnight without pausing security sensors.', 'Power estimates combine smart plug telemetry and may vary slightly from utility bills.', 'Guest remote control privileges can be revoked anytime from home settings.'],
      alignTitle: ['Activate Living Scene', 'Sync All Devices'],
      alignBody: ['Confirm climate, lighting, and outlet targets above before applying the preset.', 'Connected devices respond within two seconds with live status feedback.'],
      alignBtn: ['Apply Scene', 'Sync Now'],
      meta: [['Online', '12 / 12'], ['Today', '4.6 kWh']],
    },
  },
  f21: {
    id: 'f21',
    split: 'test',
    name: '在线问卷与表单确认页',
    domain: 'survey_portal',
    layoutShell: 'test_survey_wizard',
    headerStyle: 'clean_light',
    cardRadius: 10,
    imgNatural: [380, 220],
    imgStyle: 1,
    palettes: [1, 4, 3, 2],
    zh: {
      brand: 'InsightForm 调研',
      nav: ['进度 3/4', '说明', '隐私'],
      tag: '匿名用户体验调研 · 约需 3 分钟',
      overlapHead: ['2026 开发者工具易用性与工作流调研', '填答匿名性保障与统计结果公开方式', '完成问卷后的礼券抽取与通知说明'],
      overlapBody: ['本问卷旨在了解前端与测试团队在日常发版前开展界面走查的真实痛点与耗时。', '所有选择项均仅用于群体统计分析，不会关联您的公司名称或个人身份信息。', '汇总后的年度行业观察简报将于明年一月通过公开页面免费分享给所有参与者。'],
      clipBtn: ['预览已填写的前三部分答卷内容', '查看调研伦理声明与数据保留期限', '保存草稿并发送继续填写链接'],
      contrastText: ['问卷提交前可随时返回上一页修改选项，提交后系统将锁定当前匿名答卷。', '原始文本反馈将在去标识化处理后归档，保存期限不超过二十四个月。', '若中途退出浏览器，本地暂存草稿仅在当前设备保留二十四小时。'],
      alignTitle: ['完成并提交问卷', '确认答卷无误后发送'],
      alignBody: ['感谢您抽出宝贵时间参与本次调研，点击下方按钮即可完成全部提交流程。', '提交后页面将立即显示您的匿名回执编号。'],
      alignBtn: ['提交问卷', '完成提交'],
      meta: [['当前进度', '75%'], ['预计剩余', '1 分钟']],
    },
    en: {
      brand: 'InsightForm Lab',
      nav: ['Step 3/4', 'Guide', 'Privacy'],
      tag: 'Anonymous UX Study · ~3 min',
      overlapHead: ['2026 Developer Tooling & QA Workflow Survey', 'Anonymity Guarantees & Public Summary Report', 'Completion Receipt & Optional Gift Draw'],
      overlapBody: ['This study examines how frontend and QA teams catch visual regressions before release.', 'Responses are analyzed in aggregate only and never linked to your employer or identity.', 'The summarized benchmark report will be published openly for all participants in January.'],
      clipBtn: ['Review Answers from Previous Steps', 'Read Ethics & Data Retention Notice', 'Save Draft & Email Resume Link'],
      contrastText: ['You may revisit earlier pages before submission; once submitted, responses lock.', 'Free-text comments are de-identified and retained for at most twenty-four months.', 'Local draft progress remains in this browser for twenty-four hours only.'],
      alignTitle: ['Submit Your Response', 'Finalize Survey'],
      alignBody: ['Thank you for sharing your workflow insights. Click below to complete submission.', 'An anonymous confirmation code will appear immediately afterward.'],
      alignBtn: ['Submit Form', 'Finish'],
      meta: [['Progress', '75%'], ['Remaining', '1 min']],
    },
  },
};

function getFamily(id) {
  const f = FAMILIES[id];
  if (!f) throw new Error(`Unknown template family: ${id}`);
  return f;
}

function getAllFamilies() {
  return Object.values(FAMILIES);
}

/**
 * Render self-contained HTML + metadata for a specific sample configuration.
 * All 5 defect slots have deterministic data-slot attributes AND unique structural IDs:
 *  - [data-slot="overlap-head"] & [data-slot="overlap-body"]
 *  - [data-slot="clip-btn"]
 *  - [data-slot="contrast-text"]
 *  - [data-slot="distort-img"]
 *  - [data-slot="align-group"] > ([data-slot="align-title"], [data-slot="align-body"], [data-slot="align-btn"])
 */
function buildSampleHtml({
  familyId,
  viewport,
  lang,
  paletteIndex,
  copyIndex,
  fontSizePx,
  layoutFlip,
  rule,
  hardNegMode, // 'none' | 'ellipsis' | 'light_compliant' | 'cover_crop' | 'centered_btn_no_rule'
}) {
  const fam = getFamily(familyId);
  const palIdx = fam.palettes[paletteIndex % fam.palettes.length];
  const theme = THEME_PALETTES[palIdx];
  const copy = lang === 'en' ? fam.en : fam.zh;
  const isMobile = viewport.width <= 600;

  const pickCopy = (arr, offset = 0) => arr[(copyIndex + offset) % arr.length];

  const overlapHeadText = pickCopy(copy.overlapHead, 0);
  const overlapBodyText = pickCopy(copy.overlapBody, 0);
  const clipBtnText = pickCopy(copy.clipBtn, 0);
  const contrastTextStr = pickCopy(copy.contrastText, 0);
  const alignTitleText = pickCopy(copy.alignTitle, 0);
  const alignBodyText = pickCopy(copy.alignBody, 0);
  const alignBtnText = pickCopy(copy.alignBtn, 0);

  // Guaranteed WCAG-compliant normal color on theme.noticeBg
  const normalContrastPick =
    hardNegMode === 'light_compliant'
      ? pickColorForContrastRange(theme.noticeBg, 4.75, 5.45)
      : pickColorForContrastRange(theme.noticeBg, 6.8, 12.0);

  // Guaranteed WCAG-failing color on theme.noticeBg (strictly < 3.4, clearly low contrast)
  const lowContrastPick = pickColorForContrastRange(theme.noticeBg, 1.55, 2.75);

  // Build deterministic PNG data URI for distort-img
  const [natW, natH] = fam.imgNatural;
  const imgAsset = makeSyntheticPngDataUri({
    width: natW,
    height: natH,
    palette: [theme.altBg, theme.accent, theme.accent2, theme.text],
    styleIndex: fam.imgStyle + (copyIndex % 4),
  });

  // Compute normal rendered dimensions for the image matching its intrinsic ratio (clean fit above the fold)
  const targetImgW = isMobile ? Math.min(220, viewport.width - 76) : Math.min(290, Math.round(natW * 0.75));
  const targetImgH = Math.max(96, Math.round((targetImgW * natH) / natW));

  // Hard negative: proportional cover crop (different box aspect ratio, object-fit: cover — NOT distortion!)
  const normalImgFit = hardNegMode === 'cover_crop' ? 'cover' : 'fill';
  const normalImgBoxW = targetImgW;
  const normalImgBoxH = hardNegMode === 'cover_crop' ? Math.round(targetImgH * 0.76) : targetImgH;

  // Hard negative: non-left_group page may intentionally center or right-align CTA button
  const alignBtnNormalMarginLeft =
    rule === 'none' && hardNegMode === 'centered_btn_no_rule' ? (isMobile ? '64px' : '96px') : '0px';

  // Hard negative: intentional ellipsis on a non-target metadata tag
  const tagEllipsisCss =
    hardNegMode === 'ellipsis'
      ? 'max-width: 195px; white-space: nowrap; overflow: hidden; text-overflow: ellipsis; display: inline-block;'
      : '';

  const baseFontSize = Math.max(14, Math.min(17, fontSizePx || 15));
  const headFontSize = baseFontSize + (isMobile ? 2 : 3);
  const titleFontSize = baseFontSize + 2;

  // Distinct structural layout CSS per layoutShell so families look authentically diverse
  const shellClass = `shell-${fam.layoutShell}`;
  const flippedClass = layoutFlip ? 'is-flipped' : '';
  const deviceClass = isMobile ? 'is-mobile' : 'is-desktop';

  const headerHtml = (() => {
    if (fam.headerStyle === 'masthead') {
      return `
        <header class="site-header hdr-masthead">
          <div class="hdr-inner">
            <span class="brand-name">${copy.brand}</span>
            <nav class="hdr-nav">${copy.nav.map((n) => `<span>${n}</span>`).join('')}</nav>
          </div>
        </header>`;
    }
    if (fam.headerStyle === 'minimal_border') {
      return `
        <header class="site-header hdr-minimal">
          <div class="hdr-inner">
            <div class="brand-group"><span class="brand-dot"></span><span class="brand-name">${copy.brand}</span></div>
            <nav class="hdr-nav">${copy.nav.map((n) => `<span>${n}</span>`).join('')}</nav>
          </div>
        </header>`;
    }
    if (fam.headerStyle === 'clean_light') {
      return `
        <header class="site-header hdr-light">
          <div class="hdr-inner">
            <span class="brand-name">${copy.brand}</span>
            <nav class="hdr-nav">${copy.nav.map((n) => `<span>${n}</span>`).join('')}</nav>
          </div>
        </header>`;
    }
    return `
      <header class="site-header hdr-solid">
        <div class="hdr-inner">
          <span class="brand-name">${copy.brand}</span>
          <nav class="hdr-nav">${copy.nav.map((n) => `<span>${n}</span>`).join('')}</nav>
        </div>
      </header>`;
  })();

  const stepperStrip =
    fam.layoutShell === 'test_survey_wizard'
      ? `<div class="stepper-bar"><span class="step done">1</span><span class="step-line"></span><span class="step done">2</span><span class="step-line"></span><span class="step active">3</span><span class="step-line"></span><span class="step">4</span></div>`
      : '';

  const sideRail =
    !isMobile && (fam.layoutShell === 'sidebar_shell' || fam.layoutShell === 'settings_tabs')
      ? `<aside class="side-rail">
          <div class="rail-title">${copy.brand}</div>
          ${copy.nav.map((n, idx) => `<div class="rail-item ${idx === 0 ? 'rail-active' : ''}">${n}</div>`).join('')}
          <div class="rail-meta">
            ${copy.meta.map(([k, v]) => `<div class="meta-row"><span class="meta-k">${k}</span><span class="meta-v">${v}</span></div>`).join('')}
          </div>
        </aside>`
      : '';

  const metaChips = `<div class="meta-bar">
    <span class="tag-pill" style="${tagEllipsisCss}">${copy.tag}</span>
    <div class="meta-pairs">${copy.meta.map(([k, v]) => `<span class="meta-chip">${k}: <strong>${v}</strong></span>`).join('')}</div>
  </div>`;

  // Contextual non-target widgets per shell so pages look genuinely rich and structurally disjoint
  const contextStripHtml = (() => {
    const isEn = lang === 'en';
    if (fam.layoutShell === 'val_job_portal') {
      return `<div class="val-hero-banner">
        <div class="vh-left">
          <div class="vh-kicker">${copy.brand}</div>
          <div class="vh-title">${copy.tag}</div>
        </div>
        <div class="vh-pills">
          ${copy.meta.map(([k, v]) => `<span class="vh-pill">${k}: ${v}</span>`).join('')}
        </div>
      </div>`;
    }
    if (fam.layoutShell === 'val_clinic_portal') {
      const slots = ['09:00', '09:45', '10:30', '14:00'];
      return `<div class="clinic-slot-bar">
        <span class="clinic-label">${isEn ? 'Available Slots' : '今日可约时段'}</span>
        <div class="clinic-pills">${slots.map((s, idx) => `<span class="slot-pill ${idx === 1 ? 'slot-on' : ''}">${s}</span>`).join('')}</div>
      </div>`;
    }
    if (fam.layoutShell === 'test_iot_bento') {
      const tiles = isEn
        ? [['Temp', '23.5°C'], ['Humidity', '48%'], ['Power', '4.6 kWh'], ['Hub', 'Online']]
        : [['温度', '23.5°C'], ['湿度', '48%'], ['今日耗电', '4.6 kWh'], ['中枢', '在线']];
      return `<div class="iot-kpi-strip">${tiles.map(([k, v], i) => `<div class="iot-kpi ${i === 0 ? 'iot-kpi-hi' : ''}"><span class="ik-k">${k}</span><strong class="ik-v">${v}</strong></div>`).join('')}</div>`;
    }
    if (fam.layoutShell === 'test_oss_release') {
      return `<div class="oss-digest-bar">
        <span class="oss-tag">release/v3.2.0</span>
        <code class="oss-hash">sha256: 9f4c2a...e81b</code>
        <span class="oss-verified">${isEn ? 'Verified Build' : '签名已核验'}</span>
      </div>`;
    }
    if (fam.layoutShell === 'sidebar_shell' || fam.layoutShell === 'hero_banner_cards') {
      const items = [
        [copy.meta[0][0], copy.meta[0][1]],
        [copy.meta[1][0], copy.meta[1][1]],
        [isEn ? 'Status' : '状态', isEn ? 'Active' : '运行正常'],
      ];
      return `<div class="kpi-mini-row">${items.map(([k, v]) => `<div class="kpi-mini"><span class="km-k">${k}</span><span class="km-v">${v}</span></div>`).join('')}</div>`;
    }
    return '';
  })();

  const footerSummaryHtml = (() => {
    const isEn = lang === 'en';
    if (isMobile) return '';
    if (fam.layoutShell === 'test_survey_wizard') {
      return `<div class="survey-options-preview">
        <span class="so-item so-checked">● ${isEn ? 'Automated pre-release visual check' : '发版前自动化视觉巡检'}</span>
        <span class="so-item">○ ${isEn ? 'Manual screenshot review' : '纯人工逐页截图核对'}</span>
      </div>`;
    }
    if (fam.layoutShell === 'test_oss_release') {
      return `<div class="oss-assets-bar">
        <span>canvaslint-linux-x64.tar.gz</span>
        <span>canvaslint-win-x64.zip</span>
        <span>checksums.txt</span>
      </div>`;
    }
    if (fam.layoutShell === 'val_gallery_split') {
      return `<div class="gallery-colophon">${copy.brand} · ${copy.tag} · ${copy.meta.map(([k, v]) => `${k} ${v}`).join(' · ')}</div>`;
    }
    return `<div class="page-footer-strip">
      <span>${copy.brand}</span>
      <span>${copy.meta.map(([k, v]) => `${k}: ${v}`).join('  |  ')}</span>
    </div>`;
  })();

  // 5 independent slot blocks
  const mediaBlock = `
    <section class="panel media-panel">
      <div class="media-frame">
        <img data-slot="distort-img" class="slot-img" src="${imgAsset.dataUri}" alt="preview graphic" />
      </div>
    </section>`;

  const overlapBlock = `
    <section class="panel overlap-panel">
      <h2 data-slot="overlap-head" class="slot-overlap-head">${overlapHeadText}</h2>
      <p data-slot="overlap-body" class="slot-overlap-body">${overlapBodyText}</p>
    </section>`;

  const clipBlock = `
    <section class="panel clip-panel">
      <div class="clip-row">
        <button type="button" data-slot="clip-btn" class="slot-clip-btn">${clipBtnText}</button>
      </div>
    </section>`;

  const contrastBlock = `
    <section class="panel contrast-panel">
      <p data-slot="contrast-text" class="slot-contrast-text">${contrastTextStr}</p>
    </section>`;

  const alignBlock = `
    <section class="panel align-panel" data-slot="align-group">
      <h3 data-slot="align-title" class="slot-align-title">${alignTitleText}</h3>
      <p data-slot="align-body" class="slot-align-body">${alignBodyText}</p>
      <div class="align-btn-wrap">
        <button type="button" data-slot="align-btn" class="slot-align-btn">${alignBtnText}</button>
      </div>
    </section>`;

  // Architecturally distinct arrangements across shells so Train / Val / Test look genuinely distinct
  let mainColumnsHtml;
  if (isMobile) {
    let mobileOrder;
    if (fam.layoutShell === 'val_gallery_split') {
      mobileOrder = [mediaBlock, alignBlock, overlapBlock, contrastBlock, clipBlock];
    } else if (fam.layoutShell === 'val_job_portal') {
      mobileOrder = [overlapBlock, contrastBlock, alignBlock, clipBlock, mediaBlock];
    } else if (fam.layoutShell === 'val_clinic_portal') {
      mobileOrder = [alignBlock, mediaBlock, overlapBlock, clipBlock, contrastBlock];
    } else if (fam.layoutShell === 'test_oss_release') {
      mobileOrder = [overlapBlock, mediaBlock, clipBlock, alignBlock, contrastBlock];
    } else if (fam.layoutShell === 'test_iot_bento') {
      mobileOrder = [mediaBlock, clipBlock, alignBlock, overlapBlock, contrastBlock];
    } else if (fam.layoutShell === 'test_survey_wizard') {
      mobileOrder = [contrastBlock, overlapBlock, mediaBlock, clipBlock, alignBlock];
    } else {
      mobileOrder = layoutFlip
        ? [overlapBlock, clipBlock, mediaBlock, contrastBlock, alignBlock]
        : [mediaBlock, overlapBlock, clipBlock, contrastBlock, alignBlock];
    }
    mainColumnsHtml = `<div class="mobile-stack">${mobileOrder.join('')}</div>`;
  } else if (fam.layoutShell === 'val_gallery_split') {
    // Full-bleed dark left exhibition column + warm paper right catalog pane
    mainColumnsHtml = `
      <div class="gallery-split-layout">
        <div class="gallery-dark-wing">
          ${mediaBlock}
          ${clipBlock}
        </div>
        <div class="gallery-light-wing">
          ${overlapBlock}
          ${contrastBlock}
          ${alignBlock}
        </div>
      </div>`;
  } else if (fam.layoutShell === 'val_job_portal') {
    // Wide left role body + right compact dark-accented apply rail
    mainColumnsHtml = `
      <div class="job-portal-grid">
        <div class="col-primary">
          ${overlapBlock}
          ${mediaBlock}
          ${contrastBlock}
        </div>
        <div class="col-secondary job-rail">
          ${alignBlock}
          ${clipBlock}
        </div>
      </div>`;
  } else if (fam.layoutShell === 'val_clinic_portal') {
    // Top full-width row (media + overlap) + bottom 3-part row
    mainColumnsHtml = `
      <div class="clinic-grid">
        <div class="clinic-top-row">${mediaBlock}${overlapBlock}</div>
        <div class="clinic-bot-row">${contrastBlock}${clipBlock}${alignBlock}</div>
      </div>`;
  } else if (fam.layoutShell === 'test_oss_release') {
    // Full-width release top band (align + overlap) + asymmetric bottom row (clip + media + contrast)
    mainColumnsHtml = `
      <div class="oss-grid">
        <div class="oss-top-band">${alignBlock}${overlapBlock}</div>
        <div class="oss-bot-band">${contrastBlock}${mediaBlock}${clipBlock}</div>
      </div>`;
  } else if (fam.layoutShell === 'test_iot_bento') {
    // 3-column bento grid across viewport
    mainColumnsHtml = `
      <div class="iot-bento-grid">
        <div class="bento-col">${mediaBlock}${contrastBlock}</div>
        <div class="bento-col">${overlapBlock}${clipBlock}</div>
        <div class="bento-col">${alignBlock}</div>
      </div>`;
  } else if (fam.layoutShell === 'test_survey_wizard') {
    // Centered floating modal sheet over tinted backdrop
    mainColumnsHtml = `
      <div class="survey-sheet">
        <div class="survey-top-split">${overlapBlock}${mediaBlock}</div>
        <div class="survey-mid">${contrastBlock}</div>
        <div class="survey-bot-split">${clipBlock}${alignBlock}</div>
      </div>`;
  } else {
    const colA = layoutFlip
      ? `${overlapBlock}${contrastBlock}${clipBlock}`
      : `${mediaBlock}${contrastBlock}${clipBlock}`;
    const colB = layoutFlip
      ? `${mediaBlock}${alignBlock}`
      : `${overlapBlock}${alignBlock}`;
    mainColumnsHtml = `
      <div class="desktop-grid">
        <div class="col-primary">${colA}</div>
        <div class="col-secondary">${colB}</div>
      </div>`;
  }

  const html = `<!doctype html>
<html lang="${lang === 'en' ? 'en' : 'zh-CN'}">
<head>
<meta charset="utf-8" />
<meta name="viewport" content="width=${viewport.width}, initial-scale=1" />
<title>${fam.id} - ${copy.brand}</title>
<style id="base-style">
  *, *::before, *::after {
    box-sizing: border-box;
    animation: none !important;
    transition: none !important;
    caret-color: transparent !important;
  }
  html, body {
    margin: 0;
    padding: 0;
    width: ${viewport.width}px;
    height: ${viewport.height}px;
    overflow: hidden;
    background: ${theme.pageBg};
    color: ${theme.text};
    font-family: 'Microsoft YaHei UI', 'PingFang SC', 'Segoe UI', Arial, sans-serif;
    font-size: ${baseFontSize}px;
    line-height: 1.45;
    -webkit-font-smoothing: antialiased;
  }
  .site-header {
    width: 100%;
    height: ${isMobile ? 44 : 52}px;
    display: flex;
    align-items: center;
    padding: 0 ${isMobile ? 14 : 28}px;
  }
  .hdr-solid { background: ${theme.headerBg}; color: ${theme.headerFg}; }
  .hdr-masthead { background: ${theme.cardBg}; color: ${theme.text}; border-bottom: 3px solid ${theme.text}; }
  .hdr-minimal { background: ${theme.cardBg}; color: ${theme.text}; border-bottom: 1px solid ${theme.border}; }
  .hdr-light { background: ${theme.altBg}; color: ${theme.text}; border-bottom: 1px solid ${theme.border}; }
  .hdr-inner {
    width: 100%;
    max-width: 1180px;
    margin: 0 auto;
    display: flex;
    align-items: center;
    justify-content: space-between;
    gap: 12px;
  }
  .brand-group { display: flex; align-items: center; gap: 8px; }
  .brand-dot { width: 10px; height: 10px; border-radius: 50%; background: ${theme.accent}; display: inline-block; }
  .brand-name { font-weight: 700; font-size: ${isMobile ? 15 : 17}px; letter-spacing: 0.2px; }
  .hdr-nav { display: flex; gap: ${isMobile ? 10 : 18}px; font-size: ${isMobile ? 12 : 13}px; opacity: 0.88; }

  .stepper-bar {
    display: flex;
    align-items: center;
    justify-content: center;
    gap: 8px;
    padding: 8px 16px 2px;
  }
  .step {
    width: 22px; height: 22px; border-radius: 50%;
    display: inline-flex; align-items: center; justify-content: center;
    font-size: 12px; font-weight: 700;
    background: ${theme.altBg}; color: ${theme.muted}; border: 1px solid ${theme.border};
  }
  .step.done { background: ${theme.accent}; color: ${theme.accentFg}; border-color: ${theme.accent}; }
  .step.active { background: ${theme.cardBg}; color: ${theme.accent}; border: 2px solid ${theme.accent}; }
  .step-line { width: 32px; height: 2px; background: ${theme.border}; }

  .page-wrap {
    max-width: 1180px;
    margin: 0 auto;
    padding: ${isMobile ? '10px 14px' : '16px 28px'};
    display: flex;
    gap: 18px;
    align-items: flex-start;
  }
  .side-rail {
    width: 196px;
    flex-shrink: 0;
    background: ${theme.cardBg};
    border: 1px solid ${theme.border};
    border-radius: ${fam.cardRadius}px;
    padding: 14px 12px;
  }
  .rail-title { font-size: 13px; font-weight: 700; color: ${theme.muted}; margin-bottom: 10px; padding: 0 8px; }
  .rail-item { padding: 7px 10px; border-radius: 6px; font-size: 13px; color: ${theme.text}; margin-bottom: 4px; }
  .rail-active { background: ${theme.badgeBg}; color: ${theme.badgeFg}; font-weight: 600; }
  .rail-meta { margin-top: 12px; padding-top: 10px; border-top: 1px solid ${theme.border}; }
  .meta-row { display: flex; justify-content: space-between; font-size: 12px; margin-bottom: 6px; }
  .meta-k { color: ${theme.muted}; }
  .meta-v { font-weight: 600; color: ${theme.text}; }

  .content-area { flex: 1; min-width: 0; }
  .meta-bar {
    display: flex;
    flex-wrap: wrap;
    align-items: center;
    justify-content: space-between;
    gap: 8px;
    margin-bottom: ${isMobile ? 8 : 12}px;
  }
  .tag-pill {
    background: ${theme.badgeBg};
    color: ${theme.badgeFg};
    padding: 3px 10px;
    border-radius: 999px;
    font-size: 12px;
    font-weight: 600;
    line-height: 1.4;
  }
  .meta-pairs { display: flex; gap: 10px; font-size: 12px; color: ${theme.muted}; }
  .meta-chip strong { color: ${theme.text}; }

  .mobile-stack {
    display: flex;
    flex-direction: column;
    gap: 9px;
  }
  .desktop-grid {
    display: grid;
    grid-template-columns: ${
      fam.layoutShell === 'split_checkout' ? '1.15fr 0.85fr'
      : fam.layoutShell === 'ticket_split' ? '0.92fr 1.08fr'
      : fam.layoutShell === 'bento_hub' ? '1fr 1fr'
      : '1.05fr 0.95fr'
    };
    gap: 16px;
    align-items: start;
  }
  .col-primary, .col-secondary {
    display: flex;
    flex-direction: column;
    gap: 12px;
    min-width: 0;
  }

  .panel {
    background: ${theme.cardBg};
    border: 1px solid ${theme.border};
    border-radius: ${fam.cardRadius}px;
    padding: ${isMobile ? '10px 12px' : '14px 16px'};
  }
  .shell-editorial_press .panel {
    border-width: 0 0 1px 0;
    border-radius: 0;
    box-shadow: none;
  }
  .shell-bento_hub .panel, .shell-test_iot_bento .panel {
    border-width: 2px;
  }

  /* Distinct Val & Test architectural layout styles */
  .val-hero-banner {
    background: ${theme.headerBg};
    color: ${theme.headerFg};
    border-radius: ${fam.cardRadius}px;
    padding: ${isMobile ? '8px 12px' : '14px 20px'};
    margin-bottom: ${isMobile ? '8px' : '14px'};
    display: flex;
    flex-wrap: wrap;
    align-items: center;
    justify-content: space-between;
    gap: 8px;
  }
  .vh-kicker { font-size: 11px; text-transform: uppercase; opacity: 0.78; letter-spacing: 0.8px; }
  .vh-title { font-size: ${isMobile ? 14 : 17}px; font-weight: 700; }
  .vh-pills { display: flex; gap: 8px; flex-wrap: wrap; }
  .vh-pill { background: rgba(255,255,255,0.14); padding: 3px 9px; border-radius: 999px; font-size: 12px; }

  .clinic-slot-bar {
    display: flex;
    align-items: center;
    justify-content: space-between;
    gap: 10px;
    background: ${theme.altBg};
    border: 1px solid ${theme.border};
    border-radius: 10px;
    padding: ${isMobile ? '6px 10px' : '10px 16px'};
    margin-bottom: ${isMobile ? '8px' : '12px'};
  }
  .clinic-label { font-size: 12px; font-weight: 700; color: ${theme.text}; }
  .clinic-pills { display: flex; gap: 6px; }
  .slot-pill { padding: 3px 9px; border-radius: 6px; font-size: 12px; background: ${theme.cardBg}; border: 1px solid ${theme.border}; color: ${theme.text}; }
  .slot-on { background: ${theme.accent}; color: ${theme.accentFg}; border-color: ${theme.accent}; font-weight: 600; }

  .iot-kpi-strip {
    display: grid;
    grid-template-columns: repeat(4, 1fr);
    gap: ${isMobile ? '6px' : '12px'};
    margin-bottom: ${isMobile ? '8px' : '14px'};
  }
  .iot-kpi {
    background: ${theme.cardBg};
    border: 1px solid ${theme.border};
    border-radius: 10px;
    padding: ${isMobile ? '5px 7px' : '10px 14px'};
    display: flex;
    flex-direction: column;
    gap: 2px;
  }
  .iot-kpi-hi { background: ${theme.headerBg}; color: ${theme.headerFg}; border-color: ${theme.headerBg}; }
  .ik-k { font-size: 11px; opacity: 0.78; }
  .ik-v { font-size: ${isMobile ? 12 : 16}px; }

  .oss-digest-bar {
    display: flex;
    align-items: center;
    justify-content: space-between;
    gap: 10px;
    background: ${theme.headerBg};
    color: ${theme.headerFg};
    padding: ${isMobile ? '6px 10px' : '8px 14px'};
    border-radius: 6px;
    margin-bottom: ${isMobile ? '8px' : '12px'};
    font-size: 12px;
  }
  .oss-tag { background: ${theme.accent}; color: ${theme.accentFg}; padding: 2px 8px; border-radius: 4px; font-weight: 700; }
  .oss-hash { font-family: Consolas, monospace; opacity: 0.85; }
  .oss-verified { opacity: 0.9; font-weight: 600; }

  .kpi-mini-row {
    display: grid;
    grid-template-columns: repeat(3, 1fr);
    gap: ${isMobile ? '6px' : '12px'};
    margin-bottom: ${isMobile ? '8px' : '12px'};
  }
  .kpi-mini {
    background: ${theme.cardBg};
    border: 1px solid ${theme.border};
    border-radius: ${fam.cardRadius}px;
    padding: ${isMobile ? '5px 8px' : '9px 14px'};
    display: flex;
    justify-content: space-between;
    align-items: center;
    font-size: 12px;
  }
  .km-k { color: ${theme.muted}; }
  .km-v { font-weight: 700; color: ${theme.text}; }

  .gallery-split-layout {
    display: grid;
    grid-template-columns: 0.92fr 1.08fr;
    gap: 0;
    border: 2px solid ${theme.text};
    overflow: hidden;
  }
  .gallery-dark-wing {
    background: ${theme.headerBg};
    padding: 18px;
    display: flex;
    flex-direction: column;
    gap: 14px;
  }
  .gallery-light-wing {
    background: ${theme.cardBg};
    padding: 18px;
    display: flex;
    flex-direction: column;
    gap: 12px;
  }
  .job-portal-grid {
    display: grid;
    grid-template-columns: 1.35fr 0.85fr;
    gap: 18px;
    align-items: start;
  }
  .job-rail {
    background: ${theme.altBg};
    padding: 12px;
    border-radius: 12px;
    border: 1px solid ${theme.border};
  }
  .clinic-grid {
    display: flex;
    flex-direction: column;
    gap: 12px;
  }
  .clinic-top-row {
    display: grid;
    grid-template-columns: 0.9fr 1.1fr;
    gap: 14px;
  }
  .clinic-bot-row {
    display: grid;
    grid-template-columns: 1fr 0.9fr 1.1fr;
    gap: 14px;
    align-items: start;
  }
  .oss-grid {
    display: flex;
    flex-direction: column;
    gap: 14px;
  }
  .oss-top-band {
    display: grid;
    grid-template-columns: 0.78fr 1.22fr;
    gap: 16px;
    align-items: start;
  }
  .oss-bot-band {
    display: grid;
    grid-template-columns: 0.85fr 1.25fr 0.9fr;
    gap: 14px;
    align-items: start;
    border-top: 3px solid ${theme.accent};
    padding-top: 12px;
  }
  .iot-bento-grid {
    display: grid;
    grid-template-columns: 1.05fr 1fr 0.95fr;
    gap: 14px;
    align-items: start;
  }
  .bento-col {
    display: flex;
    flex-direction: column;
    gap: 12px;
    min-width: 0;
  }
  .shell-test_survey_wizard {
    background: ${theme.altBg};
  }
  .shell-test_survey_wizard .content-area {
    max-width: 860px;
    margin: 0 auto;
  }
  .survey-sheet {
    background: ${theme.cardBg};
    border: 2px solid ${theme.accent};
    border-radius: 14px;
    padding: 16px;
    display: flex;
    flex-direction: column;
    gap: 12px;
  }
  .survey-top-split, .survey-bot-split {
    display: grid;
    grid-template-columns: 1fr 1fr;
    gap: 12px;
    align-items: start;
  }
  .survey-options-preview {
    margin-top: 10px;
    display: flex;
    gap: 16px;
    font-size: 12px;
    color: ${theme.muted};
    justify-content: center;
  }
  .so-checked { color: ${theme.accent}; font-weight: 600; }
  .oss-assets-bar {
    margin-top: 12px;
    padding: 8px 14px;
    background: ${theme.altBg};
    border: 1px solid ${theme.border};
    border-radius: 6px;
    display: flex;
    justify-content: space-between;
    font-family: Consolas, monospace;
    font-size: 12px;
    color: ${theme.muted};
  }
  .gallery-colophon {
    margin-top: 10px;
    font-size: 12px;
    color: ${theme.muted};
    text-align: right;
    letter-spacing: 0.4px;
  }
  .page-footer-strip {
    margin-top: 14px;
    padding-top: 10px;
    border-top: 1px solid ${theme.border};
    display: flex;
    justify-content: space-between;
    font-size: 12px;
    color: ${theme.muted};
  }

  /* Slot 1: text_overlap */
  .slot-overlap-head {
    margin: 0 0 ${isMobile ? 8 : 10}px 0;
    font-size: ${headFontSize}px;
    font-weight: 700;
    line-height: 1.35;
    color: ${theme.text};
  }
  .slot-overlap-body {
    margin: 0;
    font-size: ${baseFontSize}px;
    font-weight: 400;
    line-height: 1.5;
    color: ${theme.text};
  }

  /* Slot 2: text_clipping */
  .clip-row {
    display: flex;
    align-items: center;
    justify-content: flex-start;
  }
  .slot-clip-btn {
    display: inline-block;
    appearance: none;
    border: 1px solid ${theme.accent};
    background: ${theme.altBg};
    color: ${theme.text};
    font-family: inherit;
    font-size: ${baseFontSize}px;
    font-weight: 600;
    line-height: 1.35;
    padding: ${isMobile ? '7px 14px' : '9px 18px'};
    border-radius: ${Math.min(10, fam.cardRadius)}px;
    width: auto;
    max-width: 100%;
    white-space: nowrap;
    overflow: visible;
    text-overflow: clip;
    text-align: left;
  }

  /* Slot 3: low_contrast (solid opaque background, regular 14-17px font-weight 400) */
  .contrast-panel {
    background: ${theme.noticeBg};
  }
  .slot-contrast-text {
    margin: 0;
    font-size: ${baseFontSize}px;
    font-weight: 400;
    line-height: 1.5;
    color: ${normalContrastPick.hex};
    background-color: transparent;
  }

  /* Slot 4: image_distortion */
  .media-frame {
    display: flex;
    align-items: center;
    justify-content: center;
    background: ${theme.altBg};
    border-radius: ${Math.max(4, fam.cardRadius - 2)}px;
    padding: 6px;
  }
  .slot-img {
    display: block;
    width: ${normalImgBoxW}px;
    height: ${normalImgBoxH}px;
    object-fit: ${normalImgFit};
    border: 0;
    padding: 0;
    border-radius: 4px;
  }

  /* Slot 5: element_misalignment (left_group panel) */
  .slot-align-title {
    margin: 0 0 6px 0;
    font-size: ${titleFontSize}px;
    font-weight: 700;
    line-height: 1.35;
    color: ${theme.text};
  }
  .slot-align-body {
    margin: 0 0 10px 0;
    font-size: ${baseFontSize}px;
    font-weight: 400;
    line-height: 1.45;
    color: ${theme.muted};
  }
  .align-btn-wrap {
    display: block;
    width: 100%;
  }
  .slot-align-btn {
    display: inline-block;
    appearance: none;
    border: 0;
    background: ${theme.accent};
    color: ${theme.accentFg};
    font-family: inherit;
    font-size: ${baseFontSize}px;
    font-weight: 600;
    line-height: 1.3;
    padding: ${isMobile ? '8px 18px' : '10px 22px'};
    border-radius: ${Math.min(10, fam.cardRadius)}px;
    margin-left: ${alignBtnNormalMarginLeft};
    transform: none;
  }
</style>
</head>
<body class="${shellClass} ${deviceClass} ${flippedClass}">
  ${headerHtml}
  ${stepperStrip}
  <div class="page-wrap">
    ${sideRail}
    <main class="content-area">
      ${metaChips}
      ${contextStripHtml}
      ${mainColumnsHtml}
      ${footerSummaryHtml}
    </main>
  </div>
</body>
</html>`;

  return {
    html,
    meta: {
      familyId,
      familyName: fam.name,
      domain: fam.domain,
      layoutShell: fam.layoutShell,
      themeId: theme.id,
      lang,
      viewport,
      fontSizePx: baseFontSize,
      hardNegMode,
      rule,
      noticeBg: theme.noticeBg,
      normalFg: normalContrastPick.hex,
      normalContrastRatio: Number(normalContrastPick.ratio.toFixed(4)),
      lowContrastFg: lowContrastPick.hex,
      lowContrastRatio: Number(lowContrastPick.ratio.toFixed(4)),
      normalImgBoxW,
      normalImgBoxH,
      normalImgFit,
      imgNaturalW: natW,
      imgNaturalH: natH,
      alignBtnNormalMarginLeft,
    },
  };
}

/**
 * Build natural Chinese explanation, repair_advice, and css_hint strictly compliant with Contract v1.
 * No exact contrast ratios, no CSS selectors, no claims of verified fix.
 */
function buildTargetText(type, variantIdx = 0) {
  const bank = {
    text_overlap: [
      {
        explanation: '标题与下方正文出现文字重叠，可能是垂直间距不足或存在负边距。',
        repair_advice: '增大标题与正文之间的垂直间距，避免文本行相互遮挡。',
        css_hint: 'margin-top: 10px; transform: none;',
      },
      {
        explanation: '两段相邻文字发生行间遮挡，导致局部内容难以完整阅读。',
        repair_advice: '移除异常的向上位移或负边距，并保持合理行高。',
        css_hint: 'margin-top: 12px; line-height: 1.5;',
      },
      {
        explanation: '标题下沿与正文首行文字相互叠压，可读性受到影响。',
        repair_advice: '恢复正常的块级间距和行高，使两段文字清晰分离。',
        css_hint: 'margin-bottom: 10px; margin-top: 0;',
      },
    ],
    text_clipping: [
      {
        explanation: '按钮右侧的文字被截断，可能是按钮固定宽度不足且禁止换行。',
        repair_advice: '按文案内容自适应按钮宽度，或在窄屏下允许正常换行。',
        css_hint: 'width: auto; white-space: normal; overflow: visible;',
      },
      {
        explanation: '操作按钮内文案未能完整显示，末尾字符超出可视边界被裁切。',
        repair_advice: '取消过窄的固定宽度限制，并调整溢出裁剪策略。',
        css_hint: 'width: auto; min-width: fit-content; overflow: visible;',
      },
      {
        explanation: '按钮文字在右侧边缘被直接截断，可能影响用户理解操作含义。',
        repair_advice: '放宽按钮容器宽度并核对移动端换行显示效果。',
        css_hint: 'width: auto; white-space: normal;',
      },
    ],
    low_contrast: [
      {
        explanation: '说明文字颜色与背景过于接近，在当前界面中可能难以辨认。',
        repair_advice: '加深或拉大文字与底色的明暗差异，并复核可读性。',
        css_hint: null,
      },
      {
        explanation: '提示文案与底色反差偏弱，疑似存在低对比度问题。',
        repair_advice: '更换对比度更清晰的前景色，确保正文在纯色底上易于阅读。',
        css_hint: null,
      },
      {
        explanation: '该段正文与背景颜色相近，视觉辨识度偏低。',
        repair_advice: '调整文本前景色以增强明暗对比，避免弱光环境下阅读困难。',
        css_hint: null,
      },
    ],
    image_distortion: [
      {
        explanation: '图片呈现明显的非等比拉伸变形，主体图形比例失真。',
        repair_advice: '按图片固有比例设置容器尺寸，或改用等比裁剪填充。',
        css_hint: 'object-fit: cover; height: auto;',
      },
      {
        explanation: '展示图宽高比例与原图不匹配，出现横向或纵向压扁拉伸。',
        repair_advice: '恢复图片原始宽高比，避免使用强行铺满的填充模式。',
        css_hint: 'object-fit: contain; width: auto;',
      },
      {
        explanation: '画面中的配图被非等比缩放，几何元素明显变形。',
        repair_advice: '移除失衡的固定宽高约束，使图片保持原有纵横比渲染。',
        css_hint: 'object-fit: cover; aspect-ratio: auto;',
      },
    ],
    element_misalignment: [
      {
        explanation: '主按钮左边缘相对同组标题和正文明显右偏，违反左对齐规范。',
        repair_advice: '移除按钮多余的水平偏移，使其左边缘与同组文案保持一致。',
        css_hint: 'margin-left: 0; transform: none;',
      },
      {
        explanation: '操作按钮未与同组标题及正文左对齐，视觉起始线出现偏移。',
        repair_advice: '将主按钮的左侧外边距和位移归零，与同组内容左边缘对齐。',
        css_hint: 'margin-left: 0; align-self: flex-start;',
      },
      {
        explanation: '同组主按钮相对标题与说明文字水平错位，不符合给定对齐规则。',
        repair_advice: '统一该内容组内标题、正文与按钮的左侧起始位置。',
        css_hint: 'margin-left: 0; transform: none;',
      },
    ],
  };

  const list = bank[type];
  if (!list) throw new Error(`Unknown defect type for target text: ${type}`);
  return list[variantIdx % list.length];
}

module.exports = {
  THEME_PALETTES,
  FAMILIES,
  getFamily,
  getAllFamilies,
  pickColorForContrastRange,
  buildSampleHtml,
  buildTargetText,
};
