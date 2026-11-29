import { chromium } from 'playwright';

/* 多窗格版式验证:
   - 3 窗格 6 种版式 / 4 窗格 7 种版式
   - 每种版式的几何关系、图表宽度、窗格数据不丢失
   - 非等分版式的分隔线拖动 / 双击复位
   - 版式选择器 / 切换窗格数量后记住上次版式 / 窄屏顶栏
   - 截图: 15-multi-pane.png (3 窗格默认), 30-pane-layout-gallery.png, 31-four-pane-left3right1.png */

const BASE = process.env.BASE || 'http://127.0.0.1:8766/';
const browser = await chromium.launch({ channel: process.env.CHANNEL || 'msedge' });
const page = await browser.newPage({ viewport: { width: 1680, height: 950 } });
const errors = [];
page.on('console', (m) => { if (m.type() === 'error') errors.push(m.text()); });
page.on('pageerror', (e) => errors.push('pageerror: ' + e.message));

const ok = [], bad = [];
const check = (name, cond, extra = '') => (cond ? ok : bad).push(`${name}${extra ? ' :: ' + extra : ''}`);
const near = (a, b, tol = 3) => Math.abs(a - b) <= tol;

await page.goto(BASE, { waitUntil: 'networkidle' });
await page.evaluate(() => { try { localStorage.clear(); } catch (e) {} });
await page.reload({ waitUntil: 'networkidle' });
await page.waitForFunction(() => window.KR && window.KR.state.panes.length === 1 &&
  window.KR.state.panes[0].bars.length > 0, { timeout: 20000 });
await page.waitForTimeout(700);

const boxes = () => page.evaluate(() => {
  return window.KR.state.panes.map(function (p) {
    const r = p.els.section.getBoundingClientRect();
    return {
      x: r.x, y: r.y, w: r.width, h: r.height, right: r.right, bottom: r.bottom,
      chartW: p.chart.timeScale().width()
    };
  });
});

const dataSnap = () => page.evaluate(() => window.KR.state.panes.map(function (p) {
  return {
    period: p.period,
    bars: p.bars.length,
    cursor: p.cursor,
    time: p.bars[p.cursor] ? p.bars[p.cursor].time : null
  };
}));

const gridRect = () => page.evaluate(() => {
  const r = document.getElementById('chartGrid').getBoundingClientRect();
  return { x: r.x, y: r.y, right: r.right, bottom: r.bottom, w: r.width, h: r.height };
});

const layoutState = () => page.evaluate(() => ({
  count: window.KR.state.layout,
  variant: window.KR.state.variants[window.KR.state.layout],
  dataVariant: document.getElementById('chartGrid').dataset.paneLayout,
  dataSplit: document.getElementById('chartGrid').dataset.split,
  splitVisible: !document.getElementById('splitSwitch').hidden,
  layoutBtnVisible: !document.getElementById('btnPaneLayout').hidden,
  resizerVisible: !document.getElementById('paneResizer').hidden,
  orientation: document.getElementById('paneResizer').getAttribute('aria-orientation'),
  optionCount: document.querySelectorAll('#paneLayoutOptions .layout-opt').length,
  optionLabels: Array.from(document.querySelectorAll('#paneLayoutOptions .layout-opt')).map(function (b) {
    return b.textContent.trim();
  })
}));

const openPanel = async () => {
  if (await page.isHidden('#paneLayoutPanel')) await page.click('#btnPaneLayout');
  await page.waitForTimeout(150);
};

const closePanel = async () => {
  if (await page.isVisible('#paneLayoutPanel')) {
    await page.keyboard.press('Escape');
    await page.waitForTimeout(150);
  }
};

const pick = async (id) => {
  await openPanel();
  await page.click(`#paneLayoutOptions .layout-opt[data-pane-layout="${id}"]`);
  await page.waitForTimeout(320);
};

const inGrid = (b, g) => b.every(function (x) {
  return x.x >= g.x + 4 && x.right <= g.right - 4 && x.y >= g.y + 4 && x.bottom <= g.bottom - 4;
});

const bigEnough = (b) => b.every(function (x) { return x.w > 100 && x.h > 100 && x.chartW > 90; });

