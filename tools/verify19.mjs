import { chromium } from 'playwright';
import { readFile } from 'node:fs/promises';

/* 进阶统计验证:
   - R 倍数 / 初始风险、MAE/MFE、生命周期、回撤时间、集中度、分段滚动、
     时间/时长/标签拆分、风险调整指标、含浮盈曲线、Bootstrap/蒙特卡洛
   - 标签选择器、标签持久化/继承/展示、CSV 新列
   - 统计弹窗三个页签、图表已实现/含浮盈切换、缓存/刷新 */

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
await page.waitForTimeout(600);

/* ============================================================ 0. 夹具准备 */

const HOUR = 3600, DAY = 86400;
const BASE_T = Date.UTC(2024, 0, 1, 0, 0, 0) / 1000;   // 2024-01-01 周一 00:00 UTC
const baseTrade = { entryReason: '测试入场', exitReason: '测试平仓', sl: null, tp: null, slReason: null, tpReason: null };
const tradesA = [
  { ...baseTrade, id: 't4', no: 4, dir: 1, entryTime: BASE_T + DAY + 9 * HOUR, exitTime: BASE_T + DAY + 10 * HOUR, entryPrice: 100, exitPrice: 101.2, lots: 0.1, contract: 100, initialSl: 97, tags: ['突破', '区间'], reason: '止盈', pnl: 12 },
  { ...baseTrade, id: 't8', no: 7, dir: 1, entryTime: BASE_T + 4 * DAY + 23 * HOUR, exitTime: BASE_T + 4 * DAY + 23 * HOUR + 120, entryPrice: 100, exitPrice: 100, lots: 0.1, contract: 100, initialSl: 99, tags: ['追单'], reason: '手动平仓', pnl: 0 },
  { ...baseTrade, id: 't1', no: 1, dir: 1, entryTime: BASE_T + 9 * HOUR, exitTime: BASE_T + 9 * HOUR + 600, entryPrice: 100, exitPrice: 102, lots: 0.1, contract: 100, initialSl: 98, tags: ['突破', '趋势回踩'], reason: '止盈', pnl: 20 },
  { ...baseTrade, id: 't6', no: 5, dir: -1, entryTime: BASE_T + 2 * DAY + 15 * HOUR, exitTime: BASE_T + 2 * DAY + 15 * HOUR + 1800, entryPrice: 100, exitPrice: 98, lots: 0.1, contract: 100, initialSl: 102, tags: ['反转', '区间'], reason: '止盈', pnl: 20 },
  { ...baseTrade, id: 't3', no: 3, dir: 1, entryTime: BASE_T + 11 * HOUR, exitTime: BASE_T + 11 * HOUR + 300, entryPrice: 100, exitPrice: 100, lots: 0.1, contract: 100, initialSl: null, tags: [], reason: '手动平仓', pnl: 0 },
  { ...baseTrade, id: 't5', no: 4, dir: 1, entryTime: BASE_T + DAY + 9 * HOUR, exitTime: BASE_T + DAY + 11 * HOUR, entryPrice: 100, exitPrice: 99.4, lots: 0.1, contract: 100, initialSl: 97, tags: ['突破', '区间'], reason: '止损', pnl: -6 },
  { ...baseTrade, id: 't7', no: 6, dir: 1, entryTime: BASE_T + 3 * DAY + 9 * HOUR, exitTime: BASE_T + 3 * DAY + 9 * HOUR + 28800, entryPrice: 100, exitPrice: 99, lots: 0.1, contract: 100, initialSl: 98, tags: [], reason: '手动平仓', pnl: -10 },
  { ...baseTrade, id: 't2', no: 2, dir: -1, entryTime: BASE_T + 10 * HOUR, exitTime: BASE_T + 10 * HOUR + 1200, entryPrice: 100, exitPrice: 101, lots: 0.1, contract: 100, initialSl: 102, tags: ['反转'], reason: '止损', pnl: -10 }
];
const tradesASorted = tradesA.slice().sort((a, b) => a.exitTime - b.exitTime);

const barsB = [
  { time: 100, open: 100, high: 101, low: 99, close: 100 },
  { time: 110, open: 100, high: 103, low: 99.5, close: 102 },
  { time: 120, open: 102, high: 102, low: 98, close: 99 },
  { time: 130, open: 99, high: 101, low: 97, close: 98 },
  { time: 140, open: 98, high: 104, low: 99, close: 103 }
];
const tradesB = [
  { ...baseTrade, id: 'b3', no: 12, dir: 1, entryTime: 100, exitTime: 120, entryPrice: 100, exitPrice: 102, lots: 1, contract: 1, initialSl: 99, tags: [], reason: '止盈', pnl: 2 },
  { ...baseTrade, id: 'b1', no: 11, dir: 1, entryTime: 100, exitTime: 130, entryPrice: 100, exitPrice: 99, lots: 1, contract: 1, initialSl: 95, tags: ['A'], reason: '止损', pnl: -1 },
  { ...baseTrade, id: 'b2', no: 10, dir: -1, entryTime: 110, exitTime: 140, entryPrice: 102, exitPrice: 103, lots: 1, contract: 1, initialSl: 106, tags: [], reason: '止损', pnl: -1 }
];

const rollingTrades = Array.from({ length: 25 }, (_, i) => ({
  ...baseTrade, id: 'roll' + i, no: i + 1, dir: 1,
  entryTime: BASE_T + i * 600, exitTime: BASE_T + i * 600 + 60,
  entryPrice: 100, exitPrice: 100, lots: 0.1, contract: 100,
  initialSl: 99, tags: [], reason: '止盈', pnl: i + 1
}));

