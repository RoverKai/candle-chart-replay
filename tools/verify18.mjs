import { chromium } from 'playwright';

/* 回测统计验证:
   - TradeStats.compute 指标口径 / 边界 / 排序 / 分组 / 权益曲线
   - TradeBook.stats 旧字段兼容
   - 统计弹窗: 摘要/指标/曲线/表格、起始资金持久化、tooltip、
     实时刷新、空状态、转义、关闭方式、快捷键屏蔽 */

const BASE = process.env.BASE || 'http://127.0.0.1:8766/';
const browser = await chromium.launch({ channel: process.env.CHANNEL || 'msedge' });
const page = await browser.newPage({ viewport: { width: 1680, height: 950 } });
const errors = [];
page.on('console', (m) => { if (m.type() === 'error') errors.push(m.text()); });
page.on('pageerror', (e) => errors.push('pageerror: ' + e.message));

const ok = [], bad = [];
const check = (name, cond, extra = '') => (cond ? ok : bad).push(`${name}${extra ? ' :: ' + extra : ''}`);
const near = (a, b, tol = 1e-6) => typeof a === 'number' && Math.abs(a - b) <= tol;
const norm = (s) => String(s || '').replace(/\s+/g, ' ').trim();

await page.goto(BASE, { waitUntil: 'networkidle' });
await page.evaluate(() => { try { localStorage.clear(); } catch (e) { } });
await page.reload({ waitUntil: 'networkidle' });
await page.waitForFunction(() => window.KR && window.KR.state.bars.length > 0, { timeout: 20000 });
await page.waitForTimeout(700);

/* ============================================================ 1. 纯计算 */

// 故意乱序传入, 验证按 exitTime 排序
const fixture = [
  { id: 't4', no: 4, dir: -1, entryTime: 1300, entryPrice: 2000, entryReason: '反弹做空', exitTime: 1700, exitPrice: 1992, lots: 0.1, contract: 100, sl: null, tp: null, slReason: null, tpReason: null, reason: '止盈', exitReason: '目标达到', pnl: 80 },
  { id: 't8', no: 8, dir: -1, entryTime: 2250, entryPrice: 2000, entryReason: '二次做空', exitTime: 2300, exitPrice: 2001, lots: 0.1, contract: 100, sl: null, tp: null, slReason: null, tpReason: null, reason: '手动平仓', exitReason: '不对就跑', pnl: -10 },
  { id: 't1', no: 1, dir: 1, entryTime: 1000, entryPrice: 2000, entryReason: '突破做多', exitTime: 1100, exitPrice: 2010, lots: 0.1, contract: 100, sl: null, tp: null, slReason: null, tpReason: null, reason: '止盈', exitReason: '目标达到', pnl: 100 },
  { id: 't6', no: 6, dir: -1, entryTime: 1900, entryPrice: 2000, entryReason: '追空', exitTime: 2000, exitPrice: 2002, lots: 0.1, contract: 100, sl: null, tp: null, slReason: null, tpReason: null, reason: '手动平仓', exitReason: '认错', pnl: -20 },
  { id: 't3', no: 3, dir: -1, entryTime: 1200, entryPrice: 2000, entryReason: '试空', exitTime: 1300, exitPrice: 2000, lots: 0.1, contract: 100, sl: null, tp: null, slReason: null, tpReason: null, reason: '手动平仓', exitReason: '保本离场', pnl: 0 },
  { id: 't5', no: 5, dir: 1, entryTime: 1700, entryPrice: 2000, entryReason: '回踩做多', exitTime: 1900, exitPrice: 1997, lots: 0.1, contract: 100, sl: null, tp: null, slReason: null, tpReason: null, reason: '止损', exitReason: '跌破支撑', pnl: -30 },
  { id: 't7', no: 7, dir: 1, entryTime: 2100, entryPrice: 2000, entryReason: '再次做多', exitTime: 2200, exitPrice: 2006, lots: 0.1, contract: 100, sl: null, tp: null, slReason: null, tpReason: null, reason: '止盈', exitReason: '目标达到', pnl: 60 },
  { id: 't2', no: 2, dir: 1, entryTime: 1100, entryPrice: 2000, entryReason: '加仓做多', exitTime: 1200, exitPrice: 1996, lots: 0.1, contract: 100, sl: null, tp: null, slReason: null, tpReason: null, reason: '止损', exitReason: '止损触发', pnl: -40 }
];

const s = await page.evaluate((trades) => window.TradeStats.compute(trades, { capital: 1000, openCount: 2 }), fixture);