function checkRows(b, name) {
  const sameX = b.every(function (x) { return near(x.x, b[0].x, 1) && near(x.w, b[0].w, 2); });
  let ordered = true, equalH = true;
  for (let i = 1; i < b.length; i++) {
    if (b[i].y <= b[i - 1].bottom - 1) ordered = false;
    if (!near(b[i].h, b[0].h, 3)) equalH = false;
  }
  check(name + ': 全部同列、自上而下、等高', sameX && ordered && equalH,
    b.map(function (x) { return `${Math.round(x.y)}/${Math.round(x.h)}`; }).join(' '));
}

function checkCols(b, name) {
  const sameY = b.every(function (x) { return near(x.y, b[0].y, 1) && near(x.h, b[0].h, 2); });
  let ordered = true, equalW = true;
  for (let i = 1; i < b.length; i++) {
    if (b[i].x <= b[i - 1].right - 1) ordered = false;
    if (!near(b[i].w, b[0].w, 3)) equalW = false;
  }
  check(name + ': 全部同行、自左向右、等宽', sameY && ordered && equalW,
    b.map(function (x) { return `${Math.round(x.x)}/${Math.round(x.w)}`; }).join(' '));
}

// ---------------------------------------------------------------- 1. 单窗格
let st = await layoutState();
let bs = await boxes();
check('初始单窗格', st.count === 1 && st.variant === 'single' && bs.length === 1);
check('单窗格隐藏方向 / 版式 / 分隔线',
  !st.splitVisible && !st.layoutBtnVisible && !st.resizerVisible);

// ---------------------------------------------------------------- 2. 三窗格默认版式
await page.click('#layoutSwitch button[data-layout="3"]');
await page.waitForFunction(() => window.KR.state.panes.length === 3 &&
  window.KR.state.panes[2].bars.length > 0, { timeout: 25000 });
await page.waitForTimeout(700);

st = await layoutState();
bs = await boxes();
check('三窗格默认左二右一',
  st.count === 3 && st.variant === 'left2-right1' && st.dataVariant === 'left2-right1',
  `${st.variant} / ${st.dataVariant}`);
check('三窗格显示版式入口、隐藏双窗格方向', st.layoutBtnVisible && !st.splitVisible);
check('三窗格有 6 种版式',
  st.optionCount === 6 && st.optionLabels.join('/') ===
  '左二右一/左一右二/上二下一/上一下二/三竖排/三横排',
  st.optionLabels.join('/'));
check('三窗格版式可拖动分隔线', st.resizerVisible && st.orientation === 'vertical');
check('左二右一: 左边两窗格上下叠放、右边一窗格占满高度',
  near(bs[0].x, bs[1].x, 1) && bs[1].y > bs[0].bottom - 1 &&
  bs[2].x >= bs[1].right && near(bs[2].y, bs[0].y, 1) && near(bs[2].bottom, bs[1].bottom, 2) &&
  near(bs[0].h, bs[1].h, 3));
const base3 = await dataSnap();
check('三窗格周期互不相同', new Set(base3.map(function (p) { return p.period; })).size === 3,
  base3.map(function (p) { return 'M' + p.period; }).join('/'));

// ---------------------------------------------------------------- 3. 三窗格全部版式
const threeLayouts = [
  { id: 'left2-right1', resizer: true, name: '左二右一' },
  { id: 'left1-right2', resizer: true, name: '左一右二' },
  { id: 'top2-bottom1', resizer: true, name: '上二下一' },
  { id: 'top1-bottom2', resizer: true, name: '上一下二' },
  { id: 'rows', resizer: false, name: '三竖排' },
  { id: 'cols', resizer: false, name: '三横排' }
];

