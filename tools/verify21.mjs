import { chromium } from 'playwright';

/* 播放分辨率与高周期实时合成验证:
   - 1M 16:01 切到 15M 保持精确时间点, 15M 当前 K 线由 M1 实时合成
   - 15M 图表 + 1M 分辨率逐根推进/回退, 部分根更新 -> 收完 -> 下一根
   - 3M 分辨率由 M1 合成; 比图表更粗的分辨率一次揭示多根
   - 多窗格共享截止点, 周期切换/分辨率切换不丢数据
   - 显式模式交易按 M1 顺序结算, 存档恢复

   run: CHANNEL=chrome node tools/verify21.mjs */

const BASE = process.env.BASE || 'http://127.0.0.1:8766/';
const browser = await chromium.launch({ channel: process.env.CHANNEL || 'msedge' });
const page = await browser.newPage({ viewport: { width: 1680, height: 950 } });
const errors = [];
page.on('console', (m) => { if (m.type() === 'error') errors.push(m.text()); });
page.on('pageerror', (e) => errors.push('pageerror: ' + e.message));

const ok = [], bad = [];
const check = (name, cond, extra = '') => (cond ? ok : bad).push(`${name}${extra ? ' :: ' + extra : ''}`);
const bootWait = () => page.waitForFunction(
  () => window.KR && window.KR.state.panes[0] && window.KR.state.panes[0].bars.length > 0,
  { timeout: 20000 }
);
const waitPeriod = (period, i = 0) => page.waitForFunction(
  ({ period, i }) => window.KR.state.panes[i] && window.KR.state.panes[i].period === period &&
    window.KR.state.panes[i].bars.length > 0,
  { period, i }, { timeout: 20000 }
);

await page.goto(BASE, { waitUntil: 'networkidle' });
await page.evaluate(() => { try { localStorage.clear(); } catch (e) {} });
await page.reload({ waitUntil: 'networkidle' });
await bootWait();
await page.waitForTimeout(700);

async function switchPeriod(period, paneIndex = 0) {
  const cur = await page.evaluate((i) => window.KR.state.panes[i] ? window.KR.state.panes[i].period : null, paneIndex);
  if (cur === period) { await page.waitForTimeout(120); return; }
  await page.click(`#periodBar button[data-period="${period}"]`);
  await waitPeriod(period, paneIndex);
  await page.waitForTimeout(350);
}

/* ============================================================ 1. 选择器与用户场景 */
const opts = await page.evaluate(() => ({
  list: [...document.querySelectorAll('#playResolutionSelect option')].map((o) => o.value),
  value: document.getElementById('playResolutionSelect').value,
  res: window.KR.api.getResolution()
}));
check('播放分辨率选择器包含 auto/M1/M3/M5/M15/M30/H1/H4/D1',
  JSON.stringify(opts.list) === JSON.stringify(['auto', '1', '3', '5', '15', '30', '60', '240', '1440']) &&
  opts.value === 'auto' && opts.res === 'auto', JSON.stringify(opts));

await switchPeriod(1);
const data = await page.evaluate(async () => {
  const p = window.KR.state.panes[0];
  const url = '/api/bars?server=' + encodeURIComponent(window.KR.state.serverId) +
    '&symbol=' + encodeURIComponent(window.KR.state.symbol) + '&period=15';
  const m15 = (await (await fetch(url)).json()).bars;
  const set = new Set(p.bars.map((b) => b.time));
  let B = null;
  for (let i = m15.length - 30; i >= 0; i--) {
    const t = m15[i][0];
    let ok = true;
    for (const k of [0, 1, 2, 3, 4, 5, 14, 15]) if (!set.has(t + k * 60)) { ok = false; break; }
    if (ok) { B = t; break; }
  }
  const bars = p.bars.filter((b) => b.time >= B && b.time <= B + 16 * 60);
  return { B, bars: bars.map((b) => ({ time: b.time, open: b.open, high: b.high, low: b.low, close: b.close, volume: b.volume })), native15: m15.find((b) => b[0] === B) };
});
const B = data.B;
const fmtHM = (t) => new Date(t * 1000).toISOString().slice(11, 16);
const m1 = new Map(data.bars.map((b) => [b.time, b]));
const aggAt = (start, count) => {
  const list = [];
  for (let k = 0; k < count; k++) list.push(m1.get(start + k * 60));
  return {
    time: start,
    open: list[0].open,
    high: Math.max(...list.map((b) => b.high)),
    low: Math.min(...list.map((b) => b.low)),
    close: list[count - 1].close,
    volume: list.reduce((s, b) => s + (b.volume || 0), 0)
  };
};
const agg = (count) => aggAt(B, count);
check('测试数据包含完整 M1/M15 对照段', !!B && data.bars.length >= 17, 'B=' + B);