check('统计：count/wins/losses/breakEven', s.count === 8 && s.wins === 3 && s.losses === 4 && s.breakEven === 1,
  JSON.stringify({ count: s.count, wins: s.wins, losses: s.losses, be: s.breakEven }));
check('统计：胜率 = wins/count（含保本分母）', near(s.winRate, 37.5), String(s.winRate));
check('统计：净盈亏/毛利/毛损', near(s.total, 140) && near(s.grossProfit, 240) && near(s.grossLoss, 100),
  JSON.stringify({ total: s.total, gp: s.grossProfit, gl: s.grossLoss }));
check('统计：均笔/平均盈利/平均亏损', near(s.avg, 17.5) && near(s.avgWin, 80) && near(s.avgLoss, 25),
  JSON.stringify({ avg: s.avg, avgWin: s.avgWin, avgLoss: s.avgLoss }));
check('统计：盈亏比=均盈/均亏', near(s.payoffRatio, 3.2), String(s.payoffRatio));
check('统计：利润因子=毛利/毛损', near(s.profitFactor, 2.4), String(s.profitFactor));
check('统计：最好/最差单笔', near(s.best, 100) && near(s.worst, -40), JSON.stringify({ best: s.best, worst: s.worst }));
check('统计：单笔盈亏总体标准差', near(s.stdDev, Math.sqrt(2568.75)), String(s.stdDev));
check('统计：最大回撤', near(s.maxDD, 50), String(s.maxDD));
check('统计：最大回撤% 基于资金+峰值', near(s.maxDDPct, 50 / 1140 * 100), String(s.maxDDPct));
check('统计：收益率', near(s.returnPct, 14), String(s.returnPct));
check('统计：收益回撤比', near(s.recoveryFactor, 2.8), String(s.recoveryFactor));
check('统计：连赢/连亏与最大连续金额',
  s.maxWinStreak === 1 && s.maxLossStreak === 2 &&
  near(s.maxWinStreakAmount, 100) && near(s.maxLossStreakAmount, 50) &&
  s.currentStreak.type === 'loss' && s.currentStreak.count === 1,
  JSON.stringify({ w: s.maxWinStreak, l: s.maxLossStreak, wa: s.maxWinStreakAmount, la: s.maxLossStreakAmount, cur: s.currentStreak }));
check('统计：持仓时长均值/最大', near(s.avgDurationSec, 143.75) && near(s.maxDurationSec, 400),
  JSON.stringify({ avg: s.avgDurationSec, max: s.maxDurationSec }));
check('统计：多单拆分', s.byDirection.long.count === 4 && s.byDirection.long.wins === 2 &&
  near(s.byDirection.long.total, 90) && near(s.byDirection.long.winRate, 50) &&
  near(s.byDirection.long.payoffRatio, 80 / 35) && near(s.byDirection.long.profitFactor, 160 / 70),
  JSON.stringify(s.byDirection.long));
check('统计：空单拆分', s.byDirection.short.count === 4 && s.byDirection.short.wins === 1 &&
  s.byDirection.short.breakEven === 1 && near(s.byDirection.short.total, 50) &&
  near(s.byDirection.short.winRate, 25) && near(s.byDirection.short.payoffRatio, 80 / 15) &&
  near(s.byDirection.short.profitFactor, 80 / 30), JSON.stringify(s.byDirection.short));
const reasons = s.byReason.map((g) => g.reason);
check('统计：平仓原因分组排序', JSON.stringify(reasons) === JSON.stringify(['手动平仓', '止盈', '止损']), JSON.stringify(reasons));
check('统计：平仓原因分组数值',
  s.byReason[0].count === 3 && near(s.byReason[0].total, -30) && s.byReason[0].winRate === 0 &&
  s.byReason[1].count === 3 && near(s.byReason[1].total, 240) && s.byReason[1].profitFactor === Infinity &&
  s.byReason[2].count === 2 && near(s.byReason[2].total, -70),
  JSON.stringify(s.byReason.map((g) => [g.reason, g.count, g.total])));
check('统计：权益曲线长度与起点', s.equity.length === 9 && s.equity[0].i === 0 &&
  s.equity[0].equity === 0 && s.equity[0].drawdown === 0, JSON.stringify(s.equity[0]));