/* ============================================================ 1. 纯计算: R / 生命周期 / 回撤 / 集中度 / 时间 / 风险指标 */

const s = await page.evaluate((trades) => window.TradeStats.compute(trades, { capital: 1000, positions: [], bars: [] }), tradesA);

check('R：覆盖与汇总',
  s.r.count === 7 && near(s.r.coverage, 87.5) && near(s.r.sumR, 1.2) &&
  near(s.r.avgR, 1.2 / 7) && near(s.r.avgWinR, 0.8) && near(s.r.avgLossR, 0.4) &&
  near(s.r.payoffRatio, 2) && near(s.r.maxDDR, 0.5),
  JSON.stringify({ c: s.r.count, cov: s.r.coverage, sum: s.r.sumR, avg: s.r.avgR, p: s.r.payoffRatio, dd: s.r.maxDDR }));
check('R：分桶',
  JSON.stringify(s.r.buckets.map((b) => b.count)) === JSON.stringify([0, 3, 1, 3, 0, 0, 0]),
  JSON.stringify(s.r.buckets));
check('生命周期：合并分批平仓并重算统计',
  s.lifecycles.length === 7 && s.lifecycleSummary.count === 7 &&
  near(s.lifecycleSummary.winRate, 3 / 7 * 100) &&
  near(s.lifecycleSummary.total, 26) &&
  s.lifecycleSummary.r.count === 6 && near(s.lifecycleSummary.r.sumR, 1.1) &&
  near(s.lifecycles.filter((l) => l.no === 4)[0].rMultiple, 0.1) &&
  s.lifecycles.filter((l) => l.no === 4)[0].records === 2,
  JSON.stringify({ n: s.lifecycleSummary.count, wr: s.lifecycleSummary.winRate, r: s.lifecycleSummary.r }));

const sOpen = await page.evaluate(({ trades }) => window.TradeStats.compute(trades, {
  capital: 1000, positions: [{ no: 4, dir: 1, entryTime: 1, entryPrice: 100, lots: 0.1, contract: 100 }]
}), { trades: tradesA });
check('生命周期：未平仓持仓从已完成口径排除',
  sOpen.openLifecycleCount === 1 && sOpen.lifecycleSummary.count === 6 &&
  near(sOpen.lifecycleSummary.total, 20) && near(sOpen.lifecycleSummary.winRate, 2 / 6 * 100),
  JSON.stringify({ open: sOpen.openLifecycleCount, count: sOpen.lifecycleSummary.count, total: sOpen.lifecycleSummary.total }));

const dd = s.drawdownStats;
check('回撤时间结构：最大回撤 episode / 恢复 / 水下',
  dd.maxDDEpisode && near(dd.maxDDEpisode.drawdown, 10) &&
  dd.maxDDEpisode.durationTrades === 3 && near(dd.maxDDEpisode.durationSec, 89400) &&
  dd.maxDDEpisode.recoveryIdx === 4 &&
  dd.maxDDEpisode.troughTime != null && dd.maxDDEpisode.recoverySec != null &&
  near(dd.maxDDEpisode.recoverySec, dd.maxDDEpisode.endTime - dd.maxDDEpisode.troughTime) &&
  dd.maxDDEpisode.recoverySec < dd.maxDDEpisode.durationSec &&
  dd.longestUnderwater && near(dd.longestUnderwater.durationSec, 199920) &&
  dd.longestUnderwater.durationTrades === 2 && dd.longestUnderwater.recoveryIdx === null &&
  dd.longestUnderwater.recoverySec === null &&
  dd.underwater === true && near(dd.currentUnderwaterSec, 199920),
  JSON.stringify(dd));

const conc = s.concentration;
check('收益集中度',
  near(conc.top1Share, 20 / 52 * 100) && near(conc.top5Share, 100) &&
  near(conc.top10PctShare, 20 / 52 * 100) && conc.top10PctCount === 1 &&
  near(conc.netExcludingBest, 6) && near(conc.netExcludingTop3, -26) &&
  conc.profitableWithoutBest === true, JSON.stringify(conc));

check('按星期拆分（UTC，按开仓时间）',
  s.byWeekday.length === 7 && s.byWeekday[0].count === 3 && near(s.byWeekday[0].total, 10) &&
  s.byWeekday[1].count === 2 && near(s.byWeekday[1].total, 6) &&
  s.byWeekday[2].count === 1 && near(s.byWeekday[2].total, 20) &&
  s.byWeekday[3].count === 1 && near(s.byWeekday[3].total, -10) &&
  s.byWeekday[4].count === 1 && near(s.byWeekday[4].total, 0) &&
  s.byWeekday[5].count === 0 && s.byWeekday[6].count === 0,
  JSON.stringify(s.byWeekday.map((g) => [g.label, g.count, g.total])));
check('按小时拆分（UTC）',
  s.byHour.length === 24 && s.byHour[9].count === 4 && near(s.byHour[9].total, 16) &&
  s.byHour[10].count === 1 && near(s.byHour[10].total, -10) &&
  s.byHour[11].count === 1 && near(s.byHour[11].total, 0) &&
  s.byHour[15].count === 1 && near(s.byHour[15].total, 20) &&
  s.byHour[23].count === 1 && near(s.byHour[23].total, 0),
  JSON.stringify(s.byHour.filter((g) => g.count).map((g) => [g.label, g.count, g.total])));