// 自动模式 1M 游标放在 B+1m -> 切 15M -> 选择 1M 分辨率
await page.evaluate(({ B }) => {
  const p = window.KR.state.panes[0];
  const idx = p.bars.findIndex((b) => b.time === B + 60);
  window.KR.api.setCursor(idx);
}, { B });
await page.waitForTimeout(150);
await switchPeriod(15);
await page.selectOption('#playResolutionSelect', '1');
await page.waitForFunction(() => window.KR.api.getResolution() === 1, { timeout: 15000 });
await page.waitForTimeout(350);
let st = await page.evaluate(({ B }) => {
  const vb = window.KR.api.viewBars();
  return {
    res: window.KR.api.getResolution(), cut: window.KR.state.replayCut, replay: window.KR.state.replayActive,
    last: vb[vb.length - 1], barTime: document.getElementById('barTime').textContent,
    period: window.KR.state.panes[0].period
  };
}, { B });
let exp = agg(2);
check('1M 到 B+1m 切 15M 并启用 1M 分辨率后, 15M 显示截至 B+1m 的合成 K 线',
  st.period === 15 && st.res === 1 && st.replay === true && st.cut === B + 120 &&
  st.last && st.last.time === B && st.last.open === exp.open && st.last.high === exp.high &&
  st.last.low === exp.low && st.last.close === exp.close && st.last.volume === exp.volume,
  JSON.stringify(st));
check('状态栏显示精确游标时间 B+1m', st.barTime.endsWith(fmtHM(B + 60)), st.barTime);

/* ============================================================ 2. 指标随 partial 尾 bar 更新 */
await page.evaluate(() => {
  const cb = document.getElementById('ind-ma5');
  cb.checked = true;
  cb.dispatchEvent(new Event('change', { bubbles: true }));
});
await page.waitForTimeout(120);
const indCheck = await page.evaluate(() => {
  const p = window.KR.state.panes[0];
  const vb = window.KR.api.viewBars();
  const i = vb.length - 1;
  let sum = 0;
  for (let k = i - 4; k <= i; k++) sum += vb[k].close;
  const arr = p.ind && p.ind.ma5;
  return { has: !!(arr && arr[i]), value: arr && arr[i] ? arr[i].value : null, expect: sum / 5, lastClose: vb[i].close };
});
check('指标按合成后的 viewBars 计算 (MA5 反映 partial 收盘)',
  indCheck.has && Math.abs(indCheck.value - indCheck.expect) < 1e-9, JSON.stringify(indCheck));

/* ============================================================ 3. 下一根按 1M 推进并更新同一根 15M */
await page.click('#btnNext');
await page.waitForTimeout(180);
st = await page.evaluate(() => {
  const vb = window.KR.api.viewBars();
  return { last: vb[vb.length - 1], cut: window.KR.state.replayCut, barTime: document.getElementById('barTime').textContent, view: vb.length };
});
exp = agg(3);
check('下一根推进到 B+2m: 同一根 15M 继续由 3 根 M1 合成',
  st.cut === B + 180 && st.last.time === B && st.last.open === exp.open &&
  st.last.high === exp.high && st.last.low === exp.low && st.last.close === exp.close &&
  st.last.volume === exp.volume && st.barTime.endsWith(fmtHM(B + 120)), JSON.stringify(st));

// 直接跳到 B+15m: 该 15M 完整收完, 使用原生 15M 数据
st = await page.evaluate(({ B }) => {
  window.KR.api.setReplayCut(B + 15 * 60);
  const vb = window.KR.api.viewBars();
  const p = window.KR.state.panes[0];
  return { last: vb[vb.length - 1], native: p.bars.find((b) => b.time === B), view: vb.length };
}, { B });
check('推进到 B+14m 截止边界后, 15M 桶 B 收完并与原生 15M 一致',
  st.last.time === B && st.last.open === st.native.open && st.last.high === st.native.high &&
  st.last.low === st.native.low && st.last.close === st.native.close && st.last.volume === st.native.volume,
  JSON.stringify(st));

await page.click('#btnNext');
await page.waitForTimeout(180);
st = await page.evaluate(() => {
  const vb = window.KR.api.viewBars();
  return { last: vb[vb.length - 1], cut: window.KR.state.replayCut, barTime: document.getElementById('barTime').textContent };
});
exp = aggAt(B + 15 * 60, 1);
check('再点下一根开始新的 15M 桶 B+15m (只含 1 根 M1)',
  st.cut === B + 16 * 60 && st.last.time === B + 15 * 60 &&
  st.last.open === exp.open && st.last.close === exp.close && st.last.volume === exp.volume &&
  st.barTime.endsWith(fmtHM(B + 15 * 60)), JSON.stringify(st));