check('统计：权益曲线点位与回撤',
  s.equity[1].i === 1 && s.equity[1].time === 1100 && near(s.equity[1].equity, 100) &&
  s.equity[2].time === 1200 && near(s.equity[2].drawdown, 40) &&
  s.equity[4].time === 1700 && near(s.equity[4].equity, 140) && near(s.equity[4].drawdown, 0) &&
  s.equity[6].time === 2000 && near(s.equity[6].drawdown, 50) &&
  s.equity[8].time === 2300 && near(s.equity[8].equity, 140) && near(s.equity[8].drawdown, 10),
  JSON.stringify(s.equity.map((p) => [p.i, p.time, p.equity, p.drawdown])));
check('统计：openCount/capital 透传', s.openCount === 2 && s.capital === 1000, JSON.stringify({ o: s.openCount, c: s.capital }));

/* ============================================================ 2. 边界 */

const edge = await page.evaluate(() => {
  const T = window.TradeStats;
  const base = { dir: 1, entryTime: 0, exitTime: 10, reason: '止盈' };
  return {
    empty: T.compute([], { capital: 10000, openCount: 2 }),
    nulls: T.compute(null, {}),
    allWins: T.compute([{ ...base, pnl: 10 }, { ...base, exitTime: 20, pnl: 20 }], { capital: 100 }),
    allLosses: T.compute([{ ...base, pnl: -10 }, { ...base, exitTime: 20, pnl: -20 }], { capital: 100 }),
    beOnly: T.compute([{ ...base, pnl: 0 }, { ...base, exitTime: 20, pnl: 0 }], { capital: 100 }),
    weird: T.compute([
      { pnl: 'oops', dir: 1, entryTime: 0, exitTime: 10, reason: null },
      { pnl: 5, dir: -1, entryTime: 0, exitTime: 20, reason: '   ' }
    ], { capital: 0 })
  };
});

check('边界：空记录', edge.empty.count === 0 && edge.empty.winRate === 0 && edge.empty.total === 0 &&
  edge.empty.profitFactor === 0 && edge.empty.payoffRatio === null && edge.empty.maxDD === 0 &&
  edge.empty.maxDDPct === 0 && edge.empty.returnPct === 0 && edge.empty.recoveryFactor === null &&
  edge.empty.stdDev === 0 && edge.empty.equity.length === 1 && edge.empty.byReason.length === 0 &&
  edge.empty.currentStreak.type === 'none', JSON.stringify({
    pf: edge.empty.profitFactor, payoff: edge.empty.payoffRatio, eq: edge.empty.equity.length
  }));
check('边界：null 输入不报错', edge.nulls.count === 0 && edge.nulls.equity.length === 1);
check('边界：全胜', edge.allWins.payoffRatio === Infinity && edge.allWins.profitFactor === Infinity &&
  edge.allWins.recoveryFactor === Infinity && edge.allWins.maxDD === 0 &&
  edge.allWins.winRate === 100 && edge.allWins.currentStreak.type === 'win' &&
  edge.allWins.currentStreak.count === 2 && edge.allWins.maxWinStreakAmount === 30,
  JSON.stringify({ pf: edge.allWins.profitFactor, rf: edge.allWins.recoveryFactor, cur: edge.allWins.currentStreak }));
check('边界：全亏', edge.allLosses.payoffRatio === 0 && edge.allLosses.profitFactor === 0 &&
  edge.allLosses.recoveryFactor === -1 && edge.allLosses.maxDD === 30 &&
  near(edge.allLosses.best, -10) && near(edge.allLosses.worst, -20) &&
  edge.allLosses.currentStreak.type === 'loss' && edge.allLosses.maxLossStreakAmount === 30,
  JSON.stringify({ dd: edge.allLosses.maxDD, best: edge.allLosses.best, worst: edge.allLosses.worst }));
check('边界：仅保本', edge.beOnly.breakEven === 2 && edge.beOnly.winRate === 0 &&
  edge.beOnly.payoffRatio === null && edge.beOnly.profitFactor === 0 &&
  edge.beOnly.recoveryFactor === null && edge.beOnly.currentStreak.type === 'none',
  JSON.stringify({ be: edge.beOnly.breakEven, cur: edge.beOnly.currentStreak }));
check('边界：非法 pnl 按保本 / 理由归未注明 / 非法资金不计算百分比',
  edge.weird.count === 2 && edge.weird.wins === 1 && edge.weird.breakEven === 1 &&
  near(edge.weird.total, 5) && edge.weird.byReason.length === 1 &&
  edge.weird.byReason[0].reason === '未注明' && edge.weird.maxDDPct === null &&
  edge.weird.returnPct === null && edge.weird.capital === null,
  JSON.stringify({ total: edge.weird.total, reason: edge.weird.byReason[0] && edge.weird.byReason[0].reason }));