for (const L of threeLayouts) {
  await pick(L.id);
  st = await layoutState();
  bs = await boxes();
  const g = await gridRect();
  // 打开的面板保持打开, 只核对当前版式
  check(`${L.name}: 版式已切换并高亮`,
    st.dataVariant === L.id && st.variant === L.id &&
    (await page.getAttribute(`#paneLayoutOptions .layout-opt[data-pane-layout="${L.id}"]`, 'aria-pressed')) === 'true',
    st.dataVariant);
  check(`${L.name}: 3 个窗格都在图表区域内且尺寸正常`,
    bs.length === 3 && inGrid(bs, g) && bigEnough(bs),
    bs.map(function (x) { return `${Math.round(x.w)}×${Math.round(x.h)}`; }).join(' '));
  check(`${L.name}: 分隔线可见性正确`, st.resizerVisible === L.resizer);

  if (L.id === 'left2-right1') {
    check('左二右一几何正确',
      near(bs[0].x, bs[1].x, 1) && near(bs[0].w, bs[1].w, 2) &&
      near(bs[0].y, bs[2].y, 1) && near(bs[1].bottom, bs[2].bottom, 2) &&
      bs[2].x >= bs[1].right - 1 && near(bs[2].h, bs[1].bottom - bs[0].y, 3));
  } else if (L.id === 'left1-right2') {
    check('左一右二几何正确',
      near(bs[1].x, bs[2].x, 1) && near(bs[1].w, bs[2].w, 2) &&
      near(bs[0].y, bs[1].y, 1) && near(bs[0].bottom, bs[2].bottom, 2) &&
      bs[0].x < bs[1].x && bs[2].y > bs[1].bottom - 1 &&
      near(bs[0].h, bs[2].bottom - bs[1].y, 3));
  } else if (L.id === 'top2-bottom1') {
    check('上二下一几何正确',
      near(bs[0].y, bs[1].y, 1) && near(bs[0].w, bs[1].w, 2) &&
      near(bs[2].x, bs[0].x, 1) && near(bs[2].right, bs[1].right, 2) &&
      bs[2].y > bs[1].bottom - 1 && near(bs[2].w, bs[1].right - bs[0].x, 3));
  } else if (L.id === 'top1-bottom2') {
    check('上一下二几何正确',
      near(bs[1].y, bs[2].y, 1) && near(bs[1].w, bs[2].w, 2) &&
      near(bs[0].x, bs[1].x, 1) && near(bs[0].right, bs[2].right, 2) &&
      bs[1].y > bs[0].bottom - 1 && near(bs[0].w, bs[2].right - bs[1].x, 3));
  } else if (L.id === 'rows') {
    checkRows(bs, '三竖排');
  } else if (L.id === 'cols') {
    checkCols(bs, '三横排');
  }

  const now = await dataSnap();
  check(`${L.name}: 切换版式不重载窗格数据`,
    JSON.stringify(now) === JSON.stringify(base3),
    JSON.stringify(now));
}

// ---------------------------------------------------------------- 4. 分隔线拖动
await pick('left2-right1');
await closePanel();
let before = await boxes();
let dz = await page.locator('#paneResizer').boundingBox();
await page.mouse.move(dz.x + dz.width / 2, dz.y + dz.height / 2);
await page.mouse.down();
await page.mouse.move(dz.x + dz.width / 2 - 170, dz.y + dz.height / 2, { steps: 10 });
await page.mouse.up();
await page.waitForTimeout(500);
let after = await boxes();
check('左二右一: 向左拖分隔线压缩左列、放宽右列',
  after[0].w < before[0].w - 100 && after[1].w < before[1].w - 100 &&
  after[2].w > before[2].w + 100,
  `${Math.round(before[0].w)}/${Math.round(before[2].w)} -> ${Math.round(after[0].w)}/${Math.round(after[2].w)}`);
check('左二右一: 拖动后左列两窗格仍等宽并对齐',
  near(after[0].w, after[1].w, 2) && near(after[0].x, after[1].x, 1) &&
  near(after[0].right, after[1].right, 2));
check('左二右一: 图表随分隔线重排', after[0].chartW < before[0].chartW - 80,
  `${before[0].chartW} -> ${after[0].chartW}`);

await page.dblclick('#paneResizer');
await page.waitForTimeout(500);
after = await boxes();
check('双击分隔线恢复 50/50', near(after[0].w, after[2].w, 3),
  `${Math.round(after[0].w)} / ${Math.round(after[2].w)}`);

