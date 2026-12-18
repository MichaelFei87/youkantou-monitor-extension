// ============================================
// 有看投锦囊监控 - 交易信号时间线与智能摘要模块 (window.YKT_UI.tradesPanel)
// ============================================

(function (global) {
  const YKT_UI = (global.YKT_UI = global.YKT_UI || {});

  let utils = YKT_UI.utils;
  if (!utils && typeof require === 'function') {
    try {
      require('./utils.js');
      utils = global.YKT_UI && global.YKT_UI.utils;
    } catch (_) {
      // Fallback handled below if utils is unavailable
    }
  }

  const CATEGORY_DEFAULTS = {
    open: '建仓',
    add: '加仓',
    reduce: '减仓',
    close: '清仓',
    other: '调仓',
  };

  function getUtils() {
    return YKT_UI.utils || utils;
  }

  function escapeHtml(val) {
    const u = getUtils();
    if (u && typeof u.escapeHtml === 'function') {
      return u.escapeHtml(val);
    }
    if (val === null || val === undefined) return '';
    return String(val)
      .replace(/&/g, '&amp;')
      .replace(/</g, '&lt;')
      .replace(/>/g, '&gt;')
      .replace(/"/g, '&quot;')
      .replace(/'/g, '&#39;');
  }

  function isDisplayableText(val) {
    if (typeof val !== 'string') return false;
    const trimmed = val.trim();
    if (!trimmed || trimmed === '未知' || trimmed === '--') return false;
    if (/^\*+$/.test(trimmed) || /\*{2,}/.test(trimmed)) return false;
    return true;
  }

  /**
   * 归一化交易动作分类：'open' | 'add' | 'reduce' | 'close' | 'other'
   */
  function resolveTradeCategory(trade) {
    if (!trade || typeof trade !== 'object') return 'other';
    const rawCat = String(trade.tradeCategory || '').trim();
    if (rawCat === 'open' || rawCat === 'add' || rawCat === 'reduce' || rawCat === 'close') {
      return rawCat;
    }

    const typeText = String(trade.tradeType || '').trim();
    const beforeScale = Number(trade.beforeScale) || 0;
    const hasAfterScale = trade.afterScale !== null && trade.afterScale !== undefined && trade.afterScale !== '';
    const afterScale = hasAfterScale ? Number(trade.afterScale) : NaN;

    if (typeText === '建仓') return 'open';
    if (typeText === '加仓') return 'add';
    if (typeText === '清仓') return 'close';
    if (typeText === '减仓') return 'reduce';

    if (/买/.test(typeText)) {
      return beforeScale > 0 ? 'add' : 'open';
    }
    if (/卖/.test(typeText)) {
      if (Number.isFinite(afterScale) && afterScale <= 1 && beforeScale > 0) {
        return 'close';
      }
      return 'reduce';
    }
    return 'other';
  }

  function getActionLabel(trade, category) {
    if (category === 'open' || category === 'add' || category === 'reduce' || category === 'close') {
      return CATEGORY_DEFAULTS[category];
    }
    const rawType = typeof trade?.tradeType === 'string' ? trade.tradeType.trim() : '';
    if (rawType) return rawType;
    return CATEGORY_DEFAULTS.other;
  }

  function sortTradesDesc(list) {
    if (!Array.isArray(list) || list.length === 0) return [];
    return list
      .filter(Boolean)
      .slice()
      .sort((a, b) => {
        const dt = (Number(b.tradeTime) || 0) - (Number(a.tradeTime) || 0);
        if (dt !== 0) return dt;
        return (Number(a.seqIdx) || 0) - (Number(b.seqIdx) || 0);
      });
  }

  function formatLatestMonthDay(recentTrades) {
    const u = getUtils();
    const sorted = sortTradesDesc(recentTrades);
    for (const t of sorted) {
      const parts = u?.getBeijingParts ? u.getBeijingParts(t.tradeTime) : null;
      if (parts) {
        return `${parts.month}/${parts.day}`;
      }
    }
    return '';
  }

  /**
   * 生成折叠态今日交易摘要数据与 HTML
   * @param {Array} trades 今日交易记录
   * @param {Array} [recentTrades=[]] 最近调仓记录
   */
  function summarizeTodayTrades(trades, recentTrades = []) {
    const u = getUtils();
    const validToday = sortTradesDesc(trades);
    const validRecent = sortTradesDesc(recentTrades);

    if (validToday.length === 0) {
      const latestMonthDay = formatLatestMonthDay(validRecent);
      let recentHintHtml = '';
      if (validRecent.length > 0) {
        const recentText = latestMonthDay
          ? `最近 ${latestMonthDay} (${validRecent.length}笔)`
          : `最近 (${validRecent.length}笔)`;
        recentHintHtml = `<span class="trades-summary-recent-hint">${escapeHtml(recentText)}</span>`;
      }

      return {
        hasTrades: false,
        buyCount: 0,
        sellCount: 0,
        totalCount: 0,
        recentCount: validRecent.length,
        latestMonthDay,
        defaultExpandMode: validRecent.length > 0 ? 'recent' : 'today',
        title: validRecent.length > 0 ? '点击展开最近交易' : '点击展开今日交易',
        html: `<span class="trades-summary-empty">今日无调仓</span>${recentHintHtml}`,
      };
    }

    // 严格按实际调仓操作次数（笔数）统计，而非按股票去重
    let buyOpsCount = 0;
    let sellOpsCount = 0;

    for (const t of validToday) {
      const cat = resolveTradeCategory(t);
      if (cat === 'open' || cat === 'add') {
        buyOpsCount += 1;
      } else if (cat === 'reduce' || cat === 'close') {
        sellOpsCount += 1;
      }
    }

    const pills = [];
    if (buyOpsCount > 0) {
      pills.push(`<span class="trades-summary-pill trades-summary-buy">买入 ${buyOpsCount}笔</span>`);
    }
    if (sellOpsCount > 0) {
      pills.push(`<span class="trades-summary-pill trades-summary-sell">卖出 ${sellOpsCount}笔</span>`);
    }
    if (pills.length === 0) {
      pills.push(`<span class="trades-summary-pill trades-summary-neutral">${validToday.length}笔调仓</span>`);
    }

    const latest = validToday[0];
    const latestCat = resolveTradeCategory(latest);
    const latestClock = u?.formatShortTime ? u.formatShortTime(latest.tradeTime) : '--:--';
    const latestAction = getActionLabel(latest, latestCat);
    const latestStock = isDisplayableText(latest.stockName)
      ? latest.stockName.trim()
      : (String(latest.stockCode || latest.stockName || '未知').trim() || '未知');

    const actionToneClass =
      latestCat === 'open' || latestCat === 'add'
        ? 'is-buy'
        : latestCat === 'close'
          ? 'is-close'
          : latestCat === 'reduce'
            ? 'is-sell'
            : '';

    const previewTitle = `${latestClock !== '--:--' ? latestClock + ' ' : ''}${latestAction} ${latestStock}`.trim();
    const clockSpan = latestClock !== '--:--'
      ? `<span class="trades-summary-latest-time">${escapeHtml(latestClock)}</span> `
      : '';
    const latestPreviewHtml = `<span class="trades-summary-latest" title="${escapeHtml(previewTitle)}"><span class="trades-summary-sep" aria-hidden="true">·</span> ${clockSpan}<span class="trades-summary-latest-action ${actionToneClass}">${escapeHtml(latestAction)}</span> <span class="trades-summary-latest-stock">${escapeHtml(latestStock)}</span></span>`;

    return {
      hasTrades: true,
      buyCount: buyOpsCount,
      sellCount: sellOpsCount,
      totalCount: validToday.length,
      recentCount: validRecent.length,
      latestTrade: latest,
      defaultExpandMode: 'today',
      title: '点击展开今日交易',
      html: `<span class="trades-summary-dot" aria-hidden="true"></span><span class="trades-summary-prefix">今日</span> ${pills.join(' ')} ${latestPreviewHtml}`,
    };
  }

  function formatTradePriceDisplay(trade) {
    const u = getUtils();
    const rawPrice = trade?.price;
    if (rawPrice === null || rawPrice === undefined || rawPrice === '') return '--';
    const str = String(rawPrice).trim();
    if (!str || str === '--' || str.includes('*')) return '--';
    const num = Number(str);
    if (Number.isFinite(num) && num <= 0) return '--';
    if (u?.formatStockPrice) {
      return u.formatStockPrice(rawPrice, trade?.stockCode || '');
    }
    return str;
  }

  function renderScaleDeltaPill(trade, category) {
    const u = getUtils();
    const beforeNum = Number(trade?.beforeScale);
    const afterNum = Number(trade?.afterScale);
    if (!(beforeNum > 0 || afterNum > 0)) {
      return '';
    }

    const before = u.formatScaleBasisPoints(trade.beforeScale);
    const after = u.formatScaleBasisPoints(trade.afterScale, {
      treatTinyAsZero: category === 'close',
    });

    const titleText = `仓位变化 ${before.display} → ${after.display}`;
    return `<span class="ykt-trade-scale-delta is-${escapeHtml(category)}" title="${escapeHtml(titleText)}"><span class="scale-from">${escapeHtml(before.display)}</span> <span class="scale-arrow" aria-hidden="true">→</span> <span class="scale-to">${escapeHtml(after.display)}</span></span>`;
  }

  function renderRealizedPnlBadge(trade, category) {
    if (category !== 'reduce' && category !== 'close') return '';
    const u = getUtils();
    if (!u?.parseSignedPercent || trade?.pl === null || trade?.pl === undefined) return '';
    const parsed = u.parseSignedPercent(trade.pl);
    if (!parsed.valid) return '';
    return `<span class="ykt-trade-pl is-${escapeHtml(parsed.state)}" title="本笔平仓盈亏">${escapeHtml(parsed.display)}</span>`;
  }

  /**
   * 渲染单张四态交易信号卡片（区分今日高亮态 vs 历史弱化态）
   */
  function renderTradeCard(trade, options = {}) {
    const u = getUtils();
    const nowMs = typeof options === 'object' && options?.nowMs ? options.nowMs : Date.now();
    const todayStart = u?.getBeijingTodayStart ? u.getBeijingTodayStart(nowMs) : 0;

    const ts = Number(trade?.tradeTime);
    const isToday =
      typeof options === 'object' && typeof options?.isToday === 'boolean'
        ? options.isToday
        : (Number.isFinite(ts) && todayStart > 0 && ts >= todayStart);

    const category = resolveTradeCategory(trade);
    const typeLabel = getActionLabel(trade, category);
    const scaleDeltaHtml = renderScaleDeltaPill(trade, category);

    const industryText = isDisplayableText(trade?.industry) ? trade.industry.trim() : '';
    const industryHtml = industryText
      ? `<span class="ykt-trade-industry" title="${escapeHtml(industryText)}">${escapeHtml(industryText)}</span>`
      : '';

    const shortClock = u?.formatShortTime ? u.formatShortTime(ts) : '--:--';
    const parts = u?.getBeijingParts ? u.getBeijingParts(ts) : null;
    const timeDisplay = !isToday && parts
      ? `${parts.month}/${parts.day} ${shortClock}`
      : shortClock;

    const stockName = (trade?.stockName && String(trade.stockName).trim()) || '未知';
    const stockCode = (trade?.stockCode && String(trade.stockCode).trim()) || '';
    const priceDisplay = formatTradePriceDisplay(trade);
    const plBadgeHtml = renderRealizedPnlBadge(trade, category);
    const recencyClass = isToday ? 'is-today-highlight' : 'is-history';

    return `
      <div class="ykt-trade-card is-${escapeHtml(category)} ${recencyClass}" data-category="${escapeHtml(category)}" data-stock="${escapeHtml(stockCode)}">
        <div class="ykt-trade-row">
          <span class="ykt-trade-left">
            <span class="ykt-trade-type">${escapeHtml(typeLabel)}</span>
            ${scaleDeltaHtml}
          </span>
          <span class="ykt-trade-time">${escapeHtml(timeDisplay)}</span>
        </div>
        <div class="ykt-trade-row ykt-trade-bottom">
          <span class="ykt-trade-stock">
            <span class="ykt-trade-stock-name" title="${escapeHtml(stockName)}">${escapeHtml(stockName)}</span>
            ${stockCode ? `<span class="ykt-trade-stock-code">${escapeHtml(stockCode)}</span>` : ''}
            ${industryHtml}
          </span>
          <span class="ykt-trade-price-group">
            <span class="ykt-trade-price">¥${escapeHtml(priceDisplay)}</span>
            ${plBadgeHtml}
          </span>
        </div>
      </div>
    `;
  }

  function mergeUnifiedTrades(todayTrades = [], recentTrades = []) {
    const byKey = new Map();
    for (const t of [...(todayTrades || []), ...(recentTrades || [])]) {
      if (!t) continue;
      const key = t.id || `${t.stockCode || t.stockId || ''}-${t.tradeTime || ''}-${t.tradeType || ''}`;
      if (!byKey.has(key)) {
        byKey.set(key, t);
      }
    }
    return sortTradesDesc([...byKey.values()]);
  }

  /**
   * 渲染挂载在卡片头部的悬停调仓记录胶囊与统一时间线浮层（方向语义化色彩 + 今日置顶去重）
   */
  function renderTradesHeaderTrigger(todayTrades = [], recentTrades = [], options = {}) {
    const u = getUtils();
    const nowMs = typeof options?.nowMs === 'number' ? options.nowMs : Date.now();
    const todayStart = u?.getBeijingTodayStart ? u.getBeijingTodayStart(nowMs) : 0;

    const allTrades = mergeUnifiedTrades(todayTrades, recentTrades);
    const todayItems = allTrades.filter(t => (Number(t.tradeTime) || 0) >= todayStart);
    const historyItems = allTrades.filter(t => (Number(t.tradeTime) || 0) < todayStart);

    const summary = summarizeTodayTrades(todayItems, allTrades);
    const hasToday = todayItems.length > 0;
    const totalCount = allTrades.length;

    let reduceCount = 0;
    let closeCount = 0;
    for (const t of todayItems) {
      const c = resolveTradeCategory(t);
      if (c === 'reduce') reduceCount += 1;
      else if (c === 'close') closeCount += 1;
    }

    const chevronSvg =
      '<svg class="ykt-pill-chevron" viewBox="0 0 12 12" fill="none" stroke="currentColor" stroke-width="1.7" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M3 4.5L6 7.5L9 4.5"></path></svg>';

    let pillClass = 'is-empty';
    let pillInnerHtml = '<span>暂无调仓</span>';

    if (hasToday) {
      const bCount = summary.buyCount;
      const sCount = summary.sellCount;
      if (bCount > 0 && sCount > 0) {
        pillClass = 'has-today is-mixed';
        pillInnerHtml =
          `<span class="pill-buy-num">买${bCount}</span>` +
          '<span class="ykt-trades-pill-sep">·</span>' +
          `<span class="pill-sell-num">卖${sCount}</span>` +
          chevronSvg;
      } else if (bCount > 0) {
        pillClass = 'has-today is-buy';
        pillInnerHtml =
          '<span class="ykt-trade-pill-dot" aria-hidden="true"></span>' +
          `<span>买入${bCount}笔</span>` +
          chevronSvg;
      } else if (closeCount > 0 && reduceCount === 0) {
        pillClass = 'has-today is-close';
        pillInnerHtml =
          '<span class="ykt-trade-pill-dot" aria-hidden="true"></span>' +
          `<span>清仓${closeCount}笔</span>` +
          chevronSvg;
      } else if (sCount > 0) {
        pillClass = 'has-today is-sell';
        pillInnerHtml =
          '<span class="ykt-trade-pill-dot" aria-hidden="true"></span>' +
          `<span>卖出${sCount}笔</span>` +
          chevronSvg;
      } else {
        pillClass = 'has-today is-neutral';
        pillInnerHtml = `<span>今日${todayItems.length}笔</span>` + chevronSvg;
      }
    } else if (totalCount > 0) {
      pillClass = 'has-history';
      pillInnerHtml = `<span>今日无调仓</span>` + chevronSvg;
    }

    const headerPills = [];
    if (summary.buyCount > 0) {
      headerPills.push(`<span class="trades-summary-pill trades-summary-buy">买入 ${summary.buyCount}笔</span>`);
    }
    if (summary.sellCount > 0) {
      headerPills.push(`<span class="trades-summary-pill trades-summary-sell">卖出 ${summary.sellCount}笔</span>`);
    }
    if (hasToday && headerPills.length === 0) {
      headerPills.push(`<span class="trades-summary-pill trades-summary-neutral">今日 ${todayItems.length}笔</span>`);
    }
    if (!hasToday && totalCount > 0) {
      headerPills.push('<span class="ykt-trades-popover-sub">今日无调仓</span>');
    }

    let listHtml;
    if (totalCount === 0) {
      listHtml = '<div class="ykt-trades-empty-inline">暂无调仓</div>';
    } else {
      const todayHeaderHtml = hasToday && historyItems.length > 0
        ? `<div class="ykt-trades-section-label is-today"><span>今日 (${todayItems.length})</span></div>`
        : '';
      const todayCardsHtml = todayItems
        .map(t => renderTradeCard(t, { isToday: true, nowMs }))
        .join('');
      const dividerHtml = hasToday && historyItems.length > 0
        ? `<div class="ykt-trades-history-divider"><span>历史 (${historyItems.length})</span></div>`
        : '';
      const historyCardsHtml = historyItems
        .map(t => renderTradeCard(t, { isToday: false, nowMs }))
        .join('');
      listHtml = `<div class="ykt-trades-popover-list">${todayHeaderHtml}${todayCardsHtml}${dividerHtml}${historyCardsHtml}</div>`;
    }

    const totalMetaHtml = totalCount > 0
      ? `<span class="ykt-trades-popover-total">共 ${totalCount} 笔</span>`
      : '';

    return (
      `<div class="ykt-trades-trigger-wrap">` +
        `<button type="button" class="ykt-trades-pill ${pillClass}" aria-label="悬停查看调仓记录">` +
          pillInnerHtml +
        `</button>` +
        `<div class="ykt-trades-popover" role="tooltip">` +
          `<div class="ykt-trades-popover-head">` +
            `<div class="ykt-trades-popover-head-left">` +
              `<span class="ykt-trades-popover-title">调仓记录</span>` +
              `${headerPills.join('')}` +
            `</div>` +
            `${totalMetaHtml}` +
          `</div>` +
          `${listHtml}` +
        `</div>` +
      `</div>`
    );
  }

  // 默认不在卡片正文中重复渲染交易记录（已收敛至卡片头部悬停时间线浮层）
  function renderTradesSection() {
    return '';
  }

  /**
   * 交易记录浮层点击事件处理（点击任意交易卡片直达雪球对应股票）
   */
  function handleTradesClick(target, e, _appState, callbacks = {}) {
    const el = target && typeof target.closest === 'function'
      ? target
      : (e?.target && typeof e.target.closest === 'function' ? e.target : e?.target?.parentElement);
    if (!el || typeof el.closest !== 'function') return false;

    const tradeCard = el.closest('.ykt-trade-card');
    if (tradeCard) {
      if (e && typeof e.preventDefault === 'function') e.preventDefault();
      if (e && typeof e.stopPropagation === 'function') e.stopPropagation();
      const stockCode = tradeCard.dataset?.stock || '';
      if (stockCode && typeof callbacks?.onOpenStock === 'function') {
        callbacks.onOpenStock(stockCode);
      }
      return true;
    }

    return false;
  }

  const tradesPanel = {
    summarizeTodayTrades,
    renderTradesHeaderTrigger,
    renderTradesSection,
    renderTradeCard,
    resolveTradeCategory,
    handleTradesClick,
  };

  YKT_UI.tradesPanel = tradesPanel;

  if (typeof module !== 'undefined' && module.exports) {
    module.exports = tradesPanel;
  }
})(typeof window !== 'undefined' ? window : globalThis);
