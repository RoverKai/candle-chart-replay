/* 回测统计: 纯计算模块, 不依赖 DOM / localStorage。
   输入 TradeBook.trades (每条平仓记录算一笔, 分批止盈止损各算一笔),
   输出基础/进阶指标、交易标签/时间拆分、含浮盈曲线与确定性模拟结果。 */
(function (global) {
  'use strict';

  var TAG_MAX_COUNT = 12;
  var TAG_MAX_LEN = 20;
  var R_BUCKETS = [
    { id: 'le-1', label: '≤ -1R' },
    { id: 'm1-0', label: '(-1R, 0R)' },
    { id: 'zero', label: '= 0R' },
    { id: '0-1', label: '(0R, 1R]' },
    { id: '1-2', label: '(1R, 2R]' },
    { id: '2-3', label: '(2R, 3R]' },
    { id: 'gt3', label: '> 3R' }
  ];
  var EXCURSION_BUCKETS = [
    { id: '0-05', label: '0–0.5R', min: 0, max: 0.5 },
    { id: '05-1', label: '0.5–1R', min: 0.5, max: 1 },
    { id: '1-2', label: '1–2R', min: 1, max: 2 },
    { id: '2-3', label: '2–3R', min: 2, max: 3 },
    { id: 'ge3', label: '≥3R', min: 3, max: Infinity }
  ];
  var DURATION_BUCKETS = [
    { id: 'lt5m', label: '<5 分钟', min: 0, max: 300 },
    { id: '5-30m', label: '5–30 分钟', min: 300, max: 1800 },
    { id: '30m-2h', label: '30 分钟–2 小时', min: 1800, max: 7200 },
    { id: '2-8h', label: '2–8 小时', min: 7200, max: 28800 },
    { id: 'ge8h', label: '≥8 小时', min: 28800, max: Infinity }
  ];
  var WEEKDAY_LABELS = ['周一', '周二', '周三', '周四', '周五', '周六', '周日'];

  function finiteNumber(v, fallback) {
    var n = Number(v);
    return isFinite(n) ? n : fallback;
  }

  function cleanReason(v) {
    if (v == null) return '未注明';
    var s = String(v).replace(/\s+/g, ' ').trim();
    return s || '未注明';
  }

  function normalizeTags(v) {
    if (!Array.isArray(v)) return [];
    var out = [], seen = Object.create(null);
    for (var i = 0; i < v.length && out.length < TAG_MAX_COUNT; i++) {
      var s = v[i] == null ? '' : String(v[i]).replace(/\s+/g, ' ').trim();
      if (!s) continue;
      if (s.length > TAG_MAX_LEN) s = s.slice(0, TAG_MAX_LEN);
      if (seen[s]) continue;
      seen[s] = true;
      out.push(s);
    }
    return out;
  }

  /* ------------------------------------------------------------ 基础准备 / 指标 */

  function upperBound(bars, time) {
    var lo = 0, hi = bars.length;
    while (lo < hi) {
      var mid = (lo + hi) >> 1;
      if (Number(bars[mid].time) <= time) lo = mid + 1;
      else hi = mid;
    }
    return lo;
  }

  function applyExcursions(records, bars) {
    if (!Array.isArray(bars) || !bars.length || !records.length) return;
    var firstTime = Number(bars[0].time);
    var lastTime = Number(bars[bars.length - 1].time);
    if (!isFinite(firstTime) || !isFinite(lastTime)) return;
    for (var r = 0; r < records.length; r++) {
      var rec = records[r];
      var recEntry = rec._statEntryTime != null ? rec._statEntryTime : rec.entryTime;
      var recExit = rec._statExitTime != null ? rec._statExitTime : rec.exitTime;
      if (!isFinite(recEntry) || !isFinite(recExit) ||
          !isFinite(rec.entryPrice) || !isFinite(rec.exitPrice)) continue;
      // 成交区间完全落在当前 K 线范围外时无法估算
      if (recExit < firstTime || recEntry > lastTime) continue;
      if (!(rec.lots > 0) || !(rec.contract > 0)) continue;
      var start = upperBound(bars, recEntry);
      var end = upperBound(bars, recExit);
      var hi = -Infinity, lo = Infinity;
      for (var i = start; i < end; i++) {
        var bar = bars[i];
        var bh = Number(bar.high), bl = Number(bar.low);
        if (isFinite(bh) && bh > hi) hi = bh;
        if (isFinite(bl) && bl < lo) lo = bl;
      }
      var maxPx = hi > -Infinity ? Math.max(hi, rec.exitPrice) : rec.exitPrice;
      var minPx = lo < Infinity ? Math.min(lo, rec.exitPrice) : rec.exitPrice;
      var favPrice, advPrice;
      if (rec.dir === 1) {
        favPrice = Math.max(0, maxPx - rec.entryPrice);
        advPrice = Math.max(0, rec.entryPrice - minPx);
      } else {
        favPrice = Math.max(0, rec.entryPrice - minPx);
        advPrice = Math.max(0, maxPx - rec.entryPrice);
      }
      var mfe = favPrice * rec.lots * rec.contract;
      var mae = advPrice * rec.lots * rec.contract;
      rec.mfe = mfe;
      rec.mae = mae;
      rec.mfeR = rec.initialRisk != null ? mfe / rec.initialRisk : null;
      rec.maeR = rec.initialRisk != null ? mae / rec.initialRisk : null;
      rec.capture = mfe > 0 ? rec.pnl / mfe : null;
      rec.giveback = mfe > 0 ? (mfe - rec.pnl) / mfe : null;
    }
  }

  /** 整理原始成交为统计用固定结构; 保持输入顺序的 seq, 之后按平仓时间排序 */
  function prepareTrades(trades, opts) {
    var src = Array.isArray(trades) ? trades : [];
    var list = [];
    for (var i = 0; i < src.length; i++) {
      var t = src[i];
      if (!t || typeof t !== 'object') continue;
      var pnl = finiteNumber(t.pnl, 0);
      var et = finiteNumber(t.entryTime, 0);
      var xt = finiteNumber(t.exitTime, 0);
      var entryPrice = finiteNumber(t.entryPrice, NaN);
      var exitPrice = finiteNumber(t.exitPrice, NaN);
      var lots = finiteNumber(t.lots, 0);
      var contract = finiteNumber(t.contract, 0);
      var basisPeriod = t.basisPeriod != null && isFinite(Number(t.basisPeriod))
        ? Number(t.basisPeriod) : null;
      if (basisPeriod == null && opts && opts.defaultBasisPeriod != null &&
          isFinite(Number(opts.defaultBasisPeriod))) {
        basisPeriod = Number(opts.defaultBasisPeriod);
      }
      var basePeriod = opts && opts.basePeriod != null && isFinite(Number(opts.basePeriod))
        ? Number(opts.basePeriod) : null;
      var statShift = (basePeriod != null && basisPeriod != null && basisPeriod > basePeriod)
        ? (basisPeriod - basePeriod) * 60 : 0;
      var initialSlNum = finiteNumber(t.initialSl, NaN);
      var initialSl = isFinite(initialSlNum) && initialSlNum > 0 ? initialSlNum : null;
      var risk = finiteNumber(t.initialRisk, NaN);
      if (!(risk > 0) && initialSl != null && isFinite(entryPrice) && lots > 0 && contract > 0) {
        var dist = Math.abs(entryPrice - initialSl);
        if (dist > 0 && isFinite(dist)) risk = dist * lots * contract;
      }
      var initialRisk = isFinite(risk) && risk > 0 ? risk : null;
      var rMultiple = initialRisk != null ? pnl / initialRisk : null;
      list.push({
        seq: i,
        pnl: pnl,
        dir: Number(t.dir) === -1 ? -1 : 1,
        reason: cleanReason(t.reason),
        entryTime: et,
        exitTime: xt,
        duration: Math.max(0, xt - et),
        entryPrice: entryPrice,
        exitPrice: exitPrice,
        lots: lots,
        contract: contract,
        no: t.no != null ? t.no : null,
        entryReason: cleanReason(t.entryReason),
        tags: normalizeTags(t.tags),
        basisPeriod: basisPeriod,
        _statEntryTime: et + statShift,
        _statExitTime: xt + statShift,
        initialSl: initialSl,
        initialRisk: initialRisk,
        rMultiple: rMultiple,
        mfe: null,
        mae: null,
        mfeR: null,
        maeR: null,
        capture: null,
        giveback: null
      });
    }
    if (opts && opts.bars) applyExcursions(list, opts.bars);
    return list;
  }

  function enrichTrades(trades, opts) {
    var src = Array.isArray(trades) ? trades : [];
    var recs = prepareTrades(trades, opts);
    var bySeq = Object.create(null);
    for (var i = 0; i < recs.length; i++) bySeq[recs[i].seq] = recs[i];
    var out = [];
    for (var j = 0; j < src.length; j++) {
      var r = bySeq[j];
      if (!r) { out.push(null); continue; }
      out.push({
        seq: r.seq,
        initialSl: r.initialSl,
        initialRisk: r.initialRisk,
        rMultiple: r.rMultiple,
        mfe: r.mfe,
        mae: r.mae,
        mfeR: r.mfeR,
        maeR: r.maeR,
        capture: r.capture,
        giveback: r.giveback
      });
    }
    return out;
  }

  function emptyRBuckets() {
    return R_BUCKETS.map(function (b) { return { id: b.id, label: b.label, count: 0 }; });
  }

  function rBucketIndex(r) {
    if (r <= -1) return 0;
    if (r < 0) return 1;
    if (r === 0) return 2;
    if (r <= 1) return 3;
    if (r <= 2) return 4;
    if (r <= 3) return 5;
    return 6;
  }

  function summarizeR(list, totalCount, withBuckets) {
    var rList = [];
    for (var i = 0; i < list.length; i++) {
      var rv = list[i].rMultiple;
      if (rv != null && isFinite(rv)) rList.push(rv);
    }
    var count = rList.length;
    var sumR = 0, winSum = 0, lossSum = 0, wins = 0, losses = 0;
    var cumulative = 0, peak = 0, maxDDR = 0;
    var buckets = withBuckets ? emptyRBuckets() : null;
    for (i = 0; i < count; i++) {
      var r = rList[i];
      sumR += r;
      if (r > 0) { wins++; winSum += r; }
      else if (r < 0) { losses++; lossSum += -r; }
      cumulative += r;
      if (cumulative > peak) peak = cumulative;
      if (peak - cumulative > maxDDR) maxDDR = peak - cumulative;
      if (buckets) buckets[rBucketIndex(r)].count++;
    }
    var avgWinR = wins ? winSum / wins : (count ? 0 : null);
    var avgLossR = losses ? lossSum / losses : (count ? 0 : null);
    var payoffRatio = !count
      ? null
      : (avgLossR > 0 ? avgWinR / avgLossR : (avgWinR > 0 ? Infinity : null));
    var out = {
      count: count,
      coverage: totalCount ? count / totalCount * 100 : 0,
      sumR: sumR,
      avgR: count ? sumR / count : null,
      avgWinR: avgWinR,
      avgLossR: avgLossR,
      payoffRatio: payoffRatio,
      maxDDR: maxDDR
    };
    if (withBuckets) out.buckets = buckets;
    return out;
  }

  /** 一组成交的汇总; 所有除法都会处理空集/无亏损等边界 */
  function summarize(list) {
    var count = list.length;
    var wins = 0, losses = 0, breakEven = 0;
    var total = 0, grossProfit = 0, grossLoss = 0;
    var best = null, worst = null;
    for (var i = 0; i < count; i++) {
      var pnl = list[i].pnl;
      total += pnl;
      if (pnl > 0) {
        wins++;
        grossProfit += pnl;
      } else if (pnl < 0) {
        losses++;
        grossLoss += -pnl;
      } else {
        breakEven++;
      }
      if (best === null || pnl > best) best = pnl;
      if (worst === null || pnl < worst) worst = pnl;
    }
    var avgWin = wins ? grossProfit / wins : 0;
    var avgLoss = losses ? grossLoss / losses : 0;
    return {
      count: count,
      wins: wins,
      losses: losses,
      breakEven: breakEven,
      winRate: count ? wins / count * 100 : 0,
      total: total,
      grossProfit: grossProfit,
      grossLoss: grossLoss,
      avg: count ? total / count : 0,
      avgWin: avgWin,
      avgLoss: avgLoss,
      payoffRatio: avgLoss > 0 ? avgWin / avgLoss : (avgWin > 0 ? Infinity : null),
      profitFactor: grossLoss > 0 ? grossProfit / grossLoss : (grossProfit > 0 ? Infinity : 0),
      best: best === null ? 0 : best,
      worst: worst === null ? 0 : worst,
      r: summarizeR(list, count, false)
    };
  }

  function excursionBuckets(list, field) {
    var counts = EXCURSION_BUCKETS.map(function (b) { return { id: b.id, label: b.label, count: 0 }; });
    var rCount = 0;
    for (var i = 0; i < list.length; i++) {
      var v = list[i][field];
      if (v == null || !isFinite(v)) continue;
      rCount++;
      for (var k = 0; k < EXCURSION_BUCKETS.length; k++) {
        var b = EXCURSION_BUCKETS[k];
        if (v >= b.min && v < b.max) { counts[k].count++; break; }
      }
    }
    return { count: rCount, buckets: counts };
  }

  function summarizeExcursions(list) {
    var count = 0, mfeSum = 0, maeSum = 0;
    var winners = 0, captureSum = 0, givebackSum = 0;
    for (var i = 0; i < list.length; i++) {
      var rec = list[i];
      if (rec.mfe == null || !isFinite(rec.mfe) || rec.mae == null || !isFinite(rec.mae)) continue;
      count++;
      mfeSum += rec.mfe;
      maeSum += rec.mae;
      if (rec.pnl > 0 && rec.mfe > 0 && rec.capture != null && rec.giveback != null) {
        winners++;
        captureSum += rec.capture;
        givebackSum += rec.giveback;
      }
    }
    var mfeDist = excursionBuckets(list, 'mfeR');
    var maeDist = excursionBuckets(list, 'maeR');
    return {
      count: count,
      coverage: list.length ? count / list.length * 100 : 0,
      avgMfe: count ? mfeSum / count : null,
      avgMae: count ? maeSum / count : null,
      winnerCaptureAvg: winners ? captureSum / winners * 100 : null,
      winnerGivebackAvg: winners ? givebackSum / winners * 100 : null,
      mfeRCount: mfeDist.count,
      mfeRBuckets: mfeDist.buckets,
      maeRCount: maeDist.count,
      maeRBuckets: maeDist.buckets
    };
  }

  /* ------------------------------------------------------------ 生命周期 / 回撤 / 集中度 */

  function buildLifecycles(list, positions) {
    var openNos = Object.create(null);
    if (Array.isArray(positions)) {
      for (var p = 0; p < positions.length; p++) {
        var pos = positions[p];
        if (pos && pos.no != null) openNos[String(pos.no)] = true;
      }
    }
    var groups = [], map = Object.create(null);
    for (var i = 0; i < list.length; i++) {
      var rec = list[i];
      var key = rec.no != null ? 'n:' + rec.no : 'i:' + rec.seq;
      var g = map[key];
      if (!g) {
        g = { key: key, no: rec.no, items: [] };
        map[key] = g;
        groups.push(g);
      }
      g.items.push(rec);
    }
    var lifecycles = [];
    for (var k = 0; k < groups.length; k++) {
      var group = groups[k];
      var items = group.items.slice().sort(function (a, b) {
        return a.exitTime - b.exitTime || a.seq - b.seq;
      });
      var first = items[0], last = items[items.length - 1];
      var pnl = 0, lots = 0, riskSum = 0, allRisk = true, tags = [], seen = Object.create(null);
      for (var j = 0; j < items.length; j++) {
        var it = items[j];
        pnl += it.pnl;
        lots += it.lots;
        if (it.initialRisk != null && it.initialRisk > 0) riskSum += it.initialRisk;
        else allRisk = false;
        for (var t = 0; t < it.tags.length; t++) {
          if (!seen[it.tags[t]]) { seen[it.tags[t]] = true; tags.push(it.tags[t]); }
        }
      }
      var initialRisk = allRisk && riskSum > 0 ? riskSum : null;
      lifecycles.push({
        no: first.no,
        dir: first.dir,
        entryTime: first.entryTime,
        exitTime: last.exitTime,
        entryPrice: first.entryPrice,
        entryReason: first.entryReason,
        tags: tags,
        records: items.length,
        lots: lots,
        pnl: pnl,
        initialSl: first.initialSl,
        initialRisk: initialRisk,
        rMultiple: initialRisk != null ? pnl / initialRisk : null,
        open: group.no != null && !!openNos[String(group.no)]
      });
    }
    lifecycles.sort(function (a, b) { return a.exitTime - b.exitTime; });
    var closed = lifecycles.filter(function (x) { return !x.open; });
    return {
      lifecycles: lifecycles,
      summary: summarize(closed),
      openCount: lifecycles.length - closed.length
    };
  }

  function drawdownStats(list) {
    if (!list.length) {
      return { maxDDEpisode: null, longestUnderwater: null, currentUnderwaterSec: 0, underwater: false };
    }
    var equity = 0, peak = 0, peakIdx = 0, peakTime = finiteNumber(list[0].entryTime, 0);
    var episodes = [], cur = null;
    for (var i = 1; i <= list.length; i++) {
      var item = list[i - 1];
      var time = item.exitTime;
      equity += item.pnl;
      if (equity < peak) {
        var dd = peak - equity;
        if (!cur) {
          cur = {
            peakIdx: peakIdx, peakTime: peakTime, troughIdx: i,
            troughTime: time,
            drawdown: dd, startEquity: peak
          };
        } else if (dd > cur.drawdown) {
          cur.drawdown = dd;
          cur.troughIdx = i;
          cur.troughTime = time;
        }
      } else {
        if (cur) {
          cur.recoveryIdx = i;
          cur.endTime = time;
          cur.durationTrades = i - cur.peakIdx;
          cur.durationSec = Math.max(0, time - cur.peakTime);
          cur.recoverySec = Math.max(0, time - cur.troughTime);
          episodes.push(cur);
          cur = null;
        }
        peak = equity;
        peakIdx = i;
        peakTime = time;
      }
    }
    if (cur) {
      cur.recoveryIdx = null;
      cur.endTime = list[list.length - 1].exitTime;
      cur.durationTrades = list.length - cur.peakIdx;
      cur.durationSec = Math.max(0, cur.endTime - cur.peakTime);
      cur.recoverySec = null;          // 尚未恢复
      episodes.push(cur);
    }
    var maxEp = null, longEp = null;
    for (var e = 0; e < episodes.length; e++) {
      var ep = episodes[e];
      if (!maxEp || ep.drawdown > maxEp.drawdown) maxEp = ep;
      if (!longEp || ep.durationSec > longEp.durationSec) longEp = ep;
    }
    var underwater = equity < peak;
    return {
      maxDDEpisode: maxEp,
      longestUnderwater: longEp,
      currentUnderwaterSec: underwater ? Math.max(0, list[list.length - 1].exitTime - peakTime) : 0,
      underwater: underwater
    };
  }

  function concentration(list, sum) {
    var count = list.length;
    var pnls = [];
    for (var i = 0; i < count; i++) pnls.push(list[i].pnl);
    pnls.sort(function (a, b) { return b - a; });
    function share(n) {
      if (sum.grossProfit <= 0) return null;
      var take = Math.min(n, count), s = 0;
      for (var k = 0; k < take; k++) if (pnls[k] > 0) s += pnls[k];
      return s / sum.grossProfit * 100;
    }
    var top10Count = count ? Math.max(1, Math.ceil(count * 0.1)) : 0;
    var top3Sum = 0;
    for (var j = 0; j < Math.min(3, count); j++) top3Sum += pnls[j];
    var best = count ? pnls[0] : 0;
    var netExcludingBest = count ? sum.total - best : null;
    return {
      top1Share: count ? share(1) : null,
      top5Share: count ? share(5) : null,
      top10PctShare: count ? share(top10Count) : null,
      top10PctCount: top10Count,
      netExcludingBest: netExcludingBest,
      netExcludingTop3: count ? sum.total - top3Sum : null,
      profitableWithoutBest: count ? netExcludingBest > 0 : null
    };
  }

  /* ------------------------------------------------------------ 拆分 / 风险指标 */

  function splitHalf(list) {
    if (list.length < 2) return null;
    var mid = Math.floor(list.length / 2);
    var first = list.slice(0, mid);
    var second = list.slice(mid);
    function mk(arr) {
      var out = summarize(arr);
      out.startTime = arr[0].entryTime;
      out.endTime = arr[arr.length - 1].exitTime;
      return out;
    }
    return { first: mk(first), second: mk(second) };
  }

  function rollingStats(list, windowSize) {
    var w = Math.floor(finiteNumber(windowSize, 20));
    if (!(w >= 2)) w = 20;
    var out = [];
    for (var end = w - 1; end < list.length; end++) {
      var slice = list.slice(end - w + 1, end + 1);
      var s = summarize(slice);
      out.push({
        endIndex: end + 1,
        time: list[end].exitTime,
        count: w,
        winRate: s.winRate,
        total: s.total,
        avg: s.avg,
        profitFactor: s.profitFactor,
        r: s.r
      });
    }
    return { window: w, points: out };
  }

  function weekdayOf(t) {
    var d = new Date(t * 1000).getUTCDay();
    return (d + 6) % 7;              // 0 = 周一 ... 6 = 周日
  }

  function buildTimeBreakdowns(list) {
    var weekdays = [], hours = [], durations = [];
    var i;
    for (i = 0; i < 7; i++) weekdays.push({ weekday: i, label: WEEKDAY_LABELS[i], items: [] });
    for (i = 0; i < 24; i++) hours.push({ hour: i, label: (i < 10 ? '0' : '') + i + ':00', items: [] });
    for (i = 0; i < DURATION_BUCKETS.length; i++) {
      durations.push({ id: DURATION_BUCKETS[i].id, label: DURATION_BUCKETS[i].label, items: [] });
    }
    for (i = 0; i < list.length; i++) {
      var rec = list[i];
      weekdays[weekdayOf(rec.entryTime)].items.push(rec);
      var hr = new Date(rec.entryTime * 1000).getUTCHours();
      hours[hr].items.push(rec);
      var dur = rec.duration;
      for (var d = 0; d < DURATION_BUCKETS.length; d++) {
        var b = DURATION_BUCKETS[d];
        if (dur >= b.min && dur < b.max) { durations[d].items.push(rec); break; }
      }
    }
    var byWeekday = weekdays.map(function (g) {
      var s = summarize(g.items);
      s.weekday = g.weekday;
      s.label = g.label;
      return s;
    });
    var byHour = hours.map(function (g) {
      var s = summarize(g.items);
      s.hour = g.hour;
      s.label = g.label;
      return s;
    });
    var byDuration = durations.map(function (g) {
      var s = summarize(g.items);
      s.id = g.id;
      s.label = g.label;
      return s;
    });
    return { byWeekday: byWeekday, byHour: byHour, byDuration: byDuration };
  }

  function buildByTag(list) {
    var map = Object.create(null), order = [];
    var untagged = 0;
    for (var i = 0; i < list.length; i++) {
      var rec = list[i];
      if (!rec.tags.length) { untagged++; continue; }
      for (var j = 0; j < rec.tags.length; j++) {
        var tag = rec.tags[j];
        if (!map[tag]) { map[tag] = []; order.push(tag); }
        map[tag].push(rec);
      }
    }
    var out = order.map(function (tag) {
      var s = summarize(map[tag]);
      s.tag = tag;
      return s;
    });
    out.sort(function (a, b) {
      return b.count - a.count || (a.tag < b.tag ? -1 : (a.tag > b.tag ? 1 : 0));
    });
    return { byTag: out, untaggedCount: untagged };
  }

  function erf(x) {
    var sign = x < 0 ? -1 : 1;
    x = Math.abs(x);
    var t = 1 / (1 + 0.3275911 * x);
    var y = 1 - (((((1.061405429 * t - 1.453152027) * t) + 1.421413741) * t - 0.284496736) * t + 0.254829592) * t * Math.exp(-x * x);
    return sign * y;
  }

  function twoSidedP(t) {
    if (t == null || !isFinite(t)) return null;
    var p = 2 * (1 - 0.5 * (1 + erf(Math.abs(t) / Math.SQRT2)));
    if (p < 0) p = 0;
    if (p > 1) p = 1;
    return p;
  }

  function buildRiskAdjusted(list, sum, stdDev, durationSum, capital, maxDDPct, returnPct) {
    var count = list.length;
    var avg = sum.avg;
    var sharpe = stdDev > 0 ? avg / stdDev : null;
    var tStat = stdDev > 0 && count > 0 ? avg / (stdDev / Math.sqrt(count)) : null;
    var pValue = twoSidedP(tStat);
    var downsideSum = 0;
    for (var i = 0; i < count; i++) {
      if (list[i].pnl < 0) downsideSum += list[i].pnl * list[i].pnl;
    }
    var downsideDev = count ? Math.sqrt(downsideSum / count) : 0;
    var sortino = !count ? null : (downsideDev > 0 ? avg / downsideDev : (avg > 0 ? Infinity : null));
    var calmar = returnPct != null && maxDDPct != null
      ? (maxDDPct > 0 ? returnPct / maxDDPct : (returnPct > 0 ? Infinity : null))
      : null;
    var kelly = null;
    var decided = sum.wins + sum.losses;
    if (decided > 0 && sum.payoffRatio != null && sum.payoffRatio > 0) {
      var p = sum.wins / decided;
      if (sum.payoffRatio === Infinity) kelly = p;
      else kelly = p - (1 - p) / sum.payoffRatio;
    }
    return {
      sharpe: sharpe,
      tStat: tStat,
      pValue: pValue,
      sortino: sortino,
      calmar: calmar,
      omega: sum.profitFactor,
      kelly: kelly,
      pnlPerHour: durationSum > 0 ? sum.total / (durationSum / 3600) : null
    };
  }

  /* ------------------------------------------------------------ 含浮盈曲线 */

  function buildMtm(list, opts, capital) {
    var bars = opts && Array.isArray(opts.bars) ? opts.bars : null;
    if (!bars || !bars.length) return null;
    var positions = opts && Array.isArray(opts.positions) ? opts.positions : [];
    var slices = [];
    var i;
    for (i = 0; i < list.length; i++) {
      var rec = list[i];
      if (!isFinite(rec.entryTime) || !isFinite(rec.exitTime) || !isFinite(rec.entryPrice) || !(rec.lots > 0)) continue;
      if (!(rec.contract > 0)) continue;
      var recEntry = rec._statEntryTime != null ? rec._statEntryTime : rec.entryTime;
      var recExit = rec._statExitTime != null ? rec._statExitTime : rec.exitTime;
      slices.push({
        entryTime: recEntry, exitTime: recExit, dir: rec.dir,
        entryPrice: rec.entryPrice, lots: rec.lots, contract: rec.contract,
        pnl: rec.pnl, open: false
      });
    }
    var mtmBasePeriod = opts && opts.basePeriod != null && isFinite(Number(opts.basePeriod))
      ? Number(opts.basePeriod) : null;
    var mtmDefaultBasis = opts && opts.defaultBasisPeriod != null && isFinite(Number(opts.defaultBasisPeriod))
      ? Number(opts.defaultBasisPeriod) : null;
    for (i = 0; i < positions.length; i++) {
      var pos = positions[i];
      if (!pos || !pos.dir || !isFinite(Number(pos.entryTime)) || !isFinite(Number(pos.entryPrice))) continue;
      var pLots = Number(pos.lots), pContract = Number(pos.contract);
      if (!(pLots > 0) || !(pContract > 0)) continue;
      var pEntry = Number(pos.entryTime);
      var pBasis = pos.basisPeriod != null && isFinite(Number(pos.basisPeriod))
        ? Number(pos.basisPeriod) : mtmDefaultBasis;
      if (mtmBasePeriod != null && pBasis != null && pBasis > mtmBasePeriod) {
        pEntry += (pBasis - mtmBasePeriod) * 60;
      }
      slices.push({
        entryTime: pEntry, exitTime: null,
        dir: Number(pos.dir) === -1 ? -1 : 1,
        entryPrice: Number(pos.entryPrice), lots: pLots, contract: pContract,
        pnl: 0, open: true
      });
    }
    if (!slices.length) return null;
    var cursor = opts.cursorTime != null && isFinite(Number(opts.cursorTime))
      ? Number(opts.cursorTime) : null;
    var firstBarTime = Number(bars[0].time);
    var lastBarTime = Number(bars[bars.length - 1].time);
    var startTime = Infinity, endTime = -Infinity, hasOpen = false;
    for (i = 0; i < slices.length; i++) {
      var sl = slices[i];
      if (sl.entryTime < startTime) startTime = sl.entryTime;
      if (sl.exitTime != null && sl.exitTime > endTime) endTime = sl.exitTime;
      if (sl.open) hasOpen = true;
    }
    if (hasOpen) {
      var openEnd = cursor != null ? cursor : lastBarTime;
      if (openEnd > endTime) endTime = openEnd;
    }
    if (cursor != null && cursor > endTime) endTime = cursor;
    if (!isFinite(startTime) || !isFinite(endTime)) return null;
    // 取 startTime <= bar.time <= endTime
    var startIdx = 0, lo = 0, hi = bars.length;
    while (lo < hi) { var mid = (lo + hi) >> 1; if (Number(bars[mid].time) < startTime) lo = mid + 1; else hi = mid; }
    startIdx = lo;
    var endIdx = 0; lo = 0; hi = bars.length;
    while (lo < hi) { var m2 = (lo + hi) >> 1; if (Number(bars[m2].time) <= endTime) lo = m2 + 1; else hi = m2; }
    endIdx = lo;
    if (startIdx >= endIdx) return null;

    var entries = slices.slice().sort(function (a, b) { return a.entryTime - b.entryTime; });
    var exits = slices.filter(function (s) { return s.exitTime != null; }).slice().sort(function (a, b) {
      return a.exitTime - b.exitTime;
    });
    var openCleanup = slices.filter(function (s) { return s.open; });
    var active = [];
    for (i = 0; i < slices.length; i++) slices[i].active = false;
    var ei = 0, xi = 0, openCleaned = false;
    var netQty = 0, costBasis = 0, realized = 0;
    var equity = 0, peak = 0, maxDD = 0, maxDDPct = 0;
    var curve = [];
    for (var bi = startIdx; bi < endIdx; bi++) {
      var bar = bars[bi];
      var bt = Number(bar.time);
      while (ei < entries.length && entries[ei].entryTime <= bt) {
        var en = entries[ei++];
        if (!en.active) {
          en.active = true;
          var signedQty = en.dir * en.lots * en.contract;
          netQty += signedQty;
          costBasis += en.entryPrice * signedQty;
          active.push(en);
        }
      }
      while (xi < exits.length && exits[xi].exitTime <= bt) {
        var ex = exits[xi++];
        if (ex.active) {
          ex.active = false;
          var sq = ex.dir * ex.lots * ex.contract;
          netQty -= sq;
          costBasis -= ex.entryPrice * sq;
          realized += ex.pnl;
        }
      }
      if (hasOpen && cursor != null && !openCleaned && bt > cursor) {
        openCleaned = true;
        for (var oi = 0; oi < openCleanup.length; oi++) {
          var op = openCleanup[oi];
          if (op.active) {
            op.active = false;
            var oq = op.dir * op.lots * op.contract;
            netQty -= oq;
            costBasis -= op.entryPrice * oq;
          }
        }
      }
      var close = Number(bar.close);
      if (!isFinite(close)) continue;
      var floating = close * netQty - costBasis;
      equity = realized + floating;
      if (equity > peak) peak = equity;
      var dd = peak - equity;
      if (dd > maxDD) maxDD = dd;
      if (capital != null) {
        var pct = dd / (capital + peak) * 100;
        if (pct > maxDDPct) maxDDPct = pct;
      }
      curve.push({
        time: bt, realized: realized, floating: floating,
        equity: equity, peak: peak, drawdown: dd
      });
    }
    if (!curve.length) return null;
    var last = curve[curve.length - 1];
    return {
      curve: curve,
      maxDD: maxDD,
      maxDDPct: capital != null ? maxDDPct : null,
      peak: peak,
      endEquity: last.equity,
      endFloating: last.floating,
      endTime: last.time
    };
  }

  /* ------------------------------------------------------------ 主计算 */

  function compute(trades, opts) {
    var o = opts || {};
    var records = prepareTrades(trades, o);
    var list = records.slice().sort(function (a, b) {
      return a.exitTime - b.exitTime || a.seq - b.seq;
    });
    var sum = summarize(list);
    var capital = finiteNumber(o.capital, 0);
    if (!(capital > 0)) capital = null;
    var openCount = Math.max(0, Math.floor(finiteNumber(o.openCount, 0)));

    var count = sum.count;
    var equityPoints = [{ i: 0, time: null, pnl: 0, equity: 0, peak: 0, drawdown: 0 }];
    var cumulative = 0, peak = 0, maxDD = 0, maxDDPct = 0;
    var maxWinStreak = 0, maxLossStreak = 0;
    var maxWinStreakAmount = 0, maxLossStreakAmount = 0;
    var curType = 0, curCount = 0, curAmount = 0;
    var durationSum = 0, maxDuration = 0;
    var longList = [], shortList = [];
    var reasonMap = Object.create(null);
    var reasonKeys = [];

    for (var i = 0; i < count; i++) {
      var item = list[i];
      var pnl = item.pnl;

      cumulative += pnl;
      if (cumulative > peak) peak = cumulative;
      var dd = peak - cumulative;
      if (dd > maxDD) maxDD = dd;
      if (capital !== null) {
        var ddPct = dd / (capital + peak) * 100;
        if (ddPct > maxDDPct) maxDDPct = ddPct;
      }
      equityPoints.push({
        i: i + 1,
        time: item.exitTime,
        pnl: pnl,
        equity: cumulative,
        peak: peak,
        drawdown: dd
      });

      if (pnl > 0) {
        if (curType === 1) { curCount++; curAmount += pnl; }
        else { curType = 1; curCount = 1; curAmount = pnl; }
        if (curCount > maxWinStreak) maxWinStreak = curCount;
        if (curAmount > maxWinStreakAmount) maxWinStreakAmount = curAmount;
      } else if (pnl < 0) {
        if (curType === -1) { curCount++; curAmount += -pnl; }
        else { curType = -1; curCount = 1; curAmount = -pnl; }
        if (curCount > maxLossStreak) maxLossStreak = curCount;
        if (curAmount > maxLossStreakAmount) maxLossStreakAmount = curAmount;
      } else {
        curType = 0; curCount = 0; curAmount = 0;
      }

      durationSum += item.duration;
      if (item.duration > maxDuration) maxDuration = item.duration;

      if (item.dir === 1) longList.push(item);
      else shortList.push(item);

      var key = item.reason;
      if (!reasonMap[key]) {
        reasonMap[key] = [];
        reasonKeys.push(key);
      }
      reasonMap[key].push(item);
    }

    var byReason = reasonKeys.map(function (key) {
      var group = summarize(reasonMap[key]);
      group.reason = key;
      return group;
    });
    byReason.sort(function (a, b) {
      return b.count - a.count || (a.reason < b.reason ? -1 : (a.reason > b.reason ? 1 : 0));
    });

    var variance = 0;
    if (count) {
      var mean = sum.total / count;
      for (i = 0; i < count; i++) {
        var diff = list[i].pnl - mean;
        variance += diff * diff;
      }
      variance /= count;
    }
    var stdDev = Math.sqrt(variance);

    var currentStreak = curType === 1
      ? { type: 'win', count: curCount }
      : (curType === -1 ? { type: 'loss', count: curCount } : { type: 'none', count: 0 });

    var recoveryFactor = maxDD > 0
      ? sum.total / maxDD
      : (sum.total > 0 ? Infinity : null);
    var maxDDPctOut = capital === null ? null : maxDDPct;
    var returnPct = capital === null ? null : sum.total / capital * 100;

    var longStats = summarize(longList);
    var shortStats = summarize(shortList);
    var rSummary = summarizeR(list, count, true);
    var excursion = summarizeExcursions(list);
    var lifecycleInfo = buildLifecycles(list, o.positions);
    var ddStats = drawdownStats(list);
    var conc = concentration(list, sum);
    var half = splitHalf(list);
    var rollingInfo = rollingStats(list, o.rollingWindow);
    var timeInfo = buildTimeBreakdowns(list);
    var tagInfo = buildByTag(list);
    var riskAdj = buildRiskAdjusted(list, sum, stdDev, durationSum, capital, maxDDPctOut, returnPct);
    var mtm = buildMtm(list, o, capital);

    return {
      // 旧 stats() 字段全部保留, 口径与原来一致
      count: sum.count,
      wins: sum.wins,
      losses: sum.losses,
      longCount: longStats.count,
      shortCount: shortStats.count,
      openCount: openCount,
      winRate: sum.winRate,
      total: sum.total,
      profitFactor: sum.profitFactor,
      avg: sum.avg,
      best: sum.best,
      worst: sum.worst,
      maxDD: maxDD,

      // 基础扩展指标
      breakEven: sum.breakEven,
      grossProfit: sum.grossProfit,
      grossLoss: sum.grossLoss,
      avgWin: sum.avgWin,
      avgLoss: sum.avgLoss,
      payoffRatio: sum.payoffRatio,
      stdDev: stdDev,
      maxDDPct: maxDDPctOut,
      returnPct: returnPct,
      recoveryFactor: recoveryFactor,
      capital: capital,
      maxWinStreak: maxWinStreak,
      maxLossStreak: maxLossStreak,
      maxWinStreakAmount: maxWinStreakAmount,
      maxLossStreakAmount: maxLossStreakAmount,
      currentStreak: currentStreak,
      avgDurationSec: count ? durationSum / count : 0,
      maxDurationSec: maxDuration,
      byDirection: { long: longStats, short: shortStats },
      byReason: byReason,
      equity: equityPoints,

      // 进阶指标
      r: rSummary,
      excursion: excursion,
      lifecycles: lifecycleInfo.lifecycles,
      lifecycleSummary: lifecycleInfo.summary,
      openLifecycleCount: lifecycleInfo.openCount,
      byTag: tagInfo.byTag,
      untaggedCount: tagInfo.untaggedCount,
      byWeekday: timeInfo.byWeekday,
      byHour: timeInfo.byHour,
      byDuration: timeInfo.byDuration,
      drawdownStats: ddStats,
      concentration: conc,
      splitHalf: half,
      rolling: rollingInfo.points,
      rollingWindow: rollingInfo.window,
      riskAdjusted: riskAdj,
      mtm: mtm
    };
  }

  /* ------------------------------------------------------------ Bootstrap / 蒙特卡洛 */

  function percentile(sorted, p) {
    if (!sorted.length) return null;
    if (p <= 0) return sorted[0];
    if (p >= 1) return sorted[sorted.length - 1];
    var idx = (sorted.length - 1) * p;
    var lo = Math.floor(idx), hi = Math.ceil(idx);
    if (lo === hi) return sorted[lo];
    return sorted[lo] + (sorted[hi] - sorted[lo]) * (idx - lo);
  }

  function mulberry32(seed) {
    var a = seed >>> 0;
    return function () {
      a = (a + 0x6D2B79F5) >>> 0;
      var t = a;
      t = Math.imul(t ^ (t >>> 15), t | 1);
      t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
      return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
    };
  }

  function maxDrawdownOfSeq(seq) {
    var eq = 0, peak = 0, maxDD = 0, streak = 0, maxStreak = 0;
    for (var i = 0; i < seq.length; i++) {
      var pnl = seq[i];
      eq += pnl;
      if (eq > peak) peak = eq;
      if (peak - eq > maxDD) maxDD = peak - eq;
      if (pnl < 0) { streak++; if (streak > maxStreak) maxStreak = streak; }
      else streak = 0;
    }
    return { maxDD: maxDD, maxLossStreak: maxStreak };
  }

  function simulate(trades, opts) {
    var o = opts || {};
    var records = prepareTrades(trades, {});
    records.sort(function (a, b) {
      return a.exitTime - b.exitTime || a.seq - b.seq;
    });
    var pnls = records.map(function (r) { return r.pnl; });
    var n = pnls.length;
    var iterations = Math.floor(finiteNumber(o.iterations, 500));
    if (iterations < 50) iterations = 50;
    if (iterations > 5000) iterations = 5000;
    var seed = o.seed != null && isFinite(Number(o.seed)) ? (Number(o.seed) >>> 0) : 0x9E3779B9;
    if (!n) {
      return {
        iterations: iterations, seed: seed, count: 0,
        avgCI: null, winRateCI: null, totalCI: null,
        maxDDP50: null, maxDDP95: null,
        maxLossStreakP50: null, maxLossStreakP95: null,
        profitProb: null, doubleDDProb: null
      };
    }
    var hist = maxDrawdownOfSeq(pnls);
    var rng = mulberry32(seed);
    var totals = [], avgs = [], winRates = [], maxDDs = [], streaks = [];
    var profitCount = 0, doubleDDCount = 0;
    for (var it = 0; it < iterations; it++) {
      var sum = 0, wins = 0, eq = 0, peak = 0, maxDD = 0, streak = 0, maxStreak = 0;
      for (var k = 0; k < n; k++) {
        var pnl = pnls[Math.floor(rng() * n)];
        sum += pnl;
        if (pnl > 0) wins++;
        eq += pnl;
        if (eq > peak) peak = eq;
        if (peak - eq > maxDD) maxDD = peak - eq;
        if (pnl < 0) { streak++; if (streak > maxStreak) maxStreak = streak; }
        else streak = 0;
      }
      totals.push(sum);
      avgs.push(sum / n);
      winRates.push(wins / n * 100);
      maxDDs.push(maxDD);
      streaks.push(maxStreak);
      if (sum > 0) profitCount++;
      if (hist.maxDD > 0 && maxDD > 2 * hist.maxDD) doubleDDCount++;
    }
    totals.sort(function (a, b) { return a - b; });
    avgs.sort(function (a, b) { return a - b; });
    winRates.sort(function (a, b) { return a - b; });
    maxDDs.sort(function (a, b) { return a - b; });
    streaks.sort(function (a, b) { return a - b; });
    return {
      iterations: iterations,
      seed: seed,
      count: n,
      avgCI: [percentile(avgs, 0.025), percentile(avgs, 0.975)],
      winRateCI: [percentile(winRates, 0.025), percentile(winRates, 0.975)],
      totalCI: [percentile(totals, 0.025), percentile(totals, 0.975)],
      maxDDP50: percentile(maxDDs, 0.5),
      maxDDP95: percentile(maxDDs, 0.95),
      maxLossStreakP50: percentile(streaks, 0.5),
      maxLossStreakP95: percentile(streaks, 0.95),
      profitProb: profitCount / iterations * 100,
      doubleDDProb: hist.maxDD > 0 ? doubleDDCount / iterations * 100 : null
    };
  }

  global.TradeStats = {
    compute: compute,
    enrichTrades: enrichTrades,
    simulate: simulate
  };
})(window);