await pick('top2-bottom1');
await closePanel();
before = await boxes();
dz = await page.locator('#paneResizer').boundingBox();
await page.mouse.move(dz.x + dz.width / 2, dz.y + dz.height / 2);
await page.mouse.down();
await page.mouse.move(dz.x + dz.width / 2, dz.y + dz.height / 2 - 110, { steps: 8 });
await page.mouse.up();
await page.waitForTimeout(500);
after = await boxes();
check('上二下一: 向上拖分隔线压缩上排、放宽下窗格',
  after[0].h < before[0].h - 60 && after[1].h < before[1].h - 60 &&
  after[2].h > before[2].h + 60,
  `${Math.round(before[0].h)}/${Math.round(before[2].h)} -> ${Math.round(after[0].h)}/${Math.round(after[2].h)}`);
check('上二下一: 拖动后下窗格仍横跨两列',
  near(after[2].x, after[0].x, 1) && near(after[2].right, after[1].right, 2));
await page.dblclick('#paneResizer');
await page.waitForTimeout(500);
after = await boxes();
check('上二下一: 双击恢复上下等分', near(after[0].h, after[2].h, 3),
  `${Math.round(after[0].h)} / ${Math.round(after[2].h)}`);

// ---------------------------------------------------------------- 5. 四窗格全部版式
await page.click('#layoutSwitch button[data-layout="4"]');
await page.waitForFunction(() => window.KR.state.panes.length === 4 &&
  window.KR.state.panes[3].bars.length > 0, { timeout: 25000 });
await page.waitForTimeout(700);

st = await layoutState();
bs = await boxes();
check('四窗格默认 2×2 四宫格',
  st.count === 4 && st.variant === 'grid' && st.dataVariant === 'grid' && !st.resizerVisible,
  st.variant);
check('四窗格有 7 种版式',
  st.optionCount === 7 && st.optionLabels.join('/') ===
  '2×2 四宫格/左三右一/左一右三/上三下一/上一下三/四竖排/四横排',
  st.optionLabels.join('/'));
check('四宫格几何正确',
  near(bs[0].y, bs[1].y, 1) && near(bs[2].y, bs[3].y, 1) &&
  near(bs[0].x, bs[2].x, 1) && near(bs[1].x, bs[3].x, 1) &&
  bs[2].y > bs[0].bottom - 1 && bs[3].x > bs[2].right - 1);

const base4 = await dataSnap();
const fourLayouts = [
  { id: 'grid', resizer: false, name: '2×2 四宫格' },
  { id: 'left3-right1', resizer: true, name: '左三右一' },
  { id: 'left1-right3', resizer: true, name: '左一右三' },
  { id: 'top3-bottom1', resizer: true, name: '上三下一' },
  { id: 'top1-bottom3', resizer: true, name: '上一下三' },
  { id: 'rows', resizer: false, name: '四竖排' },
  { id: 'cols', resizer: false, name: '四横排' }
];