/* ============================================================ 3. 周期切换保持精确截止点 */
const cutBefore = await page.evaluate(() => window.KR.state.replayCut);
await switchPeriod(1);
st = await page.evaluate(() => {
  const p = window.KR.state.panes[0];
  const vb = window.KR.api.viewBars();
  return { cut: window.KR.state.replayCut, last: vb[vb.length - 1], cursor: p.cursor };
});
check('显式模式下 15M -> M1 保持截止点与当前 M1 时间 B+15m',
  st.cut === cutBefore && st.last.time === B + 15 * 60, JSON.stringify(st));
await switchPeriod(15);
st = await page.evaluate(({ B }) => {
  const vb = window.KR.api.viewBars();
  const last = vb[vb.length - 1];
  return { cut: window.KR.state.replayCut, last, exp: null };
}, { B });
exp = aggAt(B + 15 * 60, 1);
check('切回 15M 仍显示同一 partial 桶 B+15m',
  st.cut === cutBefore && st.last.time === B + 15 * 60 && st.last.close === exp.close &&
  st.last.open === exp.open, JSON.stringify(st));

/* ============================================================ 4. 3M 分辨率 */
await page.selectOption('#playResolutionSelect', '3');
await page.waitForFunction(() => window.KR.api.getResolution() === 3, { timeout: 15000 });
await page.waitForTimeout(200);
st = await page.evaluate(({ B }) => {
  window.KR.api.setReplayCut(B + 180);
  const vb = window.KR.api.viewBars();
  return { last: vb[vb.length - 1], barTime: document.getElementById('barTime').textContent, cut: window.KR.state.replayCut };
}, { B });
exp = agg(3);
check('3M 分辨率: 截止 B+3m 时 15M partial 合成前 3 根 M1',
  st.last.time === B && st.last.open === exp.open && st.last.high === exp.high &&
  st.last.low === exp.low && st.last.close === exp.close && st.last.volume === exp.volume,
  JSON.stringify(st));
await page.click('#btnNext');
await page.waitForTimeout(180);
st = await page.evaluate(() => {
  const vb = window.KR.api.viewBars();
  return { last: vb[vb.length - 1], cut: window.KR.state.replayCut };
});
exp = agg(6);
check('3M 分辨率下一根推进 3 分钟并更新 15M partial (前 6 根 M1)',
  st.cut === B + 360 && st.last.time === B && st.last.close === exp.close &&
  st.last.high === exp.high && st.last.low === exp.low && st.last.volume === exp.volume,
  JSON.stringify(st));

/* ============================================================ 5. 更粗分辨率 + 1M 图表 */
await switchPeriod(1);
await page.selectOption('#playResolutionSelect', '15');
await page.waitForFunction(() => window.KR.api.getResolution() === 15, { timeout: 15000 });
await page.waitForTimeout(200);
await page.evaluate(({ B }) => { window.KR.api.setReplayCut(B + 15 * 60); }, { B });
await page.waitForTimeout(100);
st = await page.evaluate(({ B }) => {
  const vb = window.KR.api.viewBars();
  const last = vb[vb.length - 1];
  return { last, cut: window.KR.state.replayCut };
}, { B });
check('1M 图表 + 15M 分辨率: 一步揭示 B..B+14m 共 15 根 M1',
  st.cut === B + 15 * 60 && st.last.time === B + 14 * 60 && st.last.close === m1.get(B + 14 * 60).close,
  JSON.stringify(st.last));