/* ============================================================ 3. 注入夹具到交易面板 */

await page.evaluate((trades) => {
  const b = window.KR.book;
  b.clear();
  b.trades = trades.map((t) => ({ ...t }));
  b.onUpdate();
}, fixture);
await page.waitForTimeout(350);

if (await page.evaluate(() => document.getElementById('tradePanel').hidden)) {
  await page.click('#btnTradePanel');
  await page.waitForTimeout(250);
}

const legacy = await page.evaluate(() => {
  const b = window.KR.book;
  const a = b.stats();
  const c = b.stats({ capital: 1000 });
  const keys = ['count', 'wins', 'losses', 'longCount', 'shortCount', 'openCount',
    'winRate', 'total', 'profitFactor', 'avg', 'best', 'worst', 'maxDD'];
  return { a, c, keysOk: keys.every((k) => Object.prototype.hasOwnProperty.call(a, k)) };
});
check('兼容：book.stats() 保留全部旧字段', legacy.keysOk && legacy.a.count === 8 &&
  near(legacy.a.winRate, 37.5) && near(legacy.a.total, 140) &&
  near(legacy.a.profitFactor, 2.4) && near(legacy.a.maxDD, 50) &&
  near(legacy.a.payoffRatio, 3.2) && legacy.a.openCount === 0,
  JSON.stringify({ count: legacy.a.count, total: legacy.a.total, pf: legacy.a.profitFactor }));
check('兼容：book.stats({capital}) 返回百分比指标',
  near(legacy.c.returnPct, 14) && near(legacy.c.maxDDPct, 50 / 1140 * 100),
  JSON.stringify({ ret: legacy.c.returnPct, dd: legacy.c.maxDDPct }));

const blockText = norm(await page.textContent('#statsBlock'));
check('面板：紧凑统计包含详细统计入口与新标签',
  blockText.includes('详细统计') && blockText.includes('总盈亏') && blockText.includes('盈亏比') &&
  blockText.includes('利润因子') && blockText.includes('3.20') && blockText.includes('2.40') &&
  blockText.includes('最长连赢/连亏'), blockText);

/* ============================================================ 4. 打开弹窗与内容 */

await page.click('#btnOpenStats');
await page.waitForTimeout(250);
const dialogState = await page.evaluate(() => ({
  hidden: document.getElementById('statsDialog').hidden,
  scope: document.getElementById('statsScope').textContent,
  periodLabel: (document.querySelector('.periods button.active') || {}).textContent || '',
  symbol: window.KR.state.symbol,
  summary: document.getElementById('statsSummary') ? document.getElementById('statsSummary').textContent : '',
  note: document.getElementById('statsNote') ? document.getElementById('statsNote').textContent : '',
  body: document.getElementById('statsBody').textContent,
  hasEqPath: !!document.querySelector('#statsEquityChart #statsEquityPath'),
  eqD: (document.querySelector('#statsEquityPath') || {}).getAttribute ? document.querySelector('#statsEquityPath').getAttribute('d') : '',
  ddD: (document.querySelector('#statsDrawdownPath') || {}).getAttribute ? document.querySelector('#statsDrawdownPath').getAttribute('d') : '',
  empty: !!document.getElementById('statsEmpty')
}));
check('弹窗：点击详细统计打开', !dialogState.hidden && !dialogState.empty);
check('弹窗：范围标签含品种与周期',
  dialogState.scope.includes(dialogState.symbol) && dialogState.scope.includes(dialogState.periodLabel.trim()),
  dialogState.scope + ' / ' + dialogState.periodLabel);
check('弹窗：主摘要指标',
  dialogState.summary.includes('+140.00') && dialogState.summary.includes('1.4%') &&
  dialogState.summary.includes('37.5%') && dialogState.summary.includes('3.20') &&
  dialogState.summary.includes('2.40') && dialogState.summary.includes('-50.00') &&
  dialogState.summary.includes('0.5%'), norm(dialogState.summary));
const sumText = norm(dialogState.summary);
check('弹窗：说明含盈/亏/保本', sumText.includes('3 盈 / 4 亏 / 1 保本') && dialogState.note.includes('已平仓 8 笔'),
  norm(dialogState.note));
