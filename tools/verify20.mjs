import { chromium } from 'playwright';

/* 周期切换保持回放时间点验证:
   - 15M -> M1 保持同一游标时间戳（不再跑到 15M K 线收盘后的分钟）
   - M1 -> 15M -> M1 精确往返（非 15M 对齐分钟也不丢失）
   - 在最新位置切换周期仍停在最新
   - 游标时间戳存档 / 旧存档兼容
   - 回放中增减窗格不改变游标时间点 */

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

await page.goto(BASE, { waitUntil: 'networkidle' });
await page.evaluate(() => { try { localStorage.clear(); } catch (e) { } });
await page.reload({ waitUntil: 'networkidle' });
await bootWait();
await page.waitForTimeout(700);

async function switchPeriod(period, paneIndex = 0) {
  const curPeriod = await page.evaluate((i) => {
    const p = window.KR.state.panes[i];
    return p ? p.period : null;
  }, paneIndex);
  if (curPeriod === period) {
    await page.waitForTimeout(150);
    return;
  }
  const oldLen = await page.evaluate((i) => {
    const p = window.KR.state.panes[i];
    return p && p.bars ? p.bars.length : -1;
  }, paneIndex);
  await page.click(`#periodBar button[data-period="${period}"]`);
  await page.waitForFunction(({ period, paneIndex, oldLen }) => {
    const p = window.KR.state.panes[paneIndex];
    return p && p.period === period && p.bars.length > 0 && p.bars.length !== oldLen;
  }, { period, paneIndex, oldLen }, { timeout: 20000 });
  await page.waitForTimeout(350);
}

/* ============================================================ 1. 15M -> M1 保持同一时间戳 */
await switchPeriod(15);
const m15State = await page.evaluate(() => {
  const p = window.KR.state.panes[0];
  const idx = Math.max(0, p.bars.length - 500);
  window.KR.api.setCursor(idx);
  const b = p.bars[idx];
  return { cursor: p.cursor, t: b.time };
});
await page.waitForTimeout(400);
const m15Check = await page.evaluate(() => ({
  period: window.KR.state.panes[0].period,
  cursor: window.KR.state.cursor,
  cursorTime: window.KR.state.cursorTime,
  badge: !document.getElementById('replayBadge').hidden
}));
check('15M 基准进入回放', m15Check.period === 15 && m15Check.cursor === m15State.cursor &&
  m15Check.cursorTime === m15State.t && m15Check.badge, JSON.stringify(m15Check));

await switchPeriod(1);
const m1After = await page.evaluate((t15) => {
  const p = window.KR.state.panes[0];
  let expect = -1;
  for (let i = 0; i < p.bars.length; i++) {
    if (p.bars[i].time <= t15) expect = i;
    else break;
  }
  return {
    period: p.period, cursor: window.KR.state.cursor, expect,
    t: p.bars[p.cursor] ? p.bars[p.cursor].time : null,
    nextT: p.bars[expect + 1] ? p.bars[expect + 1].time : null,
    cursorTime: window.KR.state.cursorTime,
    badge: !document.getElementById('replayBadge').hidden,
    statusTime: document.getElementById('barTime').textContent
  };
}, m15State.t);
check('15M -> M1 落在不晚于 15M 游标时间的最后一根 M1',
  m1After.period === 1 && m1After.expect >= 0 && m1After.cursor === m1After.expect &&
  m1After.t <= m15State.t && (m1After.nextT === null || m1After.nextT > m15State.t) &&
  m1After.cursorTime === m15State.t && m1After.badge,
  JSON.stringify(m1After) + ' t15=' + m15State.t);

/* ============================================================ 2. M1 -> 15M -> M1 精确往返 */
await switchPeriod(1);
const m1Pick = await page.evaluate(() => {
  const p = window.KR.state.panes[0];
  let idx = Math.floor(p.bars.length * 0.5);
  while (idx < p.bars.length - 2 && p.bars[idx].time % 900 === 0) idx++;
  window.KR.api.setCursor(idx);
  const b = p.bars[idx];
  return { cursor: p.cursor, t: b.time, aligned: b.time % 900 === 0 };
});
await page.waitForTimeout(350);
await switchPeriod(15);
const mid15 = await page.evaluate((t1) => {
  const p = window.KR.state.panes[0];
  let expect = -1;
  for (let i = 0; i < p.bars.length; i++) {
    if (p.bars[i].time <= t1) expect = i;
    else break;
  }
  return {
    period: p.period, cursor: window.KR.state.cursor, expect,
    t: p.bars[p.cursor] ? p.bars[p.cursor].time : null,
    nextT: p.bars[expect + 1] ? p.bars[expect + 1].time : null,
    cursorTime: window.KR.state.cursorTime, badge: !document.getElementById('replayBadge').hidden,
    statusTime: document.getElementById('barTime').textContent
  };
}, m1Pick.t);
check('M1 -> 15M 显示不晚于当前游标时间的最后一根 15M',
  !m1Pick.aligned && mid15.period === 15 && mid15.expect >= 0 &&
  mid15.cursor === mid15.expect && mid15.t <= m1Pick.t &&
  (mid15.nextT === null || mid15.nextT > m1Pick.t) &&
  mid15.cursorTime === m1Pick.t && mid15.badge,
  JSON.stringify({ pick: m1Pick, mid: mid15 }));