check('按持仓时长分桶',
  JSON.stringify(s.byDuration.map((g) => g.count)) === JSON.stringify([1, 3, 2, 1, 1]),
  JSON.stringify(s.byDuration.map((g) => [g.label, g.count])));
check('标签分组：多标签重复计入 + 未标签计数',
  s.untaggedCount === 2 &&
  JSON.stringify(s.byTag.map((g) => g.tag)) === JSON.stringify(['区间', '突破', '反转', '趋势回踩', '追单']) &&
  s.byTag.filter((g) => g.tag === '突破')[0].count === 3 &&
  s.byTag.filter((g) => g.tag === '突破')[0].total === 26 &&
  s.byTag.filter((g) => g.tag === '区间')[0].count === 3,
  JSON.stringify(s.byTag.map((g) => [g.tag, g.count, g.total])));

check('前后半段拆分',
  s.splitHalf && s.splitHalf.first.count === 4 && near(s.splitHalf.first.total, 22) &&
  near(s.splitHalf.second.total, 4) && near(s.splitHalf.first.winRate, 50) &&
  near(s.splitHalf.second.winRate, 25),
  JSON.stringify({ f: s.splitHalf && [s.splitHalf.first.count, s.splitHalf.first.total], b: s.splitHalf && [s.splitHalf.second.count, s.splitHalf.second.total] }));
check('不足 20 笔时滚动为空',
  s.rollingWindow === 20 && s.rolling.length === 0, JSON.stringify({ w: s.rollingWindow, n: s.rolling.length }));

const ra = s.riskAdjusted;
const std = Math.sqrt(136.9375);
check('风险调整指标：Sharpe / t / p / Sortino / Calmar / Omega / Kelly / 小时效率',
  near(ra.sharpe, 3.25 / std) && near(ra.tStat, 3.25 / std * Math.sqrt(8)) &&
  ra.pValue != null && ra.pValue >= 0 && ra.pValue <= 1 &&
  near(ra.sortino, 3.25 / Math.sqrt(236 / 8)) &&
  near(ra.calmar, 2.6 / (10 / 1020 * 100)) &&
  near(ra.omega, 2) && near(ra.kelly, 0.25) &&
  near(ra.pnlPerHour, 26 / (43620 / 3600)),
  JSON.stringify(ra));
check('基础指标保持', s.total === 26 && near(s.winRate, 37.5) && near(s.profitFactor, 2) &&
  near(s.maxDD, 10) && near(s.maxDDPct, 10 / 1020 * 100) && near(s.returnPct, 2.6));

/* ============================================================ 2. 纯计算: 滚动 / MAE/MFE / MTM / 模拟 */

const sr = await page.evaluate((trades) => window.TradeStats.compute(trades, { rollingWindow: 20 }), rollingTrades);
check('滚动 20 笔：窗口数与首尾窗口',
  sr.rolling.length === 6 && sr.rolling[0].endIndex === 20 &&
  near(sr.rolling[0].avg, 10.5) && sr.rolling[0].winRate === 100 &&
  sr.rolling[5].endIndex === 25 && near(sr.rolling[5].avg, 15.5) &&
  near(sr.rolling[5].total, 310),
  JSON.stringify({ n: sr.rolling.length, first: sr.rolling[0] && sr.rolling[0].avg, last: sr.rolling[5] && sr.rolling[5].avg }));

const se = await page.evaluate(({ trades, bars }) => window.TradeStats.compute(trades, { capital: 100, bars }), { trades: tradesB, bars: barsB });
const ex = se.excursion;
check('MAE/MFE 汇总与捕获率',
  ex.count === 3 && near(ex.coverage, 100) &&
  near(ex.avgMfe, 11 / 3) && near(ex.avgMae, 7 / 3) &&
  near(ex.winnerCaptureAvg, 2 / 3 * 100) && near(ex.winnerGivebackAvg, 1 / 3 * 100),
  JSON.stringify(ex));
check('MAE/MFE R 分布',
  ex.mfeRCount === 3 && JSON.stringify(ex.mfeRBuckets.map((b) => b.count)) === JSON.stringify([0, 1, 1, 0, 1]) &&
  ex.maeRCount === 3 && JSON.stringify(ex.maeRBuckets.map((b) => b.count)) === JSON.stringify([0, 2, 0, 1, 0]),
  JSON.stringify({ mfe: ex.mfeRBuckets, mae: ex.maeRBuckets }));
check('enrichTrades 与输入同序且字段完整',
  await page.evaluate(({ trades, bars }) => {
    const out = window.TradeStats.enrichTrades(trades, { bars });
    return out.length === 3 && out[0].seq === 0 && out[0].mfe != null &&
      out[0].initialRisk === 1 && out[0].rMultiple === 2 &&
      out[1].mfe != null && out[2].mae != null;
  }, { trades: tradesB, bars: barsB }));

const smtm = await page.evaluate(({ trades, bars }) => window.TradeStats.compute(trades, { capital: 100, bars, cursorTime: 140 }), { trades: tradesB, bars: barsB });
check('含浮盈曲线：逐根权益与浮盈回撤',
  smtm.mtm && smtm.mtm.curve.length === 5 &&
  JSON.stringify(smtm.mtm.curve.map((p) => [p.time, Math.round(p.equity * 1e6) / 1e6, Math.round(p.floating * 1e6) / 1e6])) ===
    JSON.stringify([[100, 0, 0], [110, 4, 4], [120, 4, 2], [130, 5, 4], [140, 0, 0]]) &&
  near(smtm.mtm.maxDD, 5) && near(smtm.mtm.maxDDPct, 5 / 105 * 100) &&
  near(smtm.mtm.endEquity, 0) && near(smtm.mtm.endFloating, 0),
  JSON.stringify(smtm.mtm && { curve: smtm.mtm.curve, dd: smtm.mtm.maxDD, pct: smtm.mtm.maxDDPct }));
