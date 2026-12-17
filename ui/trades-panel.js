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
    open: '买入',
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
    const rawType = typeof trade?.tradeType === 'string' ? trade.tradeType.trim() : '';
    if (rawType) return rawType;
    return CATEGORY_DEFAULTS[category] || CATEGORY_DEFAULTS.other;
  }

  function sortTradesDesc(list) {
    if (!Array.isArray(list) || list.length === 0) return [];
    return list
      .filter(Boolean)
      .slice()
      .sort((a, b) => (Number(b.tradeTime) || 0) - (Number(a.tradeTime) || 0));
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

    const buyStocks = new Set();
    const sellStocks = new Set();

    for (const t of validToday) {
      const shortCode = u?.normalizeShortStockCode
        ? u.normalizeShortStockCode(t.stockCode || t.stockId)
        : String(t.stockCode || t.stockId || '');
      const key = shortCode || t.stockName || t.id;
      const cat = resolveTradeCategory(t);

      if (cat === 'open' || cat === 'add') {
        buyStocks.add(key);
      } else if (cat === 'reduce' || cat === 'close') {
        sellStocks.add(key);
      }
    }

    const pills = [];
    if (buyStocks.size > 0) {
      pills.push(`<span class="trades-summary-pill trades-summary-buy">${buyStocks.size}只买入</span>`);
    }
    if (sellStocks.size > 0) {
      pills.push(`<span class="trades-summary-pill trades-summary-sell">${sellStocks.size}只卖出</span>`);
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
      buyCount: buyStocks.size,
      sellCount: sellStocks.size,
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
   * 渲染单张四态交易信号卡片
   */
  function renderTradeCard(trade, options = false) {
    const u = getUtils();
    const isRecent = typeof options === 'boolean' ? options : Boolean(options?.isRecent);
    const nowMs = typeof options === 'object' && options?.nowMs ? options.nowMs : Date.now();
    const todayStart = u?.getBeijingTodayStart ? u.getBeijingTodayStart(nowMs) : 0;

    const category = resolveTradeCategory(trade);
    const typeLabel = getActionLabel(trade, category);
    const scaleDeltaHtml = renderScaleDeltaPill(trade, category);

    const industryText = isDisplayableText(trade?.industry) ? trade.industry.trim() : '';
    const industryHtml = industryText
      ? `<span class="ykt-trade-industry" title="${escapeHtml(industryText)}">${escapeHtml(industryText)}</span>`
      : '';

    const ts = Number(trade?.tradeTime);
    const shortClock = u?.formatShortTime ? u.formatShortTime(ts) : '--:--';
    const parts = u?.getBeijingParts ? u.getBeijingParts(ts) : null;
    const timeDisplay = isRecent && parts
      ? `${parts.month}/${parts.day} ${shortClock}`
      : shortClock;
    const isTodayInRecent = isRecent && Number.isFinite(ts) && todayStart > 0 && ts >= todayStart;
    const todayTagHtml = isTodayInRecent
      ? '<span class="ykt-trade-today-tag"><span class="today-dot" aria-hidden="true"></span>今日</span>'
      : '';

    const stockName = (trade?.stockName && String(trade.stockName).trim()) || '未知';
    const stockCode = (trade?.stockCode && String(trade.stockCode).trim()) || '';
    const priceDisplay = formatTradePriceDisplay(trade);
    const plBadgeHtml = renderRealizedPnlBadge(trade, category);

    return `
      <div class="ykt-trade-card is-${escapeHtml(category)}" data-category="${escapeHtml(category)}" data-stock="${escapeHtml(stockCode)}">
        <div class="ykt-trade-row">
          <span class="ykt-trade-left">
            <span class="ykt-trade-type">${escapeHtml(typeLabel)}</span>
            ${scaleDeltaHtml}
            ${industryHtml}
          </span>
          <span class="ykt-trade-time-wrap">
            ${todayTagHtml}
            <span class="ykt-trade-time">${escapeHtml(timeDisplay)}</span>
          </span>
        </div>
        <div class="ykt-trade-row ykt-trade-bottom">
          <span class="ykt-trade-stock">
            <span class="ykt-trade-stock-name" title="${escapeHtml(stockName)}">${escapeHtml(stockName)}</span>
            ${stockCode ? `<span class="ykt-trade-stock-code">${escapeHtml(stockCode)}</span>` : ''}
          </span>
          <span class="ykt-trade-price-group">
            <span class="ykt-trade-price">¥${escapeHtml(priceDisplay)}</span>
            ${plBadgeHtml}
          </span>
        </div>
      </div>
    `;
  }

  function getTradeViewModeMap(appState, createIfMissing = false) {
    if (!appState || typeof appState !== 'object') return {};
    if (appState.uiState && typeof appState.uiState === 'object') {
      if (!appState.uiState.tradeViewMode && createIfMissing) {
        appState.uiState.tradeViewMode = {};
      }
      return appState.uiState.tradeViewMode || {};
    }
    if (appState.tradeViewMode && typeof appState.tradeViewMode === 'object') {
      return appState.tradeViewMode;
    }
    if (createIfMissing) {
      appState.uiState = { tradeViewMode: {} };
      return appState.uiState.tradeViewMode;
    }
    return {};
  }

  function getTodayTradesFromState(appState, jnKey) {
    const map = appState?.todayTrades || appState?.currentData?.todayTrades || {};
    const list = map[jnKey];
    return Array.isArray(list) ? list : [];
  }

  function getRecentTradesFromState(appState, jnKey) {
    const map = appState?.recentTrades || appState?.currentData?.recentTrades || {};
    const list = map[jnKey];
    return Array.isArray(list) ? list : [];
  }

  function renderEmptyTradesState(viewMode, recentCount, safeId) {
    const text = viewMode === 'today' ? '今日无调仓记录' : '暂无调仓记录';
    const switchBtnHtml = viewMode === 'today' && recentCount > 0
      ? `<button type="button" class="ykt-trades-empty-switch" data-action="switch-recent" data-jinnang="${safeId}">查看最近 ${recentCount} 笔</button>`
      : '';

    return `
      <div class="ykt-trades-empty ykt-empty-state">
        <span class="ykt-trades-empty-main">
          <svg class="ykt-trades-empty-icon" fill="none" stroke="currentColor" viewBox="0 0 24 24" aria-hidden="true">
            <path stroke-linecap="round" stroke-linejoin="round" stroke-width="1.8" d="M12 8v4l2.5 2.5M21 12a9 9 0 11-18 0 9 9 0 0118 0z"></path>
          </svg>
          <span>${escapeHtml(text)}</span>
        </span>
        ${switchBtnHtml}
      </div>
    `;
  }

  /**
   * 渲染完整“交易记录”区块（默认折叠为智能摘要条，点击展开今日/最近信号时间线）
   */
  function renderTradesSection(trades, jinNangId, appState) {
    const jnKey = String(jinNangId ?? '');
    const safeId = escapeHtml(jnKey);
    const todayTrades = Array.isArray(trades) ? trades.filter(Boolean) : getTodayTradesFromState(appState, jnKey).filter(Boolean);
    const recentTrades = getRecentTradesFromState(appState, jnKey).filter(Boolean);
    const modeMap = getTradeViewModeMap(appState, false);
    const viewMode = modeMap[jnKey] || null;
    const nowMs = typeof appState?.nowMs === 'number' ? appState.nowMs : Date.now();

    const todayCount = todayTrades.length;
    const recentCount = recentTrades.length;
    const todayActive = viewMode === 'today' ? 'active' : '';
    const recentActive = viewMode === 'recent' ? 'active' : '';

    const todayBadge = todayCount > 0 ? `<span class="tab-count is-hot">${todayCount}</span>` : '';
    const recentBadge = recentCount > 0 ? `<span class="tab-count">${recentCount}</span>` : '';

    let bodyHtml;
    if (!viewMode) {
      const summary = summarizeTodayTrades(todayTrades, recentTrades);
      bodyHtml = `
        <div class="ykt-trades-summary ${summary.hasTrades ? 'has-trades' : 'is-empty'}" data-jinnang="${safeId}" title="${escapeHtml(summary.title)}">
          <div class="ykt-trades-summary-content">${summary.html}</div>
          <svg class="ykt-trades-summary-chevron" fill="none" stroke="currentColor" viewBox="0 0 24 24" aria-hidden="true">
            <path stroke-linecap="round" stroke-linejoin="round" stroke-width="2" d="M19 9l-7 7-7-7"></path>
          </svg>
        </div>
      `;
    } else {
      const displayTrades = sortTradesDesc(viewMode === 'today' ? todayTrades : recentTrades);
      bodyHtml = displayTrades.length === 0
        ? renderEmptyTradesState(viewMode, recentCount, safeId)
        : `<div class="ykt-trades-list">
            ${displayTrades.map(trade => renderTradeCard(trade, { isRecent: viewMode === 'recent', nowMs })).join('')}
          </div>`;
    }

    return `
      <div class="ykt-trades-section" data-jinnang="${safeId}">
        <div class="ykt-trades-header">
          <div class="ykt-section-title">交易记录</div>
          <div class="ykt-trades-tabs" data-jinnang="${safeId}">
            <button type="button" class="ykt-tab-btn ${todayActive}" data-mode="today" data-jinnang="${safeId}" aria-expanded="${viewMode === 'today' ? 'true' : 'false'}" title="${viewMode === 'today' ? '点击收起' : '展开今日交易'}"><span class="tab-label">今日</span>${todayBadge}</button>
            <button type="button" class="ykt-tab-btn ${recentActive}" data-mode="recent" data-jinnang="${safeId}" aria-expanded="${viewMode === 'recent' ? 'true' : 'false'}" title="${viewMode === 'recent' ? '点击收起' : '展开最近交易'}"><span class="tab-label">最近</span>${recentBadge}</button>
          </div>
        </div>
        ${bodyHtml}
      </div>
    `;
  }

  function rerenderSectionInPlace(section, jnKey, appState, callbacks) {
    const todayTrades = getTodayTradesFromState(appState, jnKey);
    const nextHtml = renderTradesSection(todayTrades, jnKey, appState);
    if (section && 'outerHTML' in section) {
      try {
        section.outerHTML = nextHtml;
        return;
      } catch (_) {
        // Fallback when section is detached from parentNode
      }
    }
    if (typeof callbacks?.onRerender === 'function') {
      callbacks.onRerender(jnKey, nextHtml);
    }
  }

  /**
   * 交易记录区块统一点击事件处理（委托调用）
   * @returns {boolean} 是否已命中并处理该点击事件
   */
  function handleTradesClick(target, e, appState, callbacks = {}) {
    const el = target && typeof target.closest === 'function'
      ? target
      : (e?.target && typeof e.target.closest === 'function' ? e.target : e?.target?.parentElement);
    if (!el || typeof el.closest !== 'function') return false;

    // 1. “今日 / 最近”分段 Tab 切换（再次点击已激活 Tab 收起回折叠摘要条）
    const tabBtn = el.closest('.ykt-tab-btn');
    if (tabBtn) {
      if (e && typeof e.preventDefault === 'function') e.preventDefault();
      if (e && typeof e.stopPropagation === 'function') e.stopPropagation();
      const section = tabBtn.closest('.ykt-trades-section');
      const jnKey = String(tabBtn.dataset?.jinnang || section?.dataset?.jinnang || '');
      const mode = tabBtn.dataset?.mode;
      if (!jnKey || (mode !== 'today' && mode !== 'recent')) return false;

      const modeMap = getTradeViewModeMap(appState, true);
      const prevMode = modeMap[jnKey] || null;
      const nextMode = prevMode === mode ? null : mode;
      modeMap[jnKey] = nextMode;

      rerenderSectionInPlace(section, jnKey, appState, callbacks);
      if (typeof callbacks?.onViewModeChange === 'function') {
        callbacks.onViewModeChange(jnKey, nextMode);
      }
      return true;
    }

    // 1b. 今日无调仓展开态下的“查看最近 N 笔”快捷切换按钮
    const emptySwitchBtn = el.closest('.ykt-trades-empty-switch');
    if (emptySwitchBtn) {
      if (e && typeof e.preventDefault === 'function') e.preventDefault();
      if (e && typeof e.stopPropagation === 'function') e.stopPropagation();
      const section = emptySwitchBtn.closest('.ykt-trades-section');
      const jnKey = String(emptySwitchBtn.dataset?.jinnang || section?.dataset?.jinnang || '');
      if (!jnKey) return false;

      const modeMap = getTradeViewModeMap(appState, true);
      modeMap[jnKey] = 'recent';
      rerenderSectionInPlace(section, jnKey, appState, callbacks);
      if (typeof callbacks?.onViewModeChange === 'function') {
        callbacks.onViewModeChange(jnKey, 'recent');
      }
      return true;
    }

    // 2. 折叠态摘要条点击：今日有交易或无历史记录时展开 today，否则智能直达 recent
    const summaryBar = el.closest('.ykt-trades-summary');
    if (summaryBar) {
      if (e && typeof e.preventDefault === 'function') e.preventDefault();
      if (e && typeof e.stopPropagation === 'function') e.stopPropagation();
      const section = summaryBar.closest('.ykt-trades-section');
      const jnKey = String(summaryBar.dataset?.jinnang || section?.dataset?.jinnang || '');
      if (!jnKey) return false;

      const todayTrades = getTodayTradesFromState(appState, jnKey).filter(Boolean);
      const recentTrades = getRecentTradesFromState(appState, jnKey).filter(Boolean);
      const nextMode = (todayTrades.length > 0 || recentTrades.length === 0) ? 'today' : 'recent';

      const modeMap = getTradeViewModeMap(appState, true);
      modeMap[jnKey] = nextMode;

      rerenderSectionInPlace(section, jnKey, appState, callbacks);
      if (typeof callbacks?.onViewModeChange === 'function') {
        callbacks.onViewModeChange(jnKey, nextMode);
      }
      return true;
    }

    // 3. 交易信号卡片点击：跳转对应股票详情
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