check('弹窗：曲线路径存在且非空', dialogState.hasEqPath && dialogState.eqD.startsWith('M') &&
  dialogState.eqD.includes('L') && dialogState.ddD.startsWith('M') && dialogState.ddD.endsWith('Z'),
  JSON.stringify({ eq: dialogState.eqD.slice(0, 40), dd: dialogState.ddD.slice(0, 40) }));
const bodyText = norm(dialogState.body);
check('弹窗：收益指标/风险/方向/原因区块',
  bodyText.includes('收益指标') && bodyText.includes('风险与连胜') &&
  bodyText.includes('方向表现') && bodyText.includes('平仓原因') &&
  bodyText.includes('单笔盈亏标准差') && bodyText.includes('50.68') &&
  bodyText.includes('收益回撤比') && bodyText.includes('2.80') &&
  bodyText.includes('最长连亏') && bodyText.includes('2 笔') &&
  bodyText.includes('最大连续亏损') && bodyText.includes('-50.00') &&
  bodyText.includes('平均持仓') && bodyText.includes('2 分 23 秒') &&
  bodyText.includes('最长持仓') && bodyText.includes('6 分 40 秒') &&
  bodyText.includes('止盈') && bodyText.includes('手动平仓') && bodyText.includes('止损') &&
  bodyText.includes('未注明') === false, bodyText.slice(0, 280));

// tooltip 悬停最右端对应最后一笔
const chartBox = await page.locator('#statsChartWrap').boundingBox();
await page.mouse.move(chartBox.x + chartBox.width * 0.98, chartBox.y + chartBox.height * 0.5);
await page.waitForTimeout(100);
const tip = await page.evaluate(() => ({
  hidden: document.getElementById('statsTip').hidden,
  text: document.getElementById('statsTip').textContent
}));
check('弹窗：曲线 tooltip 显示最后一笔', !tip.hidden && tip.text.includes('#8') &&
  tip.text.includes('-10.00') && tip.text.includes('+140.00') && tip.text.includes('回撤 -10.00'),
  JSON.stringify(tip));
await page.mouse.move(5, 5);
await page.waitForTimeout(80);
check('弹窗：移出曲线 tooltip 隐藏', await page.evaluate(() => document.getElementById('statsTip').hidden));

/* ============================================================ 5. 起始资金与持久化 */

await page.fill('#statsCapital', '2000');
await page.waitForTimeout(150);
let capState = await page.evaluate(() => ({
  summary: document.getElementById('statsSummary').textContent,
  stored: localStorage.getItem('kline-replay:stats-capital')
}));
check('弹窗：修改起始资金更新收益率/回撤%',
  capState.summary.includes('7.0%') && capState.summary.includes('2.3%') &&
  capState.stored === '2000', JSON.stringify({ stored: capState.stored, summary: norm(capState.summary) }));

// 非法起始资金在 change 时恢复, 不写入坏值
await page.fill('#statsCapital', '0');
await page.locator('#statsCapital').blur();
await page.waitForTimeout(120);
const capBad = await page.evaluate(() => ({
  value: document.getElementById('statsCapital').value,
  stored: localStorage.getItem('kline-replay:stats-capital')
}));
check('弹窗：非法起始资金回退且不持久化', capBad.value === '2000' && capBad.stored === '2000',
  JSON.stringify(capBad));

await page.waitForTimeout(400);   // 等交易存档防抖落盘
await page.reload({ waitUntil: 'networkidle' });
await page.waitForFunction(() => window.KR && window.KR.state.bars.length > 0, { timeout: 20000 });
await page.waitForTimeout(700);
const restoredCount = await page.evaluate(() => window.KR.book.trades.length);
if (await page.evaluate(() => document.getElementById('tradePanel').hidden)) {
  await page.click('#btnTradePanel');
  await page.waitForTimeout(200);
}
await page.click('#btnOpenStats');
await page.waitForTimeout(200);
const afterReload = await page.evaluate(() => ({
  cap: document.getElementById('statsCapital').value,
  summary: document.getElementById('statsSummary') ? document.getElementById('statsSummary').textContent : ''
}));
check('持久化：刷新后成交与起始资金恢复',
  restoredCount === 8 && afterReload.cap === '2000' && afterReload.summary.includes('7.0%'),
  JSON.stringify({ restoredCount, cap: afterReload.cap, sum: norm(afterReload.summary) }));

/* ============================================================ 6. 实时刷新 / 空状态 / 转义 */