for (const L of fourLayouts) {
  await pick(L.id);
  st = await layoutState();
  bs = await boxes();
  const g = await gridRect();
  check(`${L.name}: 版式已切换并高亮`,
    st.dataVariant === L.id && st.variant === L.id &&
    (await page.getAttribute(`#paneLayoutOptions .layout-opt[data-pane-layout="${L.id}"]`, 'aria-pressed')) === 'true',
    st.dataVariant);
  check(`${L.name}: 4 个窗格都在图表区域内且尺寸正常`,
    bs.length === 4 && inGrid(bs, g) && bigEnough(bs),
    bs.map(function (x) { return `${Math.round(x.w)}×${Math.round(x.h)}`; }).join(' '));
  check(`${L.name}: 分隔线可见性正确`, st.resizerVisible === L.resizer);

  if (L.id === 'grid') {
    check('四宫格几何正确',
      near(bs[0].y, bs[1].y, 1) && near(bs[2].y, bs[3].y, 1) && bs[2].y > bs[0].bottom - 1 &&
      near(bs[0].x, bs[2].x, 1) && near(bs[1].x, bs[3].x, 1) && bs[3].x > bs[2].right - 1);
  } else if (L.id === 'left3-right1') {
    check('左三右一几何正确',
      near(bs[0].x, bs[1].x, 1) && near(bs[1].x, bs[2].x, 1) &&
      bs[1].y > bs[0].bottom - 1 && bs[2].y > bs[1].bottom - 1 &&
      near(bs[3].x, bs[2].right + 8, 2) && near(bs[3].y, bs[0].y, 1) &&
      near(bs[3].bottom, bs[2].bottom, 2),
      bs.map(function (x) { return `${Math.round(x.y)}/${Math.round(x.h)}`; }).join(' '));
  } else if (L.id === 'left1-right3') {
    check('左一右三几何正确',
      near(bs[1].x, bs[2].x, 1) && near(bs[2].x, bs[3].x, 1) &&
      near(bs[1].y, bs[0].y, 1) && bs[2].y > bs[1].bottom - 1 && bs[3].y > bs[2].bottom - 1 &&
      near(bs[0].bottom, bs[3].bottom, 2));
  } else if (L.id === 'top3-bottom1') {
    check('上三下一几何正确',
      near(bs[0].y, bs[1].y, 1) && near(bs[1].y, bs[2].y, 1) &&
      near(bs[0].x, bs[3].x, 1) && near(bs[3].right, bs[2].right, 2) &&
      bs[3].y > bs[2].bottom - 1, bs.map(function (x) { return `${Math.round(x.x)}/${Math.round(x.w)}`; }).join(' '));
  } else if (L.id === 'top1-bottom3') {
    check('上一下三几何正确',
      near(bs[1].y, bs[2].y, 1) && near(bs[2].y, bs[3].y, 1) &&
      near(bs[0].x, bs[1].x, 1) && near(bs[0].right, bs[3].right, 2) &&
      near(bs[0].bottom, bs[1].y - 8, 2),
      bs.map(function (x) { return `${Math.round(x.x)}/${Math.round(x.w)}`; }).join(' '));
  } else if (L.id === 'rows') {
    checkRows(bs, '四竖排');
  } else if (L.id === 'cols') {
    checkCols(bs, '四横排');
  }

  const now = await dataSnap();
  check(`${L.name}: 切换版式不重载窗格数据`,
    JSON.stringify(now) === JSON.stringify(base4));
}

// 四窗格左侧三行版式也支持拖分隔线
await pick('left3-right1');
await closePanel();
before = await boxes();
dz = await page.locator('#paneResizer').boundingBox();
await page.mouse.move(dz.x + dz.width / 2, dz.y + dz.height / 2);
await page.mouse.down();
await page.mouse.move(dz.x + dz.width / 2 - 130, dz.y + dz.height / 2, { steps: 10 });
await page.mouse.up();
await page.waitForTimeout(500);
after = await boxes();
check('左三右一: 拖分隔线同时压缩左侧三窗格',
  after[0].w < before[0].w - 80 && near(after[0].w, after[1].w, 2) && near(after[1].w, after[2].w, 2) &&
  after[3].w > before[3].w + 80,
  `${Math.round(before[0].w)}/${Math.round(before[3].w)} -> ${Math.round(after[0].w)}/${Math.round(after[3].w)}`);
await page.dblclick('#paneResizer');
await page.waitForTimeout(400);

// ---------------------------------------------------------------- 5b. 版式比例隔离 / 切换轴不复用极小比例
await page.click('#layoutSwitch button[data-layout="3"]');
await page.waitForFunction(() => window.KR.state.panes.length === 3 &&
  window.KR.state.panes[2].bars.length > 0, { timeout: 25000 });
await page.waitForTimeout(500);
await page.evaluate(() => window.KR.api.setPaneLayout('left2-right1'));
await page.waitForTimeout(400);
let dz2 = await page.locator('#paneResizer').boundingBox();
await page.mouse.move(dz2.x + dz2.width / 2, dz2.y + dz2.height / 2);
await page.mouse.down();
await page.mouse.move(80, dz2.y + dz2.height / 2, { steps: 10 });
await page.mouse.up();
await page.waitForTimeout(500);
let narrow = await boxes();
check('左二右一可拖到最小窗格宽度', narrow[0].w >= 115 && narrow[0].w <= 130,
  `${Math.round(narrow[0].w)}px`);

await page.evaluate(() => window.KR.api.setPaneLayout('top2-bottom1'));
await page.waitForTimeout(500);
let switched = await boxes();
check('切到上下分隔版式不会继承列轴的极限比例',
  switched[0].h > 100 && switched[1].h > 100 && near(switched[0].h, switched[2].h, 30),
  switched.map(function (x) { return Math.round(x.h); }).join('/'));

