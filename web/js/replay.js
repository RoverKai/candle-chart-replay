/* 播放分辨率与 K 线合成 —— 纯计算模块, 不依赖 DOM。
   回放截止点 cut 是"已揭示数据的右边界"时间戳(秒); 基础源序列为最细可用周期(basePeriod)。 */
(function (global) {
  'use strict';

  var AGG_PERIODS = { 1: 1, 3: 1, 5: 1, 15: 1, 30: 1, 60: 1, 240: 1, 1440: 1, 10080: 2, 43200: 2 };

  function bucketStart(time, periodMin) {
    var step = periodMin * 60;
    return Math.floor(time / step) * step;
  }

  /** 按分辨率步长求下一个/上一个截止边界 */
  function stepCut(cut, periodMin, dir) {
    var step = periodMin * 60;
    if (dir > 0) return Math.floor(cut / step) * step + step;
    return Math.ceil(cut / step) * step - step;
  }

  /** 当前截止边界对应的分辨率 K 线开盘时间 */
  function activeStepTime(cut, periodMin) {
    var step = periodMin * 60;
    return Math.floor((cut - 1) / step) * step;
  }

  function lowerBoundTime(bars, t) {
    var lo = 0, hi = bars.length;
    while (lo < hi) {
      var mid = (lo + hi) >> 1;
      if (bars[mid].time < t) lo = mid + 1; else hi = mid;
    }
    return lo;
  }

  function upperBoundEnd(bars, periodMin, cut) {
    // 第一条 (bar.time + period*60 > cut) 的下标 = 完整可见根数
    var step = periodMin * 60;
    var lo = 0, hi = bars.length;
    while (lo < hi) {
      var mid = (lo + hi) >> 1;
      if (bars[mid].time + step <= cut) lo = mid + 1; else hi = mid;
    }
    return lo;
  }

  function aggregateBase(baseBars, basePeriod, fromTime, toTimeExclusive) {
    var step = basePeriod * 60;
    var lo = lowerBoundTime(baseBars, fromTime);
    var out = null;
    for (var i = lo; i < baseBars.length; i++) {
      var b = baseBars[i];
      if (b.time >= toTimeExclusive) break;
      if (b.time + step > toTimeExclusive) break;      // 基础 K 线未完全揭示
      if (!out) {
        out = { time: fromTime, open: b.open, high: b.high, low: b.low, close: b.close, volume: b.volume || 0 };
      } else {
        if (b.high > out.high) out.high = b.high;
        if (b.low < out.low) out.low = b.low;
        out.close = b.close;
        out.volume += b.volume || 0;
      }
    }
    return out;
  }

  /**
   * 计算窗格可见 K 线:
   * - nativeBars 提供目标周期 K 线网格与完整历史;
   * - 已结束原生 K 线直接使用; 当前位置落在某根原生 K 线内部时, 用基础源中已揭示的
   *   K 线合成该桶的 partial OHLCV (仅当该桶被基础源覆盖)。
   * 返回 { bars, partialIndex }。
   */
  function projectBars(nativeBars, period, baseBars, basePeriod, cut) {
    if (!nativeBars || !nativeBars.length) return { bars: [], partialIndex: -1 };
    var mode = AGG_PERIODS[period] || 1;
    var complete = upperBoundEnd(nativeBars, period, cut);
    if (complete > nativeBars.length) complete = nativeBars.length;
    var out = nativeBars.slice(0, complete);
    var partialIndex = -1;
    if (mode === 1 && baseBars && baseBars.length && basePeriod && complete < nativeBars.length) {
      var cand = nativeBars[complete];
      if (cand.time < cut && cand.time + period * 60 > cut && period > basePeriod) {
        // 桶起始不早于基础源覆盖起点时才能合成完整桶 (缺失前半桶不强行合成)
        if (baseBars[0].time <= cand.time) {
          var partial = aggregateBase(baseBars, basePeriod, cand.time, cut);
          if (partial) {
            out.push(partial);
            partialIndex = out.length - 1;
          }
        }
      }
    }
    return { bars: out, partialIndex: partialIndex };
  }

  /** 基础源中未覆盖的区间返回完整原生 K 线, 供回放范围/源覆盖率判断 */
  function baseCoverage(baseBars, basePeriod) {
    if (!baseBars || !baseBars.length) return null;
    return {
      firstTime: baseBars[0].time,
      lastEnd: baseBars[baseBars.length - 1].time + basePeriod * 60
    };
  }

  global.ReplayEngine = {
    bucketStart: bucketStart,
    stepCut: stepCut,
    activeStepTime: activeStepTime,
    aggregateBase: aggregateBase,
    projectBars: projectBars,
    baseCoverage: baseCoverage
  };
})(window);