const barsOpen = [
  { time: 100, open: 100, high: 100, low: 100, close: 100 },
  { time: 110, open: 100, high: 105, low: 100, close: 105 },
  { time: 120, open: 105, high: 105, low: 95, close: 95 }
];
const smto = await page.evaluate(({ bars }) => window.TradeStats.compute([], {
  capital: 1000, bars, cursorTime: 120,
  positions: [{ no: 1, dir: 1, entryTime: 100, entryPrice: 100, lots: 1, contract: 1 }]
}), { bars: barsOpen });
check('含浮盈曲线：未平仓持仓与 cursorTime 截止',
  smto.mtm && smto.mtm.curve.length === 3 &&
  near(smto.mtm.curve[1].floating, 5) && near(smto.mtm.curve[2].floating, -5) &&
  near(smto.mtm.maxDD, 10) && near(smto.mtm.maxDDPct, 10 / 1005 * 100) &&
  near(smto.mtm.endFloating, -5),
  JSON.stringify(smto.mtm));

const sim1 = await page.evaluate((trades) => window.TradeStats.simulate(trades, { iterations: 200 }), tradesA);
const sim2 = await page.evaluate((trades) => window.TradeStats.simulate(trades, { iterations: 200 }), tradesA);
const simEmpty = await page.evaluate(() => window.TradeStats.simulate([], { iterations: 200 }));
check('模拟：固定种子可复现',
  JSON.stringify(sim1) === JSON.stringify(sim2) && sim1.iterations === 200 && sim1.count === 8,
  JSON.stringify({ avgCI: sim1.avgCI, p: sim1.profitProb }));
check('模拟：置信区间与概率边界',
  sim1.avgCI[0] <= sim1.avgCI[1] && sim1.totalCI[0] <= sim1.totalCI[1] &&
  sim1.winRateCI[0] <= sim1.winRateCI[1] &&
  sim1.profitProb >= 0 && sim1.profitProb <= 100 &&
  sim1.doubleDDProb != null && sim1.doubleDDProb >= 0 && sim1.doubleDDProb <= 100 &&
  sim1.maxDDP95 >= 0 && sim1.maxLossStreakP95 >= 0,
  JSON.stringify(sim1));
check('模拟：空数据返回安全空值', simEmpty.count === 0 && simEmpty.avgCI === null && simEmpty.profitProb === null);

/* ============================================================ 3. 引擎：标签、初始止损、R、挂单、旧存档 */