await page.evaluate(() => window.KR.api.setPaneLayout('left2-right1'));
await page.waitForTimeout(500);
let back = await boxes();
check('切回原版式仍保留自己的分隔比例',
  back[0].w >= 115 && back[0].w <= 130 && near(back[0].w, back[1].w, 2),
  `${Math.round(back[0].w)}/${Math.round(back[2].w)}`);
await page.dblclick('#paneResizer');
await page.waitForTimeout(300);

// ---------------------------------------------------------------- 6. 切数量后仍记住版式
await page.click('#layoutSwitch button[data-layout="3"]');
await page.waitForFunction(() => window.KR.state.panes.length === 3 &&
  window.KR.state.panes[2].bars.length > 0, { timeout: 25000 });
await page.waitForTimeout(500);
await pick('left1-right2');
await page.click('#layoutSwitch button[data-layout="1"]');
await page.waitForTimeout(400);
check('收回单窗格', (await boxes()).length === 1);
await page.click('#layoutSwitch button[data-layout="3"]');
await page.waitForFunction(() => window.KR.state.panes.length === 3 &&
  window.KR.state.panes[2].bars.length > 0, { timeout: 25000 });
await page.waitForTimeout(500);
st = await layoutState();
bs = await boxes();
check('切走再切回三窗格仍记住左一右二',
  st.variant === 'left1-right2' &&
  near(bs[0].y, bs[1].y, 1) && near(bs[0].bottom, bs[2].bottom, 2) && bs[2].y > bs[1].y,
  st.variant);

// ---------------------------------------------------------------- 7. 双窗格方向入口保持原样
await page.click('#layoutSwitch button[data-layout="2"]');
await page.waitForFunction(() => window.KR.state.panes.length === 2 &&
  window.KR.state.panes[1].bars.length > 0, { timeout: 20000 });
await page.waitForTimeout(500);
st = await layoutState();
check('双窗格显示方向切换、隐藏版式入口', st.splitVisible && !st.layoutBtnVisible);
await closePanel();
bs = await boxes();
check('双窗格默认上下', st.dataSplit === 'col' && bs[1].y > bs[0].bottom - 1);
await page.click('#splitSwitch button[data-split="row"]');
await page.waitForTimeout(350);
bs = await boxes();
check('双窗格可切左右', (await page.getAttribute('#chartGrid', 'data-split')) === 'row' &&
  bs[1].x > bs[0].right - 1);
await page.click('#splitSwitch button[data-split="col"]');
await page.waitForTimeout(300);

// ---------------------------------------------------------------- 8. 选择器交互 / 窄屏
await page.click('#layoutSwitch button[data-layout="3"]');
await page.waitForFunction(() => window.KR.state.panes.length === 3 &&
  window.KR.state.panes[2].bars.length > 0, { timeout: 25000 });
await page.waitForTimeout(500);
await closePanel();

let panelInfo = await page.evaluate(() => {
  const btn = document.getElementById('btnPaneLayout');
  return { expanded: btn.getAttribute('aria-expanded'), on: btn.classList.contains('on') };
});
check('版式按钮初始 aria-expanded=false', panelInfo.expanded === 'false' && !panelInfo.on);

await page.click('#btnPaneLayout');
await page.waitForTimeout(250);
panelInfo = await page.evaluate(() => {
  const p = document.getElementById('paneLayoutPanel').getBoundingClientRect();
  const btn = document.getElementById('btnPaneLayout');
  return {
    visible: !document.getElementById('paneLayoutPanel').hidden,
    title: document.getElementById('paneLayoutTitle').textContent,
    inView: p.left >= 0 && p.top >= 0 && p.right <= innerWidth && p.bottom <= innerHeight,
    expanded: btn.getAttribute('aria-expanded'),
    on: btn.classList.contains('on')
  };
});
check('点版式打开选择器且完整可见', panelInfo.visible && panelInfo.inView);
check('版式标题显示当前版式', panelInfo.title === '三窗格版式 · 左一右二', panelInfo.title);
check('打开后按钮 aria-expanded / 高亮同步', panelInfo.expanded === 'true' && panelInfo.on);