await switchPeriod(1);
const back1 = await page.evaluate(() => {
  const p = window.KR.state.panes[0];
  return {
    period: p.period, cursor: window.KR.state.cursor,
    t: p.bars[p.cursor] ? p.bars[p.cursor].time : null,
    cursorTime: window.KR.state.cursorTime,
    badge: !document.getElementById('replayBadge').hidden
  };
});
check('15M -> M1 精确回到原来的 M1 K 线',
  back1.period === 1 && back1.cursor === m1Pick.cursor &&
  back1.t === m1Pick.t && back1.cursorTime === m1Pick.t && back1.badge,
  JSON.stringify({ back: back1, pick: m1Pick }));

/* ============================================================ 3. 最新位置切换周期保持最新 */
await page.evaluate(() => window.KR.api.setCursor(1e9));
await page.waitForTimeout(400);
const atEndBefore = await page.evaluate(() => ({
  cursor: window.KR.state.cursor,
  total: window.KR.state.panes[0].bars.length,
  badge: !document.getElementById('replayBadge').hidden
}));
check('准备：处于最新位置无回放角标', atEndBefore.cursor === atEndBefore.total - 1 && !atEndBefore.badge,
  JSON.stringify(atEndBefore));
await switchPeriod(15);
const end15 = await page.evaluate(() => {
  const p = window.KR.state.panes[0];
  return {
    period: p.period, cursor: window.KR.state.cursor, total: p.bars.length,
    cursorTime: window.KR.state.cursorTime,
    badge: !document.getElementById('replayBadge').hidden
  };
});
check('最新位置 M1 -> M15 仍停在最新',
  end15.period === 15 && end15.cursor === end15.total - 1 && !end15.badge,
  JSON.stringify(end15));
await switchPeriod(1);
const end1 = await page.evaluate(() => {
  const p = window.KR.state.panes[0];
  return {
    period: p.period, cursor: window.KR.state.cursor, total: p.bars.length,
    cursorTime: window.KR.state.cursorTime,
    badge: !document.getElementById('replayBadge').hidden
  };
});
check('最新位置 M15 -> M1 仍停在最新',
  end1.period === 1 && end1.cursor === end1.total - 1 && !end1.badge,
  JSON.stringify(end1));

/* ============================================================ 4. 游标时间戳落盘与刷新恢复 */
await switchPeriod(1);
const savePick = await page.evaluate(() => {
  const p = window.KR.state.panes[0];
  let idx = Math.floor(p.bars.length * 0.4);
  while (idx < p.bars.length - 2 && p.bars[idx].time % 900 === 0) idx++;
  window.KR.api.setCursor(idx);
  const b = p.bars[idx];
  try {
    localStorage.setItem('kline-replay:session', JSON.stringify({
      server: window.KR.state.serverId, symbol: window.KR.state.symbol, period: 1
    }));
  } catch (e) { }
  return { cursor: p.cursor, t: b.time };
});
await page.waitForTimeout(700);   // 等位置防抖落盘
const savedPos = await page.evaluate(() => {
  const st = window.KR.state;
  const k = 'kline-replay:pos:' + st.serverId + ':' + st.symbol + ':' + st.panes[0].period;
  try { return JSON.parse(localStorage.getItem(k)); } catch (e) { return null; }
});
check('位置存档保存游标时间戳',
  savedPos && savedPos.cursor === savePick.t,
  JSON.stringify(savedPos));