const eng = await page.evaluate(() => {
  const b = window.KR.book;
  const out = {};
  b.clear();
  const c = b.currentClose();
  const sl = Number((c - 2).toFixed(2));
  const p1 = b.open(1, {
    lots: 0.2, contract: 100, sl: sl, tp: Number((c + 3).toFixed(2)),
    slReason: '初始止损理由', tpReason: '初始止盈理由', entryReason: '带初始止损',
    tags: ['突破', '趋势回踩', '突破', '']
  });
  out.posInitial = { initialSl: p1.initialSl, tags: p1.tags.slice() };
  const snap = b._tradeSnapshot(p1, 'snap', 0.1, 0, 0, 'r', 'x', 10);
  out.snapRisk = snap.initialRisk;
  out.snapR = snap.rMultiple;

  // 分批平仓：风险按手数分摊
  p1.tp = Number((p1.entryPrice + 3).toFixed(2));
  p1.tpLots = 0.1;
  p1.tpReason = '分批止盈';
  b._exitAtLevel(p1, 'tp', p1.entryTime + 60, p1.tp);
  const t1 = b.trades[b.trades.length - 1];
  const p1left = b._posById(p1.id);
  out.partialLeft = { exists: !!p1left, lots: p1left ? p1left.lots : null };
  const t2 = b.closePosition(p1.id, '手动平仓', '剩余平仓');
  out.partial = {
    t1: { lots: t1.lots, initialRisk: t1.initialRisk, rMultiple: t1.rMultiple, tags: t1.tags.slice(), pnl: t1.pnl },
    t2: { lots: t2.lots, initialRisk: t2.initialRisk, rMultiple: t2.rMultiple },
    positionsAfter: b.positions.length
  };

  // 无初始止损（开仓后首次止损）与预览/提交路径
  b.clear();
  const p2 = b.open(-1, { lots: 0.1, contract: 100, entryReason: '后设止损', tags: ['区间'] });
  const before = p2.initialSl;
  const slPrice = Number((p2.entryPrice + 2).toFixed(2));
  b.setLevelPreview(p2.id, 'sl', slPrice, null);
  const afterPreview = p2.initialSl;
  b.setLevelReason(p2.id, 'sl', '首次止损理由');
  const afterCommit = p2.initialSl;
  b.setLevel(p2.id, 'sl', Number((slPrice + 1).toFixed(2)), 0.1, '移动止损');
  const afterMove = p2.initialSl;
  b.clearLevel(p2.id, 'sl');
  const afterClear = p2.initialSl;
  b.closePosition(p2.id, '手动平仓', '结束');
  const t3 = b.trades[b.trades.length - 1];
  out.firstSl = {
    before: before, afterPreview: afterPreview, afterCommit: afterCommit,
    afterMove: afterMove, afterClear: afterClear,
    tradeInitialSl: t3.initialSl, tradeRisk: t3.initialRisk, tradeR: t3.rMultiple
  };
  // 拖动预览后撤销不留下 initialSl
  b.clear();
  const p3 = b.open(1, { lots: 0.1, contract: 100, entryReason: '撤销止损' });
  const sl3 = Number((p3.entryPrice - 2).toFixed(2));
  b.setLevelPreview(p3.id, 'sl', sl3, null);
  b.restoreLevel(p3.id, 'sl', null, null, null);
  out.rollbackInitial = p3.initialSl;
  b.closePosition(p3.id, '手动平仓', '无止损');
  const t4 = b.trades[b.trades.length - 1];
  out.noSl = { initialSl: t4.initialSl, initialRisk: t4.initialRisk, rMultiple: t4.rMultiple, tags: t4.tags.slice() };

  // 挂单 tags / initialSl 继承
  b.clear();
  const c2 = b.currentClose();
  const ord = b.placeOrder('buy_limit', Number((c2 - 2).toFixed(2)), {
    lots: 0.1, contract: 100, entryReason: '挂单标签', tags: ['消息'],
    sl: Number((c2 - 5).toFixed(2)), slReason: '挂单止损'
  });
  const nextBar = b.bars[b.getCursor() + 1];
  b._checkOrders({ time: nextBar ? nextBar.time : b.bars[b.getCursor()].time + 60, open: c2 - 3, high: c2, low: c2 - 4, close: c2 - 2 });
  const filled = b.positions[0];
  out.order = {
    orderTags: ord.tags.slice(),
    posExists: !!filled,
    posTags: filled ? filled.tags.slice() : [],
    posInitialSl: filled ? filled.initialSl : null
  };
  if (filled) b.closePosition(filled.id, '手动平仓', '挂单平仓');
  const tOrd = b.trades[b.trades.length - 1];
  out.order.tradeTags = tOrd ? tOrd.tags.slice() : [];
  out.order.tradeInitialSl = tOrd ? tOrd.initialSl : null;
  out.order.tradeR = tOrd ? tOrd.rMultiple : null;

  // 旧存档兼容
  b.restore({
    positions: [{ id: 'legp', no: 9, dir: 1, entryTime: 1, entryPrice: 100, lots: 0.1, contract: 100, entryReason: '旧持仓', sl: 95, slReason: '旧止损' }],
    trades: [{ id: 'legt', no: 8, dir: 1, entryTime: 0, entryPrice: 100, exitTime: 10, exitPrice: 99, lots: 0.1, contract: 100, reason: '止损', exitReason: '旧成交', pnl: -10, sl: 95 }],
    orders: [{ id: 'lego', type: 'buy_limit', price: 90, lots: 0.1, contract: 100, entryReason: '旧挂单' }]
  });
  out.legacy = {
    posTags: b.positions[0].tags, posInitialSl: b.positions[0].initialSl,
    tradeTags: b.trades[0].tags, tradeInitialSl: b.trades[0].initialSl,
    tradeRisk: b.trades[0].initialRisk, tradeR: b.trades[0].rMultiple,
    orderTags: b.orders[0].tags
  };
  return out;
});

check('引擎：开仓记录初始止损与标签清洗',
  eng.posInitial.initialSl != null && JSON.stringify(eng.posInitial.tags) === JSON.stringify(['突破', '趋势回踩']),
  JSON.stringify(eng.posInitial));
check('引擎：按手数计算风险与 R',
  eng.partial.t1.lots === 0.1 && eng.partial.t1.initialRisk > 0 &&
  near(eng.partial.t1.rMultiple, eng.partial.t1.pnl / eng.partial.t1.initialRisk) &&
  near(eng.partial.t2.initialRisk, eng.partial.t1.initialRisk) &&
  near(eng.partial.t1.rMultiple, 1.5) &&
  near(eng.partial.t2.rMultiple, 0) &&
  eng.partialLeft.exists && near(eng.partialLeft.lots, 0.1) &&
  eng.partial.positionsAfter === 0 && eng.partial.t1.tags.length === 2,
  JSON.stringify({ partial: eng.partial, left: eng.partialLeft }));
check('引擎：首次止损才快照，移动/清除不改',
  eng.firstSl.before === null && eng.firstSl.afterPreview === null &&
  eng.firstSl.afterCommit != null && eng.firstSl.afterMove === eng.firstSl.afterCommit &&
  eng.firstSl.afterClear === eng.firstSl.afterCommit &&
  eng.firstSl.tradeInitialSl === eng.firstSl.afterCommit && eng.firstSl.tradeRisk > 0,
  JSON.stringify(eng.firstSl));
check('引擎：未确认拖动不落初始止损', eng.rollbackInitial === null, String(eng.rollbackInitial));
check('引擎：无止损成交 R 为空', eng.noSl.initialSl === null && eng.noSl.initialRisk === null &&
  eng.noSl.rMultiple === null && eng.noSl.tags.length === 0, JSON.stringify(eng.noSl));
check('引擎：挂单标签/初始止损继承到持仓与成交',
  JSON.stringify(eng.order.orderTags) === JSON.stringify(['消息']) && eng.order.posExists &&
  JSON.stringify(eng.order.posTags) === JSON.stringify(['消息']) && eng.order.posInitialSl != null &&
  JSON.stringify(eng.order.tradeTags) === JSON.stringify(['消息']) && eng.order.tradeInitialSl != null &&
  eng.order.tradeR != null, JSON.stringify(eng.order));