await page.keyboard.press('Escape');
await page.waitForTimeout(200);
check('Esc 关闭版式选择器', await page.isHidden('#paneLayoutPanel'));
check('Esc 关闭后按钮 aria-expanded=false',
  (await page.getAttribute('#btnPaneLayout', 'aria-expanded')) === 'false');

await page.click('#btnPaneLayout');
await page.waitForTimeout(200);
const paneCenter = await page.evaluate(() => {
  const r = window.KR.state.panes[2].els.section.getBoundingClientRect();
  return { x: r.x + r.width / 2, y: r.y + r.height / 2 };
});
await page.mouse.click(paneCenter.x, paneCenter.y);
await page.waitForTimeout(250);
check('点图表关闭版式选择器', await page.isHidden('#paneLayoutPanel'));

const measureTopbar = () => page.evaluate(() => {
  const bar = document.querySelector('.topbar');
  const ids = ['btnChartSettings', 'btnIndicators', 'btnDrawMenu', 'btnTradePanel'];
  return {
    fits: bar.scrollWidth <= bar.clientWidth + 1,
    actions: ids.every(function (id) {
      const r = document.getElementById(id).getBoundingClientRect();
      return r.left >= 0 && r.right <= innerWidth;
    }),
    layoutBtnInView: (function () {
      const r = document.getElementById('btnPaneLayout').getBoundingClientRect();
      return r.left >= 0 && r.right <= innerWidth;
    })()
  };
});

await page.setViewportSize({ width: 900, height: 800 });
await page.waitForTimeout(400);
const narrow900 = await measureTopbar();
check('900px 三窗格顶栏不溢出', narrow900.fits && narrow900.actions && narrow900.layoutBtnInView);
await page.click('#btnPaneLayout');
await page.waitForTimeout(250);
const pop900 = await page.evaluate(() => {
  const p = document.getElementById('paneLayoutPanel').getBoundingClientRect();
  return p.left >= 0 && p.top >= 0 && p.right <= innerWidth && p.bottom <= innerHeight;
});
check('900px 版式选择器完整可见', pop900);
await page.keyboard.press('Escape');

await page.setViewportSize({ width: 800, height: 800 });
await page.waitForTimeout(400);
const narrow800 = await measureTopbar();
check('800px 三窗格顶栏不溢出', narrow800.fits && narrow800.actions && narrow800.layoutBtnInView);

await page.setViewportSize({ width: 1680, height: 950 });
await page.waitForTimeout(500);

// ---------------------------------------------------------------- 9. 截图
await page.click('#layoutSwitch button[data-layout="3"]');
await page.waitForTimeout(400);
await closePanel();
await page.evaluate(() => window.KR.api.setPaneLayout('left2-right1'));
await page.waitForTimeout(700);
const firstPane = await page.evaluate(() => {
  const r = window.KR.state.panes[0].els.section.getBoundingClientRect();
  return { x: r.x + r.width / 2, y: r.y + r.height / 2 };
});
await page.mouse.click(firstPane.x, firstPane.y);
await page.mouse.move(20, 20);
await page.waitForTimeout(300);
await page.screenshot({ path: 'shots/15-multi-pane.png' });

await page.click('#btnPaneLayout');
await page.waitForTimeout(300);
await page.screenshot({ path: 'shots/30-pane-layout-gallery.png' });
await page.keyboard.press('Escape');
await page.waitForTimeout(200);

await page.click('#layoutSwitch button[data-layout="4"]');
await page.waitForFunction(() => window.KR.state.panes.length === 4 &&
  window.KR.state.panes[3].bars.length > 0, { timeout: 25000 });
await page.waitForTimeout(600);
await page.evaluate(() => window.KR.api.setPaneLayout('left3-right1'));
await page.waitForTimeout(700);
await page.screenshot({ path: 'shots/31-four-pane-left3right1.png' });

console.log('通过:');
ok.forEach((s) => console.log('  ✓ ' + s));
if (bad.length) {
  console.log('失败:');
  bad.forEach((s) => console.log('  ✗ ' + s));
}
console.log('控制台错误:', errors.length ? errors.join(' | ') : '(无)');

await browser.close();
process.exitCode = bad.length || errors.length ? 1 : 0;