/* ============================================================ 6. 分辨率持久化与最新视图 */
await page.selectOption('#playResolutionSelect', '1');
await page.waitForFunction(() => window.KR.api.getResolution() === 1, { timeout: 15000 });
await page.waitForTimeout(200);
await switchPeriod(15);
const savedRes = await page.evaluate(() => localStorage.getItem('kline-replay:play-resolution'));
check('分辨率选择写入 localStorage', savedRes === '1', savedRes);
await page.evaluate(({ B }) => { window.KR.api.setReplayCut(B + 120); }, { B });
await page.waitForTimeout(150);
const cutSaved = await page.evaluate(() => window.KR.state.replayCut);
await page.click('#btnShowAll');
await page.waitForTimeout(250);
st = await page.evaluate(() => ({
  active: window.KR.state.replayActive,
  view: window.KR.api.viewBars().length,
  total: window.KR.state.panes[0].bars.length
}));
check('显示全部回到最新完整视图', st.active === false && st.view === st.total, JSON.stringify(st));
await page.click('#btnPrev');
await page.waitForTimeout(250);
st = await page.evaluate(() => ({ active: window.KR.state.replayActive, cut: window.KR.state.replayCut }));
check('最新视图点上一根进入显式回放', st.active === true && st.cut > 0, JSON.stringify(st));
await page.evaluate(({ cut }) => window.KR.api.setReplayCut(cut), { cut: cutSaved });
await page.waitForTimeout(200);
await page.waitForTimeout(600); // 等位置存档
await page.reload({ waitUntil: 'networkidle' });
await bootWait();
await page.waitForTimeout(700);
st = await page.evaluate(() => {
  const vb = window.KR.api.viewBars();
  return {
    res: window.KR.api.getResolution(), replay: window.KR.state.replayActive,
    cut: window.KR.state.replayCut, period: window.KR.state.panes[0].period,
    last: vb[vb.length - 1]
  };
});
exp = agg(2);
check('刷新后恢复分辨率、15M 周期和精确 partial 位置',
  st.res === 1 && st.replay === true && st.cut === cutSaved && st.period === 15 &&
  st.last && st.last.time === B && st.last.close === exp.close, JSON.stringify(st));

/* ============================================================ 7. 多窗格共享截止点 */
await page.evaluate(() => window.KR.api.setLayout(2));
await page.waitForFunction(() => window.KR.state.panes.length === 2 && window.KR.state.panes.every((p) => p.bars.length > 0), { timeout: 20000 });
await page.waitForTimeout(500);
async function activatePane(idx) {
  await page.evaluate((idx) => {
    const host = document.querySelectorAll('.pane')[idx].querySelector('.chart-host');
    host.dispatchEvent(new MouseEvent('mousedown', { bubbles: true, clientX: 300, clientY: 300 }));
  }, idx);
  await page.waitForFunction((idx) => window.KR.state.activeIndex === idx, idx, { timeout: 5000 });
  await page.waitForTimeout(120);
}
await activatePane(0);
await switchPeriod(1, 0);
await activatePane(1);
await switchPeriod(15, 1);
st = await page.evaluate(({ B }) => {
  const panes = window.KR.state.panes;
  const vb1 = panes[1].viewBars || panes[1].bars;
  const vb0 = panes[0].viewBars || panes[0].bars;
  const l1 = vb1[vb1.length - 1];
  const l0 = vb0[vb0.length - 1];
  return {
    periods: panes.map((p) => p.period), cut: window.KR.state.replayCut,
    last0: l0, last1: l1, active: window.KR.state.activeIndex
  };
}, { B });
check('双窗格共享截止点: 15M 窗格当前 bar 属于 B 的 15M 桶且 M1 窗格同步到截止点',
  st.periods.includes(15) && st.periods.includes(1) && st.cut === cutSaved &&
  st.last1.time === B && st.last1.close === exp.close && st.last0.time === B + 60,
  JSON.stringify(st));
await page.click('#btnNext');
await page.waitForTimeout(250);
st = await page.evaluate(({ B }) => {
  const panes = window.KR.state.panes;
  const p1 = panes.find((p) => p.period === 15);
  const p0 = panes.find((p) => p.period === 1);
  const vb1 = p1.viewBars || p1.bars;
  const vb0 = p0.viewBars || p0.bars;
  return { cut: window.KR.state.replayCut, last1: vb1[vb1.length - 1], last0: vb0[vb0.length - 1] };
}, { B });
exp = agg(3);
check('多窗格同步推进 1M: 15M partial 与 M1 尾根同时更新',
  st.cut === B + 180 && st.last1.time === B && st.last1.close === exp.close &&
  st.last0.time === B + 120, JSON.stringify(st));
await page.evaluate(() => window.KR.api.setLayout(1));
await page.waitForTimeout(500);
await switchPeriod(15);

/* ============================================================ 8. 交易按 M1 顺序结算 */
await page.evaluate(({ B }) => { window.KR.api.setReplayCut(B + 120); }, { B });
await page.waitForTimeout(200);
await page.evaluate(() => window.KR.api.cancelAllOrders && window.KR.api.cancelAllOrders());
let tr = await page.evaluate(() => {
  window.KR.api.open(1, 'verify21 入场');
  const p = window.KR.state.panes[0];
  const pos = p.book.activePosition();
  if (!pos) return { err: 'open failed' };
  window.KR.api.setLevel(pos.id, 'sl', pos.entryPrice - 0.5, pos.lots, 'verify21 止损');
  return { pos: { id: pos.id, entryTime: pos.entryTime, entryPrice: pos.entryPrice } };
});
exp = agg(2);
check('显式模式开仓时间/价格取当前已揭示的 M1 尾根',
  tr.pos && tr.pos.entryTime === B + 60 && tr.pos.entryPrice === exp.close,
  JSON.stringify(tr));