check('引擎：旧存档缺少新字段兼容',
  eng.legacy.posTags.length === 0 && eng.legacy.posInitialSl === null &&
  eng.legacy.tradeTags.length === 0 && eng.legacy.tradeInitialSl === null &&
  eng.legacy.tradeRisk === null && eng.legacy.tradeR === null && eng.legacy.orderTags.length === 0,
  JSON.stringify(eng.legacy));

/* ============================================================ 4. 标签 UI / 持久化 / CSV */

await page.evaluate(() => { window.KR.book.clear(); });
await page.waitForTimeout(250);
if (await page.evaluate(() => document.getElementById('tradePanel').hidden)) {
  await page.click('#btnTradePanel');
  await page.waitForTimeout(200);
}
const defaultTags = await page.evaluate(() => Array.from(document.querySelectorAll('#entryTagList .tag-chip')).map((b) => b.textContent));
check('标签 UI：默认标签', JSON.stringify(defaultTags) === JSON.stringify(['趋势回踩', '突破', '反转', '区间', '消息', '追单']), JSON.stringify(defaultTags));

await page.click('#entryTagList .tag-chip[data-tag="突破"]');
await page.click('#entryTagList .tag-chip[data-tag="趋势回踩"]');
await page.click('#btnTagAdd');
await page.fill('#newTagInput', '自定义策略');
await page.press('#newTagInput', 'Enter');
await page.waitForTimeout(100);
let tagUi = await page.evaluate(() => ({
  on: Array.from(document.querySelectorAll('#entryTagList .tag-chip.on')).map((b) => b.textContent),
  custom: JSON.parse(localStorage.getItem('kline-replay:tags-custom') || '[]'),
  hasDel: !!document.querySelector('[data-tag-del="自定义策略"]')
}));
check('标签 UI：多选与自定义标签持久化',
  tagUi.on.includes('突破') && tagUi.on.includes('趋势回踩') && tagUi.on.includes('自定义策略') &&
  tagUi.custom.includes('自定义策略') && tagUi.hasDel, JSON.stringify(tagUi));
await page.click('[data-tag-del="自定义策略"]');
await page.waitForTimeout(100);
let tagDel = await page.evaluate(() => ({
  custom: JSON.parse(localStorage.getItem('kline-replay:tags-custom') || '[]'),
  chip: !!Array.from(document.querySelectorAll('#entryTagList .tag-chip')).find((b) => b.textContent === '自定义策略')
}));
check('标签 UI：删除自定义标签', !tagDel.custom.includes('自定义策略') && !tagDel.chip, JSON.stringify(tagDel));

// 恶意标签文本不生成元素
await page.click('#btnTagAdd');
await page.fill('#newTagInput', '<img src=x>');
await page.press('#newTagInput', 'Enter');
await page.waitForTimeout(100);
const tagXss = await page.evaluate(() => ({
  imgs: document.querySelectorAll('#entryTagList img').length,
  text: document.getElementById('entryTagList').textContent
}));
check('标签 UI：自定义标签文本转义', tagXss.imgs === 0 && tagXss.text.includes('<img src=x>'), JSON.stringify(tagXss));
await page.click('[data-tag-del="<img src=x>"]');

// 用 UI 开仓：带标签 + 初始止损
const close0 = await page.evaluate(() => window.KR.book.currentClose());
const slUi = Number((close0 - 2).toFixed(2));
await page.fill('#entryReason', '带标签的真实开仓');
await page.fill('#slInput', String(slUi));
await page.fill('#slReasonInput', '前低下方');
await page.click('#btnBuy');
await page.waitForTimeout(300);
const afterOpen = await page.evaluate(() => {
  const p = window.KR.book.activePosition();
  return p ? { tags: p.tags.slice(), initialSl: p.initialSl, id: p.id } : null;
});
check('标签 UI：开仓继承所选标签与初始止损',
  afterOpen && JSON.stringify(afterOpen.tags) === JSON.stringify(['突破', '趋势回踩']) &&
  afterOpen.initialSl === slUi, JSON.stringify(afterOpen));
const chipsAfterOpen = await page.evaluate(() => document.querySelectorAll('#entryTagList .tag-chip.on').length);
check('标签 UI：开仓成功后清空选择', chipsAfterOpen === 0, String(chipsAfterOpen));
const posText = norm(await page.textContent('#posBlock'));
check('标签 UI：持仓卡片显示标签', posText.includes('突破') && posText.includes('趋势回踩'), posText);

await page.click('#btnClosePos');
await page.waitForTimeout(150);
await page.fill('#reasonText', '标签测试平仓');
await page.click('#reasonConfirm');
await page.waitForTimeout(350);
const tradeUi = await page.evaluate(() => {
  const t = window.KR.book.trades[window.KR.book.trades.length - 1];
  return {
    tags: t.tags.slice(), initialSl: t.initialSl, initialRisk: t.initialRisk, rMultiple: t.rMultiple,
    listText: document.getElementById('tradeList').textContent
  };
});
check('标签 UI：成交记录保留标签与 R 字段',
  JSON.stringify(tradeUi.tags) === JSON.stringify(['突破', '趋势回踩']) &&
  tradeUi.initialSl === slUi && tradeUi.initialRisk > 0 &&
  near(tradeUi.rMultiple, (tradeUi.rMultiple || 0)) && tradeUi.listText.includes('突破'),
  JSON.stringify({ tags: tradeUi.tags, risk: tradeUi.initialRisk, r: tradeUi.rMultiple }));