await page.reload({ waitUntil: 'networkidle' });
await bootWait();
await page.waitForTimeout(1000);
const restored = await page.evaluate(() => {
  const p = window.KR.state.panes[0];
  return {
    period: p.period, cursor: window.KR.state.cursor,
    t: p.bars[p.cursor] ? p.bars[p.cursor].time : null,
    cursorTime: window.KR.state.cursorTime,
    badge: !document.getElementById('replayBadge').hidden,
    pos: document.getElementById('barPos').textContent
  };
});
check('刷新后按游标时间戳精确恢复',
  restored.period === 1 && restored.cursor === savePick.cursor &&
  restored.t === savePick.t && restored.cursorTime === savePick.t && restored.badge,
  JSON.stringify({ restored, pick: savePick }));

/* ============================================================ 5. 旧位置存档兼容 */
const legacyPos = await page.evaluate(() => {
  const st = window.KR.state;
  const p = st.panes[0];
  const idx = Math.floor(p.bars.length * 0.3);
  const b = p.bars[idx];
  const k = 'kline-replay:pos:' + st.serverId + ':' + st.symbol + ':' + p.period;
  localStorage.setItem(k, JSON.stringify({
    cursor: b.time,
    start: p.bars[Math.max(0, idx - 200)].time,
    savedAt: Math.floor(Date.now() / 1000)
  }));
  return { idx, t: b.time, key: k };
});
await page.reload({ waitUntil: 'networkidle' });
await bootWait();
await page.waitForTimeout(1000);
const legacyRestored = await page.evaluate(() => {
  const p = window.KR.state.panes[0];
  return {
    period: p.period, cursor: window.KR.state.cursor,
    t: p.bars[p.cursor] ? p.bars[p.cursor].time : null,
    cursorTime: window.KR.state.cursorTime,
    badge: !document.getElementById('replayBadge').hidden
  };
});
check('旧位置存档仍能按 cursor 恢复',
  legacyRestored.cursor === legacyPos.idx && legacyRestored.t === legacyPos.t &&
  legacyRestored.cursorTime === legacyPos.t && legacyRestored.badge,
  JSON.stringify({ legacyRestored, legacyPos }));

/* ============================================================ 6. 回放中增减窗格保持游标时间点 */
await page.evaluate(() => {
  const p = window.KR.state.panes[0];
  const idx = Math.floor(p.bars.length * 0.45);
  window.KR.api.setCursor(idx);
});
await page.waitForTimeout(400);
const beforeLayout = await page.evaluate(() => {
  const p = window.KR.state.panes[0];
  return { cursor: window.KR.state.cursor, t: p.bars[p.cursor].time, cursorTime: window.KR.state.cursorTime };
});
await page.click('#layoutSwitch button[data-layout="2"]');
await page.waitForFunction(() => window.KR.state.panes.length === 2 &&
  window.KR.state.panes[1].bars.length > 0, { timeout: 20000 });
await page.waitForTimeout(700);
const afterLayout2 = await page.evaluate(() => {
  const m1 = window.KR.state.panes.filter((p) => p.period === 1)[0];
  return {
    count: window.KR.state.panes.length,
    cursorTime: window.KR.state.cursorTime,
    m1Cursor: m1 ? m1.cursor : -1,
    m1T: m1 && m1.bars[m1.cursor] ? m1.bars[m1.cursor].time : null,
    badge: !document.getElementById('replayBadge').hidden
  };
});
check('加窗格后 M1 游标时间点不变',
  afterLayout2.count === 2 && afterLayout2.cursorTime === beforeLayout.cursorTime &&
  afterLayout2.m1T === beforeLayout.t && afterLayout2.badge,
  JSON.stringify({ beforeLayout, afterLayout2 }));
await page.click('#layoutSwitch button[data-layout="1"]');
await page.waitForTimeout(800);
const afterLayout1 = await page.evaluate(() => {
  const p = window.KR.state.panes[0];
  return {
    count: window.KR.state.panes.length,
    cursor: window.KR.state.cursor,
    t: p.bars[p.cursor].time,
    cursorTime: window.KR.state.cursorTime,
    badge: !document.getElementById('replayBadge').hidden
  };
});
check('收回单窗格后游标时间点不变',
  afterLayout1.count === 1 && afterLayout1.t === beforeLayout.t &&
  afterLayout1.cursorTime === beforeLayout.cursorTime && afterLayout1.badge,
  JSON.stringify({ beforeLayout, afterLayout1 }));

console.log('通过:');
ok.forEach((x) => console.log('  ✓ ' + x));
if (bad.length) {
  console.log('失败:');
  bad.forEach((x) => console.log('  ✗ ' + x));
}
console.log('控制台错误:', errors.length ? errors.join(' | ') : '(无)');

await browser.close();
process.exitCode = bad.length || errors.length ? 1 : 0;