await page.evaluate(() => {
  const b = window.KR.book;
  b.trades.push({ id: 't9', no: 9, dir: 1, entryTime: 2350, entryPrice: 2000, entryReason: '追多', exitTime: 2400, exitPrice: 2001, lots: 0.1, contract: 100, reason: '止盈', exitReason: '目标达到', pnl: 10 });
  b.onUpdate();
});
await page.waitForTimeout(150);
let live = await page.evaluate(() => ({
  note: document.getElementById('statsNote').textContent,
  summary: document.getElementById('statsSummary').textContent
}));
check('弹窗：book.onUpdate 实时刷新',
  live.note.includes('已平仓 9 笔') && live.summary.includes('+150.00'),
  JSON.stringify({ note: norm(live.note), sum: norm(live.summary).slice(0, 120) }));

await page.evaluate(() => {
  const b = window.KR.book;
  b.clear();
});
await page.waitForTimeout(150);
const emptyState = await page.evaluate(() => ({
  hidden: document.getElementById('statsDialog').hidden,
  empty: !!document.getElementById('statsEmpty'),
  summary: !!document.getElementById('statsSummary'),
  body: document.getElementById('statsBody').textContent,
  block: document.getElementById('statsBlock').textContent,
  hasBtn: !!document.getElementById('btnOpenStats')
}));
check('弹窗：清空后实时显示空状态且无 NaN/undefined',
  !emptyState.hidden && emptyState.empty && !emptyState.summary &&
  !/NaN|undefined/.test(emptyState.body) && emptyState.hasBtn &&
  emptyState.block.includes('还没有平仓记录'), JSON.stringify({ body: norm(emptyState.body) }));

// 转义测试: 注入带 HTML 的平仓原因
await page.evaluate(() => {
  const b = window.KR.book;
  b.trades = [{ id: 'tx', no: 1, dir: 1, entryTime: 1000, entryPrice: 2000, entryReason: '测试', exitTime: 1100, exitPrice: 2001, lots: 0.1, contract: 100, reason: '<img src=x onerror="window.__xss=1">', exitReason: '测试', pnl: 5 }];
  b.onUpdate();
});
await page.waitForTimeout(150);
const xss = await page.evaluate(() => ({
  xss: window.__xss,
  imgs: document.querySelectorAll('#statsBody img').length,
  html: document.getElementById('statsBody').innerHTML,
  text: document.getElementById('statsBody').textContent
}));
check('弹窗：动态文本已转义', !xss.xss && xss.imgs === 0 && !xss.html.includes('<img src=x') &&
  xss.text.includes('<img src=x'), JSON.stringify({ imgs: xss.imgs, xss: xss.xss }));

/* ============================================================ 7. 关闭方式 / 快捷键屏蔽 */

await page.click('#statsClose');
await page.waitForTimeout(100);
check('关闭：× 按钮', await page.evaluate(() => document.getElementById('statsDialog').hidden));

await page.evaluate(() => { document.getElementById('statsDialog').hidden = true; });
await page.click('#btnOpenStats');
await page.waitForTimeout(120);
await page.keyboard.press('Escape');
await page.waitForTimeout(120);
check('关闭：Esc', await page.evaluate(() => document.getElementById('statsDialog').hidden));

await page.click('#btnOpenStats');
await page.waitForTimeout(120);
await page.mouse.click(4, 4);
await page.waitForTimeout(120);
check('关闭：点击遮罩', await page.evaluate(() => document.getElementById('statsDialog').hidden));

// 弹窗打开时空格/方向键不应推进回放
await page.click('#btnOpenStats');
await page.waitForTimeout(120);
const beforeKey = await page.evaluate(() => ({
  cursor: window.KR.state.cursor,
  playing: !!window.KR.state.playing
}));
await page.keyboard.press('Space');
await page.keyboard.press('ArrowRight');
await page.waitForTimeout(250);
const afterKey = await page.evaluate(() => ({
  cursor: window.KR.state.cursor,
  playing: !!window.KR.state.playing
}));
check('快捷键：弹窗打开时不推进/播放回放',
  beforeKey.cursor === afterKey.cursor && !afterKey.playing,
  JSON.stringify({ before: beforeKey, after: afterKey }));
await page.keyboard.press('Escape');
await page.waitForTimeout(100);

console.log('通过:');
ok.forEach((x) => console.log('  ✓ ' + x));
if (bad.length) {
  console.log('失败:');
  bad.forEach((x) => console.log('  ✗ ' + x));
}
console.log('控制台错误:', errors.length ? errors.join(' | ') : '(无)');

await browser.close();
process.exitCode = bad.length || errors.length ? 1 : 0;