// 等落盘并检查持久化结构
await page.waitForTimeout(350);
const stored = await page.evaluate(() => {
  const keys = Object.keys(localStorage).filter((k) => k.startsWith('kline-replay:trades:'));
  const raw = keys.length ? JSON.parse(localStorage.getItem(keys[0])) : null;
  const t = raw && raw.trades && raw.trades[raw.trades.length - 1];
  return t ? { tags: t.tags, initialSl: t.initialSl, initialRisk: t.initialRisk, rMultiple: t.rMultiple } : null;
});
check('持久化：标签/初始风险/R 落盘',
  stored && JSON.stringify(stored.tags) === JSON.stringify(['突破', '趋势回踩']) &&
  stored.initialSl === slUi && stored.initialRisk > 0 && stored.rMultiple != null,
  JSON.stringify(stored));

// CSV 新列
const [download] = await Promise.all([
  page.waitForEvent('download'),
  page.click('#btnExportTrades')
]);
const csv = await readFile(await download.path(), 'utf8');
check('CSV：追加标签/初始止损/初始风险/R/MFE/MAE 列',
  csv.includes('标签') && csv.includes('初始止损') && csv.includes('初始风险') && csv.includes('R倍数') &&
  csv.includes('MFE') && csv.includes('MAE') && csv.includes('突破|趋势回踩') &&
  csv.includes(String(slUi.toFixed(2))),
  csv.split('\r\n')[0] + ' / ' + (csv.split('\r\n')[1] || '').slice(-100));

// 切换周期清空未提交标签草稿
await page.click('#entryTagList .tag-chip[data-tag="反转"]');
const otherPeriod = page.locator('.periods button:not(.disabled):not(.active)').first();
if (await otherPeriod.count()) {
  await otherPeriod.click();
  await page.waitForTimeout(700);
  const draftCleared = await page.evaluate(() => document.querySelectorAll('#entryTagList .tag-chip.on').length);
  check('标签 UI：切换周期清空标签草稿', draftCleared === 0, String(draftCleared));
} else {
  check('标签 UI：切换周期清空标签草稿（无其他周期可切，跳过）', true);
}

/* ============================================================ 5. 统计弹窗 UI：页签 / 进阶卡片 / MTM 切换 */

await page.evaluate(() => { window.KR.book.clear(); });
await page.waitForTimeout(200);
// 把夹具时间平移到当前数据的 K 线附近，让 K 线派生指标也能覆盖
const inject = await page.evaluate((trades) => {
  const bars = window.KR.state.bars;
  const baseIdx = Math.min(200, Math.max(0, bars.length - 1));
  const curIdx = Math.min(2000, Math.max(0, bars.length - 1));
  const shift = bars[baseIdx].time - (Date.UTC(2024, 0, 1, 0, 0, 0) / 1000);
  window.KR.api.setCursor(curIdx);
  const shifted = trades.map((t) => ({
    ...t, entryTime: t.entryTime + shift, exitTime: t.exitTime + shift
  }));
  const b = window.KR.book;
  b.clear();
  b.trades = shifted.map((t) => ({ ...t }));
  b.onUpdate();
  return { count: b.trades.length, cursorTime: bars[window.KR.state.cursor].time };
}, tradesASorted);
await page.waitForTimeout(300);
if (await page.evaluate(() => document.getElementById('statsDialog').hidden)) {
  await page.click('#btnOpenStats');
  await page.waitForTimeout(300);
}
let uiStats = await page.evaluate(() => ({
  tabsHidden: document.getElementById('statsTabs').hidden,
  activeTab: (document.querySelector('#statsTabs button.active') || {}).getAttribute ? document.querySelector('#statsTabs button.active').getAttribute('data-stab') : '',
  summary: document.getElementById('statsSummary') ? document.getElementById('statsSummary').textContent : '',
  warning: document.getElementById('statsWarning') ? document.getElementById('statsWarning').textContent : '',
  body: document.getElementById('statsBody').textContent
}));
check('统计 UI：页签显示且默认概览',
  uiStats.tabsHidden === false && uiStats.activeTab === 'overview' &&
  uiStats.summary.includes('+26.00') && uiStats.summary.includes('37.5%') &&
  uiStats.warning.includes('样本较少'), JSON.stringify({ tab: uiStats.activeTab, warn: uiStats.warning }));

await page.click('#statsTabs button[data-stab="diagnosis"]');
await page.waitForTimeout(200);
const diag = await page.evaluate(() => document.getElementById('statsBody').textContent);
check('统计 UI：策略诊断页签', !/NaN|undefined/.test(diag) &&
  diag.includes('R 覆盖') && diag.includes('7 / 8 (87.5%)') && diag.includes('+1.20R') &&
  diag.includes('+0.80R') && diag.includes('-0.40R') && diag.includes('-0.50R') &&
  diag.includes('MAE / MFE') && diag.includes('按 K 线高低点估算') &&
  diag.includes('统计口径对比') && diag.includes('按持仓生命周期') &&
  diag.includes('标签表现') && diag.includes('突破') && diag.includes('区间') &&
  diag.includes('按星期（开仓）') && diag.includes('按时段（开仓）') && diag.includes('按持仓时长'),
  diag.slice(0, 260));