await page.waitForTimeout(150);
const posPaint = await page.evaluate(({ id }) => {
  const p = window.KR.state.panes[0];
  return {
    entry: !!(p.book._entries && p.book._entries[id]),
    btns: !!(p.book._btns && p.book._btns[id])
  };
}, { id: tr.pos.id });
check('partial 桶内刚开的持仓成本线与标签已绘制', posPaint.entry && posPaint.btns, JSON.stringify(posPaint));
await page.click('#btnNext');
await page.waitForTimeout(250);
tr = await page.evaluate(() => {
  const b = window.KR.book;
  return { positions: b.positions.length, trades: b.trades.map((t) => ({ entryTime: t.entryTime, exitTime: t.exitTime, entryPrice: t.entryPrice, exitPrice: t.exitPrice, reason: t.reason })) };
});
const nextM1 = m1.get(B + 120);
const slPrice = exp.close - 0.5;
const hit = nextM1 && nextM1.low <= slPrice;
if (hit) {
  check('止损用新揭示的单根 M1 低点触发, 平仓时间为 M1 时间且价格等于止损价',
    tr.positions === 0 && tr.trades.length === 1 && tr.trades[0].exitTime === B + 120 &&
    tr.trades[0].exitPrice === slPrice && tr.trades[0].reason === '止损', JSON.stringify(tr));
} else {
  check('未触及止损时持仓保留且浮动盈亏随 M1 更新', tr.positions === 1,
    JSON.stringify({ tr, low: nextM1 && nextM1.low }));
}


// 显式模式下点击成交记录应回到成交时间附近, 而不是把 K 线下标当分辨率步数
const tradeClick = await page.evaluate(() => {
  const item = document.querySelector('#tradeList .trade-item');
  if (!item) return { has: false };
  item.click();
  return { has: true };
});
await page.waitForTimeout(200);
st = await page.evaluate(() => ({ active: window.KR.state.replayActive, cut: window.KR.state.replayCut }));
check('显式模式点击成交记录: 正确跳到该成交时间附近',
  tradeClick.has && st.active && st.cut === B + 120, JSON.stringify({ tradeClick, st }));

/* ============================================================ 9. PR-Agent 复位回归: 挂单/日期跳转/粗分辨率/最新视图 */
// 重开干净的一本账, 仍处于 15M + 1M 分辨率
await page.evaluate(() => { try { window.KR.state.panes[0].book.restore(null); } catch (e) {} });
await page.evaluate(({ B }) => window.KR.api.setReplayCut(B + 120), { B });
await page.waitForTimeout(150);
const closeAtB60 = m1.get(B + 60).close;
let minLow = Infinity, minK = -1;
for (let k = 2; k <= 14; k++) {
  const bar = m1.get(B + k * 60);
  if (bar && bar.low < minLow) { minLow = bar.low; minK = k; }
}
if (minLow < closeAtB60) {
  const orderRes = await page.evaluate(({ price }) => {
    const o = window.KR.api.placeOrder('buy_limit', price, 'verify21 挂单');
    return { count: window.KR.state.panes[0].book.orders.length, o: o && { id: o.id, createdTime: o.createdTime } };
  }, { price: minLow });
  await page.click('#btnPrev');           // 回退到 B+1m 截止点 (只剩 M1 B)
  await page.waitForTimeout(120);
  await page.click('#btnNext');           // 重新揭示创建挂单的那根 M1, 不应成交
  await page.waitForTimeout(120);
  let ord = await page.evaluate(() => ({ orders: window.KR.state.panes[0].book.orders.length, positions: window.KR.state.panes[0].book.positions.length }));
  check('回退后重放挂单创建当根: 不错误成交',
    orderRes.count === 1 && ord.orders === 1 && ord.positions === 0, JSON.stringify({ orderRes, ord }));
  for (let k = 2; k <= minK; k++) {
    await page.click('#btnNext');
    await page.waitForTimeout(80);
  }
  ord = await page.evaluate(() => ({ orders: window.KR.state.panes[0].book.orders.length, positions: window.KR.state.panes[0].book.positions.length }));
  check('挂单在后续触及价格的 M1 根成交', ord.orders === 0 && ord.positions === 1, JSON.stringify({ minK, minLow, ord }));
} else {
  check('挂单创建当根保护用例数据条件不足', true, 'skip');
}

