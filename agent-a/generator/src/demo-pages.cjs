'use strict';

// Gallery-only pages. Never import these in the training generator or add their
// IDs to the formal splits. Each page uses real DOM slots from src/injector.cjs.
const names = {
  text_clipping: '文字截断', text_overlap: '文字重叠', low_contrast: '低对比度',
  image_distortion: '图片拉伸', element_misalignment: '元素错位',
};
const base = `
*{box-sizing:border-box}
body{margin:0;color:#17243b;background:#f0f4fa;font:16px/1.6 -apple-system,"PingFang SC","Microsoft YaHei",sans-serif}
main{margin:auto;max-width:1120px;padding:30px}
h1,h2,h3,p{margin:0}h1,h2,h3{line-height:1.32;margin-bottom:12px}h1{font-size:32px}h2{font-size:23px}
p{color:#485971;margin-bottom:14px}
small{font-size:14px;color:#52617a}
header,nav,.line{display:flex;align-items:center;justify-content:space-between;gap:14px}
header{padding:19px 5%;background:#fff;border-bottom:1px solid #15214215}
header b{font-size:21px}nav{gap:28px}
button{border:0;border-radius:10px;white-space:nowrap;background:var(--accent);color:white;
 font:inherit;font-weight:600;padding:10px 20px;text-align:left}
.card{padding:28px;border-radius:18px;background:white;box-shadow:0 2px 5px #162b5310;margin-bottom:20px}
.row{display:flex;align-items:center;gap:18px}
.split{display:grid;grid-template-columns:1fr 1fr;gap:22px}
.item{padding:15px 0;border-bottom:1px solid #21335318}
.item:last-child{border:0}
.label{border-radius:7px;padding:4px 10px;color:var(--accent);background:color-mix(in srgb,var(--accent) 9%,white);font-size:14px;font-weight:600}
.value{font-size:29px;font-weight:660;line-height:1.4;font-variant-numeric:tabular-nums}
.kicker{font-size:13px;letter-spacing:.15em;font-weight:680}
[data-slot="contrast-text"]{color:#485971;font-size:15px}
.art{display:grid;place-items:center;margin:auto}
@media(max-width:500px){main{padding:20px}.card{padding:20px}.line{gap:8px}h1{font-size:27px}}
`;
const details = entries => entries.map(([label,value]) =>
  `<div class="item line"><span>${label}</span><b>${value}</b></div>`).join('');
const grid = values => `<div class="line" style="margin-bottom:22px">${values.map(([label,value]) =>
  `<div><small>${label}</small><div class="value">${value}</div></div>`).join('')}</div>`;
const intro = (title, body) => `<h2 data-slot="overlap-head">${title}</h2><p data-slot="overlap-body">${body}</p>`;
const action = (title, body, button) => `<section data-slot="align-group">
  <h2 data-slot="align-title">${title}</h2><p data-slot="align-body">${body}</p>
  <button data-slot="align-btn">${button}</button>
</section>`;
const clip = text => `<button data-slot="clip-btn">${text}</button>`;
const ring = (size, color, number, subtitle) => {
  const svg = `<svg xmlns="http://www.w3.org/2000/svg" width="200" height="200" viewBox="0 0 200 200" preserveAspectRatio="none">
    <g fill="none" stroke-width="16">
      <circle cx="100" cy="100" r="86" stroke="#dfe6ef"/>
      <circle cx="100" cy="100" r="86" stroke="${color}" stroke-dasharray="405 550" stroke-linecap="round" transform="rotate(-90 100 100)"/>
    </g>
    <g font-family="sans-serif" text-anchor="middle" fill="#1f3256">
      <text x="100" y="106" font-size="40" font-weight="bold">${number}</text>
      <text x="100" y="132" font-size="14">${subtitle}</text>
    </g>
  </svg>`;
  return `<div class="art" style="width:${size}px;height:${size}px">
    <img data-slot="distort-img" width="${size}" height="${size}" src="data:image/svg+xml,${encodeURIComponent(svg)}">
  </div>`;
};
const bars = values => `<div class="line" style="height:120px;align-items:end">${values.map(v =>
  `<i style="width:100%;height:${v}%;background:var(--accent);border-radius:6px"></i>`).join('')}</div>`;