await page.click('#statsTabs button[data-stab="risk"]');
await page.waitForTimeout(200);
const risk = await page.evaluate(() => document.getElementById('statsBody').textContent);
check('统计 UI：风险与稳健性页签', !/NaN|undefined/.test(risk) &&
  risk.includes('单笔 Sharpe') && risk.includes('Sortino') && risk.includes('Calmar') &&
  risk.includes('Omega(0)') && risk.includes('Kelly') && risk.includes('25.0%') &&
  risk.includes('回撤时间结构') && risk.includes('最大回撤持续') &&
  risk.includes('收益集中度') && risk.includes('38.5%') &&
  risk.includes('前半段 / 后半段') && risk.includes('后半段') &&
  risk.includes('滚动 20 笔') && risk.includes('Bootstrap / 蒙特卡洛') &&
  risk.includes('重采样 500 次'),
  risk.slice(0, 260));

// 起始资金变化保持当前页签
await page.fill('#statsCapital', '2000');
await page.waitForTimeout(200);
const capKeep = await page.evaluate(() => ({
  active: document.querySelector('#statsTabs button.active').getAttribute('data-stab'),
  body: document.getElementById('statsBody').textContent
}));
check('统计 UI：改起始资金保持当前页签并重算', capKeep.active === 'risk' &&
  capKeep.body.includes('风险调整指标') && capKeep.body.includes('单笔 Sharpe'),
  capKeep.active);
await page.fill('#statsCapital', '10000');

// 图表已平仓 / 含浮盈切换（使用当前数据 K 线的夹具）
await page.click('#statsTabs button[data-stab="overview"]');
await page.waitForTimeout(200);
const beforeChart = await page.getAttribute('#statsEquityPath', 'd');
const mtmDisabled = await page.evaluate(() => document.getElementById('statsChartModeMtm').disabled);
check('统计 UI：含浮盈切换按钮可用', mtmDisabled === false, String(mtmDisabled));
if (!mtmDisabled) {
  await page.click('#statsChartModeMtm');
  await page.waitForTimeout(200);
  const afterChart = await page.getAttribute('#statsEquityPath', 'd');
  const box = await page.locator('#statsChartWrap').boundingBox();
  await page.mouse.move(box.x + box.width * 0.6, box.y + box.height * 0.4);
  await page.waitForTimeout(100);
  const tipText = await page.textContent('#statsTip');
  check('统计 UI：含浮盈曲线切换与 tooltip',
    beforeChart !== afterChart && tipText.includes('权益') && tipText.includes('浮盈') &&
    tipText.includes('回撤'), JSON.stringify({ tip: tipText.slice(0, 80) }));
  await page.mouse.move(5, 5);
  await page.click('#statsChartModeRealized');
  await page.waitForTimeout(150);
} else {
  check('统计 UI：含浮盈曲线切换与 tooltip（无 bars 覆盖，跳过）', true);
}

// 25 笔夹具：滚动 20 笔卡片与 sparkline
await page.evaluate((trades) => {
  const bars = window.KR.state.bars;
  const baseIdx = Math.min(200, Math.max(0, bars.length - 1));
  const shift = bars[baseIdx].time - (Date.UTC(2024, 0, 1, 0, 0, 0) / 1000);
  const b = window.KR.book;
  b.trades = trades.map((t) => ({ ...t, entryTime: t.entryTime + shift, exitTime: t.exitTime + shift }));
  b.onUpdate();
}, rollingTrades);
await page.waitForTimeout(250);
await page.click('#statsTabs button[data-stab="risk"]');
await page.waitForTimeout(200);
const rollingUi = await page.evaluate(() => ({
  text: document.getElementById('statsBody').textContent,
  spark: !!document.querySelector('#statsBody .st-spark polyline')
}));
check('统计 UI：滚动 20 笔曲线与最近窗口表',
  rollingUi.text.includes('滚动 20 笔') && rollingUi.text.includes('最新窗口均笔') &&
  rollingUi.spark && !/NaN|undefined/.test(rollingUi.text),
  JSON.stringify({ spark: rollingUi.spark, slice: rollingUi.text.slice(0, 120) }));

// 标签 XSS 在统计表中转义
await page.evaluate(() => {
  const b = window.KR.book;
  b.trades = [{
    id: 'xss', no: 1, dir: 1, entryTime: b.bars[b.getCursor()].time,
    exitTime: b.bars[b.getCursor()].time, entryPrice: 100, exitPrice: 101,
    lots: 0.1, contract: 100, reason: '止盈', exitReason: 'x', pnl: 5,
    tags: ['<img src=x onerror="window.__xssStat=1">']
  }];
  b.onUpdate();
});
await page.waitForTimeout(200);
await page.click('#statsTabs button[data-stab="diagnosis"]');
await page.waitForTimeout(200);
const statXss = await page.evaluate(() => ({
  imgs: document.querySelectorAll('#statsBody img').length,
  flag: window.__xssStat,
  text: document.getElementById('statsBody').textContent
}));
check('统计 UI：标签/理由在统计表转义',
  statXss.imgs === 0 && !statXss.flag && statXss.text.includes('<img src=x'),
  JSON.stringify({ imgs: statXss.imgs, flag: statXss.flag }));

await page.click('#statsClose');
await page.waitForTimeout(100);

/* ============================================================ 6. 收尾 */

console.log('通过:');
ok.forEach((x) => console.log('  ✓ ' + x));
if (bad.length) {
  console.log('失败:');
  bad.forEach((x) => console.log('  ✗ ' + x));
}
console.log('控制台错误:', errors.length ? errors.join(' | ') : '(无)');

await browser.close();
process.exitCode = bad.length || errors.length ? 1 : 0;