// 日期向前跳转需要按跳过的 M1 逐根结算止损
const jumpData = await page.evaluate(async () => {
  const base = (await (await fetch('/api/bars?server=' + encodeURIComponent(window.KR.state.serverId) +
    '&symbol=' + encodeURIComponent(window.KR.state.symbol) + '&period=1')).json()).bars;
  const m15 = (await (await fetch('/api/bars?server=' + encodeURIComponent(window.KR.state.serverId) +
    '&symbol=' + encodeURIComponent(window.KR.state.symbol) + '&period=15')).json()).bars;
  const dayOf = (t) => new Date(t * 1000).toISOString().slice(0, 10);
  function dayStart(d) { return Math.floor(new Date(d + 'T00:00:00Z').getTime() / 1000); }
  const days = [...new Set(base.map((b) => dayOf(b[0])))];
  for (let di = days.length - 2; di >= 0; di--) {
    const D = days[di], D2 = days[di + 1];
    const d0 = dayStart(D), d1 = dayStart(D2);
    if (d1 - d0 !== 86400) continue;
    const target = m15.find((b) => b[0] >= d1);
    if (!target) continue;
    const barsBefore = base.filter((b) => b[0] >= d0 + 3600 && b[0] < d1 - 3600);
    for (let j = barsBefore.length - 1; j >= Math.max(0, barsBefore.length - 60); j--) {
      const t0 = barsBefore[j][0], close = barsBefore[j][4];
      let low = Infinity, lowTime = 0;
      for (const b of base) {
        if (b[0] <= t0) continue;
        if (b[0] > target[0]) break;
        if (b[4] < low) { low = b[4]; lowTime = b[0]; }
      }
      if (low < close - 0.05) {
        return { D2, t0, close, sl: low, lowTime, target: target[0], cut: target[0] + 60 };
      }
    }
  }
  return null;
});
if (jumpData) {
  await page.evaluate(() => { try { window.KR.state.panes[0].book.restore(null); } catch (e) {} });
  await page.evaluate(({ t0 }) => window.KR.api.setReplayCut(t0 + 60), { t0: jumpData.t0 });
  await page.waitForTimeout(150);
  await page.evaluate(({ sl }) => {
    window.KR.api.open(1, 'verify21 日期跳转入场');
    const b = window.KR.state.panes[0].book;
    const pos = b.activePosition();
    if (pos) window.KR.api.setLevel(pos.id, 'sl', sl, pos.lots, 'verify21 跳转止损');
  }, { sl: jumpData.sl });
  await page.waitForTimeout(120);
  await page.fill('#jumpDate', jumpData.D2);
  await page.click('#btnJump');
  await page.waitForTimeout(300);
  const tr = await page.evaluate(() => {
    const b = window.KR.state.panes[0].book;
    return { positions: b.positions.length, trades: b.trades.map((t) => ({ exitTime: t.exitTime, exitPrice: t.exitPrice, reason: t.reason })), cut: window.KR.state.replayCut };
  });
  check('显式模式日期向前跳转: 跳过的 M1 区间补结算止损',
    tr.positions === 0 && tr.trades.length === 1 && tr.trades[0].exitTime === jumpData.lowTime &&
    tr.trades[0].exitPrice === jumpData.sl && tr.trades[0].reason === '止损' && tr.cut === jumpData.cut,
    JSON.stringify({ jumpData, tr }));
} else {
  check('日期跳转结算用例数据条件不足', true, 'skip');
}

// 粗分辨率 + 细图表: 切回跟随图表不跳回桶起点; 进度条范围不包含基础源之前的历史
await page.evaluate(() => { try { window.KR.state.panes[0].book.restore(null); } catch (e) {} });
await switchPeriod(1);
await page.selectOption('#playResolutionSelect', '15');
await page.waitForFunction(() => window.KR.api.getResolution() === 15, { timeout: 15000 });
await page.waitForTimeout(200);
await page.evaluate(({ B }) => window.KR.api.setReplayCut(B + 15 * 60), { B });
await page.waitForTimeout(150);
let coarse = await page.evaluate(({ B }) => {
  const vb = window.KR.api.viewBars();
  return { last: vb[vb.length - 1].time, cut: window.KR.state.replayCut };
}, { B });
const expectedLastRevealed = B + 14 * 60;
check('1M 图表 + 15M 分辨率: 已揭示到 B+14m',
  coarse.cut === B + 15 * 60 && coarse.last === expectedLastRevealed, JSON.stringify(coarse));