function scene(id, title, width, height, color, defects, content, styles = '', imageSize) {
  const familyId = `gallery-${id}`;
  const rule = defects.includes('element_misalignment') ? 'left_group' : 'none';
  const viewport = { width, height, device: width <= 500 ? 'mobile' : 'desktop' };
  return {
    id: `case-${id}`, familyId, rule, viewport, defectTypes: defects,
    title: `${title}（${defects.map(type => names[type]).join(' + ') || '正常对照'}）`,
    template: {
      html: `<!doctype html><html lang="zh-CN"><meta charset="utf-8">
        <style>:root{--accent:${color}}${base}${styles}</style><body>${content}</body></html>`,
      meta: {
        familyId, rule, viewport, normalFg: '#485971', lowContrastFg: '#b6becc',
        normalImgBoxW: imageSize, normalImgBoxH: imageSize, normalImgFit: 'fill',
        alignBtnNormalMarginLeft: '0px',
      },
    },
  };
}

module.exports = [
  scene('rail', '城际车票预订', 390, 844, '#2250bd', ['text_clipping', 'low_contrast'], `
    <header><b>‹　确认行程</b><span>预订须知</span></header>
    <main>
      <div class="card">
        <div class="line"><b>06 月 18 日　周四</b><span class="label">二等座</span></div>
        <div class="line" style="margin:24px 0">
          <div><div class="value">09:16</div>广州南</div>
          <center><b>G 611</b><div style="height:2px;background:#b3c1e2"></div><small>36 分钟</small></center>
          <div><div class="value">09:52</div>深圳北</div>
        </div>
        <div class="line" style="border-top:2px dashed #d7e2f4;padding-top:14px"><small>成人票 × 1</small><b>¥ 74.50</b></div>
      </div>
      <div class="card">
        <h3>乘车信息</h3>${details([['乘车人','林同学'],['证件类型','居民身份证'],['座位偏好','靠窗  A']])}
        <p data-slot="contrast-text" style="margin-top:16px">出票后可在「我的行程」中查看车厢和座号。</p>
      </div>
      <div class="line card"><b>¥ 74.50</b>${clip('确认订单并支付车费')}</div>
    </main>`, 'body{background:linear-gradient(#2250bd 180px,#eff4ff 180px)}header{background:transparent;color:white}'),

  scene('budget', '工作室预算看板', 1200, 760, '#5540b4', ['image_distortion', 'low_contrast'], `
    <header><b>◈　序川财务</b><nav>总览　　收支流水　　项目预算</nav><span>设计组　▾</span></header>
    <main>
      <div class="line" style="margin-bottom:22px"><h1>五月预算</h1><button>导出明细</button></div>
      <div class="split" style="grid-template-columns:1fr 1.25fr">
        <div class="card"><h2>项目总支出</h2>${ring(202, '#7354d0', '75%', 'MONTHLY')}
        <div class="line" style="margin-top:14px"><b>已支出 ¥ 18,000</b><span>剩余 ¥ 6,000</span></div></div>
        <div class="card"><h2>每周支出趋势</h2>${grid([['本周支出','¥ 5,040'],['较上周','+12%'],['待入账','2 笔']])}
        ${bars([15,35,53,40,30,25,40,41,32,70,64,94])}
        <div class="line"><small>第 1 周</small><small>第 2 周</small><small>第 3 周</small><small>第 4 周</small></div></div>
      </div>
      <div class="card"><h2>最新流水</h2><div class="line"><b>图形设计外包</b><span>5 月 28 日</span><span class="label">已入账</span><b>¥ 2,480.00</b></div>
      <div data-slot="contrast-text" style="margin-top:12px">仅统计本月已确认的费用，待审核款项将在审批完成后计入。</div></div>
    </main>`, 'body{background:#f3f1fa}header{background:#262145;color:white}', 202),

  scene('book', '电子书试读页', 820, 900, '#805134', ['text_overlap', 'element_misalignment'], `
    <header><b>木禾书房</b><nav>书架　发现　阅读记录</nav></header>
    <main><small>发现　 /　城市随笔　 /　新书推荐</small>
    <div class="row" style="gap:42px;margin:32px 0 42px">
      <div class="cover">花 城<br>漫 步<small>岭　南　札　记</small></div>
      <section><span class="label">编辑推荐</span><h1 style="margin-top:20px">花城漫步</h1>
      <p>许知行　著　 /　 岭南文艺社</p>${details([['出版时间','2026 年 4 月'],['全文字数','13.2 万字'],['读者评分','4.8 / 5']])}</section>
    </div>
    ${intro('沿着老城的骑楼慢慢走','从珠江边的第一缕晨光写到街角茶楼的夜色。十五段城市散步，记录一座南方城市的声音、气味与日常。')}
    <div class="card" style="margin-top:36px">${action('第一章　巷口的春天','在线试读本章全部内容，阅读进度将自动同步至书架。','开始试读')}</div>
    </main>`, `body{background:#f6f1e8}main{padding:36px 62px}.row section{flex:1}.cover{background:radial-gradient(circle at 70% 65%,#f2c77b 0 18%,transparent 18.5%),linear-gradient(145deg,#b7412c 65%,#63212a 65%);box-shadow:7px 8px 16px #300d0734;color:white;font:700 36px/1.35 serif;padding:24px;width:225px;height:306px}.cover small{display:block;color:white;margin-top:110px}`),

  scene('walk', '每日步数汇总', 393, 852, '#006c61', ['image_distortion'], `
    <header><b>今日活动</b><span class="label">6 月 8 日　▾</span></header>
    <main><div class="card"><div class="line"><h2>步行目标</h2><small>目标 8,000 步</small></div>
    ${ring(226, '#00a187', '6,000', 'STEPS')}
    <div class="line" style="margin-top:16px"><b>4.2 公里</b><b>48 分钟</b><b>218 千卡</b></div></div>
    <div class="card"><h2>近七天</h2>${bars([40,88,58,43,50,91,72])}
    <div class="line"><small>周二</small><small>周四</small><small>周六</small><small>今天</small></div></div>
    <div class="card line"><b>本周挑战</b><button>查看记录</button></div></main>`, 'body{background:#e2f5ee}', 226),

  scene('workspace', '团队空间设置', 1280, 800, '#1a62b2', ['text_clipping', 'element_misalignment'], `
    <aside><h2>Flow / 团队</h2><br>工作台<hr>项目管理<hr>成员与权限<hr><strong>空间设置</strong><hr>账单与用量</aside>
    <main><small>个人中心　 /　设置　 /　团队空间</small>
    <h1 style="margin:20px 0 27px">空间设置</h1>
    <div class="card row"><b class="logo">S</b><div style="flex:1"><h2>思远设计小组</h2><small>团队版　·　12 名成员　·　3 个项目</small></div>${clip('编辑工作空间基本信息')}</div>
    <div class="card"><h2>成员权限</h2>${details([['邀请新成员','管理员'],['项目创建','所有成员'],['共享链接','仅团队可见']])}</div>
    <div class="card">${action('导出工作空间','下载包含项目文档、图片和附件的完整存档。','创建存档')}</div></main>`,
    `aside{position:absolute;inset:0 auto 0 0;width:245px;padding:40px;background:#142845;color:#dde9ff}hr{height:1px;border:none;background:#ffffff25;margin:22px 0}main{margin:0 36px 0 282px}.logo{background:#266bb7;color:white;font-size:32px;padding:6px 23px;border-radius:12px}`),

  scene('clay', '陶艺工作坊报名', 375, 812, '#923422', ['text_overlap'], `
    <header><b>赤陶社</b><small>周末手作　 /　 广州</small></header>
    <section class="cover"><b class="kicker">WEEKEND　/　CLAY</b><h1>指尖的<br>泥土</h1></section>
    <main>${intro('手捏陶杯体验课','从一团陶泥开始，完成属于自己的第一只杯子。无需制作经验，现场提供工具和围裙。')}
    <div style="margin:18px 0 30px">${details([['活动日期','6 月 13 日　周六'],['上课时间','14:00 – 16:30'],['地点','东山口一楼工坊'],['剩余名额','4 人']])}</div>
    <div class="line"><span class="value">¥ 168</span><button>立即报名</button></div></main>`,
    `body{background:#fffbf6}.cover{background:radial-gradient(circle at 84% 70%,#eabb77 0 19%,transparent 19.3%),radial-gradient(circle at 74% 42%,#733728 0 24%,transparent 24.5%),#af492e;padding:23px;color:white}.cover h1{font-size:42px;margin-top:16px}`),
  scene('privacy', '账号隐私选项', 1180, 740, '#374483', ['low_contrast'], `
    <header><b>山野相册</b><span>个人资料　　|　　设置　　|　　帮助</span></header>
    <main><h1>隐私与通知</h1><p>管理照片可见范围和邮件提醒。</p>
    <section class="card">
      <div class="item line"><b>允许他人通过邮箱查找我</b><i></i></div>
      <div class="item line"><b>公开相册可被收藏</b><i></i></div>
      <div class="item line"><b>显示拍摄的地理位置</b><i style="background:#8693a5;text-align:left"></i></div>
      <div class="item line"><b>推送每周创作简报</b><i></i></div>
      <p data-slot="contrast-text" style="margin-top:24px">修改后仅影响新分享的照片。已公开的照片需要单独调整访问权限。</p>
    </section><div class="line"><small>上次保存　14:02</small><button>保存更改</button></div></main>`,
    `main{max-width:840px;margin:14px auto}i{display:block;width:50px;border-radius:20px;background:var(--accent);padding:3px;text-align:right;font-size:0}i:after{content:"";display:inline-block;width:22px;height:22px;background:white;border-radius:50%}.item{padding:21px 0}`),

  scene('hike', '徒步路线详情', 430, 900, '#20523a', ['element_misalignment'], `
    <header><b>‹　山行指南</b><span>收藏</span></header>
    <section class="land"><div class="kicker">TRAIL　NO. 04</div><h1>翠谷环线</h1>初级　 /　约 2 小时</section>
    <main>${grid([['距离','6.2 km'],['累计爬升','186 m'],['预计用时','2 h']])}
      <div class="card">${action('离线地图','沿途有部分路段信号不稳定，建议提前下载离线地图。','下载离线包')}</div>
      <h2>沿途站点</h2>${details([['01　入口游客中心','0 km'],['02　观景平台','2.5 km'],['03　林荫步道','4.1 km']])}</main>`,
    `body{background:#f3f6eb}.land{height:244px;color:white;padding:34px;background:radial-gradient(circle at 80% 26%,#ffd682 0 8%,transparent 8.3%),linear-gradient(148deg,transparent 65%,#2a654d 65%),linear-gradient(31deg,#214f43 55%,#97c3a8 55%)}.land h1{font-size:36px;margin:16px 0 0}`),

  scene('exhibition', '美术馆特展预约', 1366, 768, '#201b39', ['text_clipping'], `
    <header><b>万象艺术馆　 /　 WANXIANG</b><nav>展览　　典藏　　参观　　关于我们</nav><b>简中 ／ EN</b></header>
    <main class="row">
      <section class="poster"><span class="kicker">EXHIBITION SERIES　 /　 02</span><h1>叠影</h1><b>THE SHAPE<br>OF LIGHT</b></section>
      <section style="flex:1"><span class="label">正在展出</span><h1 style="font-size:44px;margin:25px 0">叠影 · 光的形状</h1>
      <p>六位艺术家以空间装置与影像，邀请观众重新观察光的轨迹。</p>
      ${details([['展期','2026.04.20　—　2026.06.30'],['地点','三楼　A 展厅'],['开放时间','10:00 – 18:00　周一闭馆']])}
      <br>${clip('立即预约本周末参观时段')}</section>
    </main>`,
    `body{background:#f9f7f1}main.row{gap:88px;padding-top:55px}.poster{width:440px;height:560px;background:radial-gradient(ellipse at 55% 84%,#fa4e18 0 32%,transparent 32.2%),linear-gradient(130deg,#4431c5 55%,#c7b9ff 55%);color:white;padding:32px}.poster h1{font-size:88px;margin:92px auto 0}.poster b{font-size:37px;line-height:1.05}button{border-radius:0;padding:17px 27px}`),

  scene('music', '音乐课程播放器', 412, 850, '#a12561', ['image_distortion', 'text_clipping'], `
    <header><b>‹　正在收听</b><span>目录</span></header>
    <main><div class="album">${ring(213, '#a12561', '03', 'TRACK')}</div>
    <h1>听懂爵士的节奏</h1><p>音乐入门　 /　 第 3 讲</p>
    <div class="progress"></div><div class="line"><small>13:42</small><small>18:16</small></div>
    <div class="row" style="justify-content:center;margin:16px 0 24px"><b>上节</b><button style="border-radius:28px">继续播放</button><b>下节</b></div>
    <div class="card"><h3>随课资料</h3><p>本节练习谱及节奏示范音轨</p>${clip('下载全部课程练习资料')}</div></main>`,
    `body{background:#fef4f7}.album{display:grid;height:286px;place-items:center;border-radius:22px;margin-bottom:22px;background:repeating-radial-gradient(circle,#f9dacf 0 14px,#ffd1db 14px 18px)}.art{background:white;border-radius:50%;width:260px!important;height:260px!important}.progress{height:5px;border-radius:4px;background:linear-gradient(90deg,#a12561 75%,#dbb9cc 75%);margin:18px 0 9px}`, 213),

  scene('focus', '专注计时器', 390, 844, '#cbf377', [], `
    <header><b>昼夜　 /　专注</b><span>设置</span></header>
    <main><center><p>今日已完成 3 个专注时段</p>
    <div class="timer"><span>剩余时间</span><div>18:42</div><span>写作练习</span></div>
    <button>暂停计时</button></center>
    <section class="card"><h3>今日记录</h3>${details([['整理阅读笔记','25 分钟'],['精读英文论文','50 分钟'],['完成章节习题','25 分钟']])}</section></main>`,
    `body,header{background:#1f2131;color:white}p{color:#c4c8e4}.timer{margin:32px 0;border-radius:50%;width:270px;height:270px;padding-top:58px;border:10px solid var(--accent);border-right-color:#474c64}.timer div{font-size:54px;font-weight:bold}button{color:#1f2131;width:178px;border-radius:32px;text-align:center}.card{background:#2e3148;margin-top:42px}.item{border-color:#ffffff25}`),

  scene('invoice', '发票申请记录', 1160, 760, '#056556', [], `
    <header><b>沐青科技　/　企业服务</b><span>服务中心　　　费用管理　　　开票信息</span></header>
    <main><div class="line"><h1>开票记录</h1><button>申请新发票</button></div>
    <div class="card" style="margin-top:25px">${grid([['累计开票','¥ 85,620.00'],['本月开票','¥ 6,800.00'],['处理中','2 笔']])}</div>
    <div class="card"><div class="row"><h3>全部记录</h3><small>仅显示近三个月</small></div>
    <div class="item"><b>提交时间</b><b>申请内容</b><b>开票金额</b><b>开票状态</b><b>操作</b></div>
    ${['软件服务','云端存储','技术咨询','云端存储','软件服务'].map((name,i)=>`<div class="item"><span>2026-05-${28-i*5}</span><span>${name}</span><b>¥ ${[3200,800,1600,400,800][i]}.00</b><span class="label">${i<2?'处理中':'已开票'}</span><span>查看详情</span></div>`).join('')}</div></main>`,
    `body{background:#edf4f1}main{padding:34px 45px}.item{display:grid;grid-template-columns:1.4fr 1.2fr 1fr 1fr .6fr;align-items:center;padding:12px 0}.item .label{justify-self:start}.card .line{margin-bottom:0!important}.row h3{margin:0}`),
];
