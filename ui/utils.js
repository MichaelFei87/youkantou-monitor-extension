// ============================================
// 有看投锦囊监控 - 共享 UI 工具层 (window.YKT_UI.utils)
// ============================================

(function (global) {
  const YKT_UI = (global.YKT_UI = global.YKT_UI || {});

  function escapeHtml(val) {
    if (val === null || val === undefined) return '';
    return String(val)
      .replace(/&/g, '&amp;')
      .replace(/</g, '&lt;')
      .replace(/>/g, '&gt;')
      .replace(/"/g, '&quot;')
      .replace(/'/g, '&#39;');
  }

  function normalizeShortStockCode(code) {
    if (code === null || code === undefined) return '';
    const digits = String(code).trim().replace(/^[A-Za-z]+/, '');
    if (!digits) return '';
    return digits.length > 6 ? digits.slice(-6) : digits.padStart(6, '0');
  }

  function formatStockPrice(price, stockCode = '') {
    if (price === null || price === undefined || price === '') return '--';
    const num = typeof price === 'number' ? price : parseFloat(price);
    if (!Number.isFinite(num) || num <= 0) return String(price);

    const upperCode = String(stockCode || '').trim().toUpperCase();
    const shortCode = normalizeShortStockCode(upperCode);
    const isFund =
      (upperCode.startsWith('SH') && /^(50|51|52|56|58)/.test(shortCode)) ||
      (upperCode.startsWith('SZ') && /^(15|16|18)/.test(shortCode)) ||
      (!/^(SH|SZ|BJ)/.test(upperCode) && /^(50|51|52|56|58|15|16|18)/.test(shortCode));
    const rawDecimals = (String(price).trim().split('.')[1] || '').replace(/0+$/, '');
    const decimals = isFund || rawDecimals.length >= 3 ? 3 : 2;
    return num.toFixed(decimals);
  }

  function formatMoney(amount) {
    if (typeof amount !== 'number' || !Number.isFinite(amount) || amount <= 0) return '--';
    if (amount >= 100000000) {
      return (amount / 100000000).toFixed(2) + '亿';
    }
    if (amount >= 10000) {
      return (amount / 10000).toFixed(2) + '万';
    }
    return amount.toFixed(2);
  }

  /**
   * 精准解析百分比字符串/数值，修复 "0%" / "0.00%" 被误判为正收益标红的问题
   * @returns {{ valid: boolean, num: number, state: 'profit'|'loss'|'flat', className: 'positive'|'negative'|'flat', display: string }}
   */
  function parseSignedPercent(val, fallback = '--') {
    if (val === null || val === undefined) {
      return { valid: false, num: NaN, state: 'flat', className: 'flat', display: fallback };
    }
    const raw = String(val).trim();
    if (!raw || raw === '--' || raw.includes('*')) {
      return { valid: false, num: NaN, state: 'flat', className: 'flat', display: raw || fallback };
    }
    const cleaned = raw.replace('%', '').replace(/^\+/, '').trim();
    const num = Number(cleaned);
    if (!Number.isFinite(num)) {
      return { valid: false, num: NaN, state: 'flat', className: 'flat', display: raw };
    }

    const hasPercentSign = raw.endsWith('%');
    const suffix = hasPercentSign ? '%' : '%';

    if (Math.abs(num) < 1e-9) {
      const zeroText = raw.includes('.') ? raw.replace(/^[+-]/, '') : '0.00%';
      return {
        valid: true,
        num: 0,
        state: 'flat',
        className: 'flat',
        display: zeroText.endsWith('%') ? zeroText : zeroText + suffix,
      };
    }

    if (num > 0) {
      const normalized = raw.startsWith('+') ? raw : '+' + raw;
      return {
        valid: true,
        num,
        state: 'profit',
        className: 'positive',
        display: normalized.endsWith('%') ? normalized : normalized + suffix,
      };
    }

    return {
      valid: true,
      num,
      state: 'loss',
      className: 'negative',
      display: raw.endsWith('%') ? raw : raw + suffix,
    };
  }

  /**
   * 将有看投万分比仓位字段（如 beforeScale / afterScale / secuScale，10000 = 100.0%）转为百分比文本
   */
  function formatScaleBasisPoints(scaleVal, { treatTinyAsZero = false } = {}) {
    const n = Number(scaleVal);
    if (!Number.isFinite(n) || n < 0) {
      return { valid: false, pct: 0, display: '0.0%' };
    }
    if (treatTinyAsZero && n <= 1) {
      return { valid: true, pct: 0, display: '0.0%' };
    }
    const pct = Math.min(100, Math.max(0, n / 100));
    return {
      valid: true,
      pct,
      display: pct.toFixed(1) + '%',
    };
  }

  function getBeijingTodayStart(nowMs = Date.now()) {
    const beijingOffsetMs = 8 * 3600 * 1000;
    const beijingDayStart = Math.floor((nowMs + beijingOffsetMs) / 86400000) * 86400000;
    return beijingDayStart - beijingOffsetMs;
  }

  function getBeijingParts(timestampMs) {
    const ms = typeof timestampMs === 'number' ? timestampMs : new Date(timestampMs).getTime();
    if (!Number.isFinite(ms) || ms <= 0) return null;
    const d = new Date(ms + 8 * 3600 * 1000);
    return {
      year: d.getUTCFullYear(),
      month: d.getUTCMonth() + 1,
      day: d.getUTCDate(),
      weekday: d.getUTCDay(),
      hours: d.getUTCHours(),
      minutes: d.getUTCMinutes(),
      seconds: d.getUTCSeconds(),
    };
  }

  function formatShortTime(dateOrMs) {
    const parts = getBeijingParts(dateOrMs instanceof Date ? dateOrMs.getTime() : dateOrMs);
    if (!parts) return '--:--';
    return `${String(parts.hours).padStart(2, '0')}:${String(parts.minutes).padStart(2, '0')}`;
  }

  function formatSyncTimestamp(timestampMs, nowMs = Date.now()) {
    if (!timestampMs || !Number.isFinite(Number(timestampMs))) return '';
    const ts = Number(timestampMs);
    const todayStart = getBeijingTodayStart(nowMs);
    const parts = getBeijingParts(ts);
    if (!parts) return '';
    const clock = `${String(parts.hours).padStart(2, '0')}:${String(parts.minutes).padStart(2, '0')}`;
    if (ts >= todayStart) {
      return clock;
    }
    return `${parts.month}/${parts.day} ${clock}`;
  }

  function getLocalTradingStatus(nowMs = Date.now()) {
    const parts = getBeijingParts(nowMs);
    if (!parts) return { isTrading: false, reason: 'unknown', label: '休市待命' };
    if (parts.weekday === 0 || parts.weekday === 6) {
      return { isTrading: false, reason: 'weekend', label: '周末休市' };
    }
    const currentMinutes = parts.hours * 60 + parts.minutes;
    const inMorning = currentMinutes >= 9 * 60 + 15 && currentMinutes <= 11 * 60 + 32;
    const inAfternoon = currentMinutes >= 12 * 60 + 58 && currentMinutes <= 15 * 60 + 5;
    if (inMorning || inAfternoon) {
      return { isTrading: true, reason: 'trading', label: '交易时段' };
    }
    if (currentMinutes > 11 * 60 + 32 && currentMinutes < 12 * 60 + 58) {
      return { isTrading: false, reason: 'lunch', label: '午间休市' };
    }
    return { isTrading: false, reason: 'off_hours', label: '休市待命' };
  }

  function isPositionOpenedToday(position, jinNangId, appState) {
    if (!position || position.isCleared || (position.weight || 0) === 0) return false;
    const todayStart = getBeijingTodayStart();

    if (typeof position.openedAt === 'number' && position.openedAt > 0) {
      return position.openedAt >= todayStart;
    }
    if (position.isOpenedToday === true) {
      return true;
    }

    const jnKey = String(jinNangId ?? '');
    const allTrades = appState?.recentTrades?.[jnKey]?.length
      ? appState.recentTrades[jnKey]
      : (appState?.todayTrades?.[jnKey] || []);
    const shortCode = normalizeShortStockCode(position.stockCode || position.stockId);
    if (!shortCode || allTrades.length === 0) return false;

    const matched = allTrades
      .filter(t => normalizeShortStockCode(t.stockCode || t.stockId) === shortCode)
      .sort((a, b) => (b.tradeTime || 0) - (a.tradeTime || 0));

    for (const trade of matched) {
      if (trade.tradeCategory === 'close') return false;
      if (trade.tradeCategory === 'open') return (trade.tradeTime || 0) >= todayStart;
    }
    return false;
  }

  /**
   * 统一计算账户总仓位文本（1位小数），确保卡片头部与概览浮层数值 100% 一致
   */
  function resolvePortfolioPosition(summary, positions) {
    const hasPositionsArray = Array.isArray(positions);
    if (hasPositionsArray) {
      const active = positions.filter(p => p && !p.isCleared && (Number(p.weight) || 0) > 0);
      if (active.length > 0) {
        const sum = active.reduce((acc, p) => acc + (Number(p.weight) || 0), 0);
        const pct = Math.min(100, Math.max(0, sum));
        return { pct, display: `${pct.toFixed(1)}%`, activeCount: active.length };
      }
      // RepoList 已返回清仓记录且无在持标的，确定为空仓
      if (positions.length > 0) {
        return { pct: 0, display: '0.0%', activeCount: 0 };
      }
    }

    const rawRatio = summary && summary.positionRatio !== undefined && summary.positionRatio !== null
      ? String(summary.positionRatio).trim()
      : '';
    if (rawRatio && rawRatio !== '--' && !rawRatio.includes('*')) {
      const num = Number(rawRatio.replace('%', '').replace(/^\+/, '').trim());
      if (Number.isFinite(num) && num >= 0) {
        const pct = Math.min(100, Math.max(0, num));
        return { pct, display: `${pct.toFixed(1)}%`, activeCount: 0 };
      }
    }

    if (summary && Number(summary.totalAsset) > 0) {
      return { pct: 0, display: '0.0%', activeCount: 0 };
    }

    return { pct: 0, display: '--', activeCount: 0 };
  }

  /**
   * 仓位热力图分档映射（避开 A 股红绿涨跌色）：
   * 0% 空仓(灰) | <30% 轻仓(冰青) | 30%-50% 中轻仓(钴蓝) | 50%-80% 中高仓(琥珀) | 80%-99% 重仓(炽橙) | >=99% 满仓(绛紫)
   */
  function getPositionHeatTier(pct) {
    const raw = Number(pct);
    if (!Number.isFinite(raw) || raw <= 0) {
      return { key: 'empty', pct: 0, roundedPct: 0, label: '空仓' };
    }
    const clamped = Math.min(100, Math.max(0, raw));
    const roundedPct = Math.round(clamped * 10) / 10;
    if (roundedPct <= 0) {
      return { key: 'empty', pct: 0, roundedPct: 0, label: '空仓' };
    }
    if (roundedPct < 30) {
      return { key: 'cold', pct: clamped, roundedPct, label: '轻仓 (<30%)' };
    }
    if (roundedPct < 50) {
      return { key: 'cool', pct: clamped, roundedPct, label: '中轻仓 (30%-50%)' };
    }
    if (roundedPct < 80) {
      return { key: 'warm', pct: clamped, roundedPct, label: '中高仓 (50%-80%)' };
    }
    if (roundedPct < 99) {
      return { key: 'hot', pct: clamped, roundedPct, label: '重仓 (80%-99%)' };
    }
    return { key: 'full', pct: clamped, roundedPct, label: '满仓 (≥99%)' };
  }

  // 移除与 A股亏损绿、刷新警告橙撞色的主题，保留克制专业的冷色/中性金融主题
  const THEME_OPTIONS = [
    { id: 'slate', label: '石墨灰', color: '#334155' },
    { id: 'blue', label: '深海蓝', color: '#1a73e8' },
    { id: 'teal', label: '青黛蓝', color: '#0891b2' },
    { id: 'purple', label: '极光紫', color: '#6d28d9' },
  ];

  YKT_UI.utils = {
    escapeHtml,
    normalizeShortStockCode,
    formatStockPrice,
    formatMoney,
    parseSignedPercent,
    formatScaleBasisPoints,
    resolvePortfolioPosition,
    getPositionHeatTier,
    getBeijingTodayStart,
    getBeijingParts,
    formatShortTime,
    formatSyncTimestamp,
    getLocalTradingStatus,
    isPositionOpenedToday,
    THEME_OPTIONS,
  };
})(typeof window !== 'undefined' ? window : globalThis);