await page.selectOption('#playResolutionSelect', 'auto');
await page.waitForTimeout(300);
coarse = await page.evaluate(() => {
  const p = window.KR.state.panes[0];
  return { period: p.period, cursor: p.cursor, last: p.bars[p.cursor] ? p.bars[p.cursor].time : null, time: document.getElementById('barTime').textContent };
});
check('从粗分辨率切回跟随图表: 游标落在最后已揭示的 M1 而非桶起点',
  coarse.period === 1 && coarse.last === expectedLastRevealed, JSON.stringify(coarse));

await page.selectOption('#playResolutionSelect', '1');
await page.waitForFunction(() => window.KR.api.getResolution() === 1, { timeout: 15000 });
await page.waitForTimeout(200);
await page.evaluate(() => { document.dispatchEvent(new KeyboardEvent('keydown', { key: 'Home', bubbles: true })); });
await page.waitForTimeout(250);
const boundsCheck = await page.evaluate(async () => {
  const base = (await (await fetch('/api/bars?server=' + encodeURIComponent(window.KR.state.serverId) +
    '&symbol=' + encodeURIComponent(window.KR.state.symbol) + '&period=1')).json()).bars;
  const m = /^([\d,]+)\s*\/\s*([\d,]+)/.exec(document.getElementById('barPos').textContent) || [];
  const expected = Math.ceil(((base[base.length - 1][0] + 60) - (base[0][0] + 60)) / 60) + 1;
  return {
    pos: document.getElementById('barPos').textContent,
    total: m[2] ? parseInt(m[2].replace(/,/g, ''), 10) : null,
    baseFirst: base[0][0], baseLen: base.length, expected
  };
});
check('显式回放范围以基础源覆盖区间为准, 不包含基础源之前的历史步',
  boundsCheck.total != null && Math.abs(boundsCheck.total - boundsCheck.expected) <= 1,
  JSON.stringify(boundsCheck));

// 最新完整视图开仓: 市场时间取基础源最后已揭示 K 线, 并记录 basisPeriod
await switchPeriod(15);
await page.evaluate(() => { try { window.KR.state.panes[0].book.restore(null); } catch (e) {} });
await page.click('#btnShowAll');
await page.waitForTimeout(250);
const latestOpen = await page.evaluate(async () => {
  const base = (await (await fetch('/api/bars?server=' + encodeURIComponent(window.KR.state.serverId) +
    '&symbol=' + encodeURIComponent(window.KR.state.symbol) + '&period=1')).json()).bars;
  window.KR.api.open(1, 'verify21 最新视图');
  const p = window.KR.state.panes[0];
  const pos = p.book.activePosition();
  const nativeLast = p.bars[p.bars.length - 1];
  const exLast = base[base.length - 1][0];
  const expectTime = (exLast > nativeLast.time && exLast < nativeLast.time + p.period * 60) ? exLast : nativeLast.time;
  return {
    entryTime: pos && pos.entryTime, entryPrice: pos && pos.entryPrice,
    basisPeriod: pos && pos.basisPeriod, expectTime, nativeLastTime: nativeLast.time,
    nativeLastClose: nativeLast.close, exLast
  };
});
check('最新视图开仓: entryTime 使用基础源最后 K 线时间且标记 basisPeriod',
  latestOpen.entryTime === latestOpen.expectTime && latestOpen.basisPeriod === 1 &&
  latestOpen.entryPrice === latestOpen.nativeLastClose, JSON.stringify(latestOpen));

// 15M 图表 + 1M 分辨率 partial 状态切回跟随图表: 不能显示完整 16:00 原生 K 线泄露未来
await page.evaluate(() => { try { window.KR.state.panes[0].book.restore(null); } catch (e) {} });
await switchPeriod(15);
await page.selectOption('#playResolutionSelect', '1');
await page.waitForFunction(() => window.KR.api.getResolution() === 1, { timeout: 15000 });
await page.waitForTimeout(200);
await page.evaluate(({ B }) => window.KR.api.setReplayCut(B + 120), { B });
await page.waitForTimeout(150);
await page.selectOption('#playResolutionSelect', 'auto');
await page.waitForTimeout(300);
const backAuto = await page.evaluate(() => {
  const p = window.KR.state.panes[0];
  const last = p.bars[p.cursor];
  return { period: p.period, lastTime: last ? last.time : null, lastEnd: last ? last.time + p.period * 60 : null };
});
const expectAutoBar = await page.evaluate(({ B }) => {
  const p = window.KR.state.panes[0];
  let ans = null;
  for (const b of p.bars) { if (b.time + p.period * 60 <= B + 120) ans = b.time; else break; }
  return ans;
}, { B });
check('15M 图表 partial 状态切回跟随图表: 停在已完整收完的原生 K 线, 不泄露桶内未来',
  backAuto.period === 15 && backAuto.lastTime === expectAutoBar &&
  backAuto.lastEnd <= B + 120, JSON.stringify({ backAuto, expectAutoBar }));

// MACD 增量更新 warm-up 区间与全量一致
await switchPeriod(1);
await page.selectOption('#playResolutionSelect', '1');
await page.waitForFunction(() => window.KR.api.getResolution() === 1, { timeout: 15000 });
await page.waitForTimeout(200);
await page.evaluate(() => {
  const r = document.querySelector('input[name="sub"][value="macd"]');
  r.checked = true;
  r.dispatchEvent(new Event('change', { bubbles: true }));
});
await page.waitForTimeout(150);
await page.evaluate(() => { document.dispatchEvent(new KeyboardEvent('keydown', { key: 'Home', bubbles: true })); });
await page.waitForTimeout(200);
await page.evaluate(() => {
  for (let i = 0; i < 40; i++) document.getElementById('btnNext').click();
});
await page.waitForTimeout(150);
const macdParity = await page.evaluate(() => {
  const p = window.KR.state.panes[0];
  const vb = window.KR.api.viewBars();
  const ref = window.Indicators.macd(vb, 12, 26, 9);
  function cmp(a, b) {
    let bad = 0, max = 0;
    for (let i = 0; i < vb.length; i++) {
      const av = a && a[i] ? a[i].value : null;
      const bv = b && b[i] ? b[i].value : null;
      if (av === null && bv === null) continue;
      if (av === null || bv === null) { bad++; continue; }
      const d = Math.abs(av - bv); if (d > max) max = d; if (d > 1e-7) bad++;
    }
    return { bad, max };
  }
  return {
    len: vb.length,
    macd: cmp(p.ind.macd && p.ind.macd.macd, ref.macd),
    signal: cmp(p.ind.macd && p.ind.macd.signal, ref.signal),
    hist: cmp(p.ind.macd && p.ind.macd.hist, ref.hist)
  };
});
check('MACD 增量更新在 warm-up 区间与全量计算一致',
  macdParity.len >= 40 && macdParity.macd.bad === 0 && macdParity.signal.bad === 0 &&
  macdParity.hist.bad === 0, JSON.stringify(macdParity));

// 统计 K 线基准换算: 自动模式 15M 成交(basisPeriod=15)在 M1 基础源上计算时跳过入场桶内行情
const basisShift = await page.evaluate(() => {
  const B0 = 1000000;
  const bars = [
    { time: B0, open: 1, high: 200, low: 1, close: 1 },
    { time: B0 + 840, open: 1, high: 200, low: 1, close: 1 },
    { time: B0 + 900, open: 8, high: 10, low: 8, close: 9 },
    { time: B0 + 960, open: 9, high: 12, low: 9, close: 10 },
    { time: B0 + 1500, open: 9, high: 11, low: 7, close: 9 },
    { time: B0 + 1860, open: 9, high: 10, low: 9, close: 9 }
  ];
  const autoTrade = {
    no: 1, dir: 1, lots: 1, contract: 1,
    entryTime: B0, exitTime: B0 + 1020, entryPrice: 9, exitPrice: 9, pnl: 0, basisPeriod: 15
  };
  const ex = window.TradeStats.enrichTrades([autoTrade], { bars, basePeriod: 1, defaultBasisPeriod: 15 });
  const s = window.TradeStats.compute([autoTrade], {
    bars, basePeriod: 1, defaultBasisPeriod: 15,
    positions: [{ dir: 1, lots: 1, contract: 1, entryTime: B0 + 900, entryPrice: 8, basisPeriod: 1 }],
    cursorTime: B0 + 1500
  });
  return { mfe: ex[0] && ex[0].mfe, mae: ex[0] && ex[0].mae, mtm: !!(s && s.mtm) };
});
check('统计按成交来源周期换算时间基准: 自动 15M 成交在 M1 源上跳过入场桶且混合浮动曲线可用',
  basisShift.mfe === 3 && basisShift.mae === 2 && basisShift.mtm, JSON.stringify(basisShift));

console.log('通过:');
ok.forEach((x) => console.log('  ✓ ' + x));
if (bad.length) {
  console.log('失败:');
  bad.forEach((x) => console.log('  ✗ ' + x));
}
console.log('控制台错误:', errors.length ? errors.join(' | ') : '(无)');
await browser.close();
process.exitCode = bad.length || errors.length ? 1 : 0;
