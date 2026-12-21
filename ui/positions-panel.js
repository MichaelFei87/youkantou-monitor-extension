// ============================================
// 有看投锦囊监控 - 持仓双列网格模块 (window.YKT_UI.positionsPanel)
// 在持个股与今日清仓个股共用完全一致的卡片布局，通过色彩、Alpha透明度与标签区分
// ============================================

(function (global) {
  const YKT_UI = (global.YKT_UI = global.YKT_UI || {});

  const COPY_FEEDBACK_MS = 1200;
  const copyFeedbackTimers = new WeakMap();

  const COPY_ICON_SVG =
    '<svg class="icon-copy" viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.6" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">' +
    '<rect x="5.5" y="5.5" width="8" height="8" rx="1.5"></rect>' +
    '<path d="M10.5 5.5V3.8c0-.72-.58-1.3-1.3-1.3H3.8c-.72 0-1.3.58-1.3 1.3v5.4c0 .72.58 1.3 1.3 1.3H5.5"></path>' +
    '</svg>';

  const CHECK_ICON_SVG =
    '<svg class="icon-check" viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">' +
    '<path d="M3.2 8.4l3.1 3.1 6.5-6.6"></path>' +
    '</svg>';

  function getUtils() {
    if (!YKT_UI.utils) {
      throw new Error('[YKT_UI.positionsPanel] Missing window.YKT_UI.utils');
    }
    return YKT_UI.utils;
  }

  function isClearedPosition(position) {
    if (!position) return true;
    const weight = Number(position.weight) || 0;
    return Boolean(position.isCleared) || weight <= 0;
  }

  function findTodayCloseTradeFromState(position, jinNangId, appState) {
    const utils = getUtils();
    const shortCode = utils.normalizeShortStockCode(position?.stockCode || position?.stockId);
    if (!shortCode) return null;

    const jnKey = String(jinNangId ?? '');
    const todayTrades = appState?.todayTrades?.[jnKey];
    if (!Array.isArray(todayTrades) || todayTrades.length === 0) return null;

    const matched = todayTrades
      .filter(t => t && utils.normalizeShortStockCode(t.stockCode || t.stockId) === shortCode)
      .sort((a, b) => (Number(b.tradeTime) || 0) - (Number(a.tradeTime) || 0));

    return matched.find(t => t.tradeCategory === 'close' || /卖|清仓/.test(String(t.tradeType || ''))) || null;
  }

  function isClearedTodayPosition(position, jinNangId, appState) {
    if (!isClearedPosition(position)) return false;
    if (position.isClearedToday === false) return false;
    if (position.isClearedToday === true) return true;

    const utils = getUtils();
    const jnKey = String(jinNangId ?? '');
    const todayStart = utils.getBeijingTodayStart(appState?.nowMs);

    if (typeof position.closedAt === 'number' && position.closedAt > 0) {
      return position.closedAt >= todayStart;
    }

    const matchedTodayClose = findTodayCloseTradeFromState(position, jnKey, appState);
    if (matchedTodayClose) return true;

    const fetchedAt = Number(appState?.fetchedAtMap?.[jnKey]) || 0;
    if (fetchedAt > 0) {
      return fetchedAt >= todayStart;
    }
    return true;
  }

  /**
   * 计算在持个股盈亏比例及语义状态（若 gainLoss 被脱敏/缺失，则回退现价与成本价差）
   */
  function computePositionPnL(position) {
    const utils = getUtils();
    const rawVal = position?.gainLoss;
    const normalizedInput =
      typeof rawVal === 'number' && Number.isFinite(rawVal)
        ? `${rawVal.toFixed(2)}%`
        : rawVal;

    const parsed = utils.parseSignedPercent(normalizedInput, '--');
    if (parsed.valid) {
      return parsed;
    }

    const currentPrice = parseFloat(position?.currentPrice);
    const costBasis = parseFloat(position?.costBasis);
    if (
      Number.isFinite(currentPrice) &&
      currentPrice > 0 &&
      Number.isFinite(costBasis) &&
      costBasis > 0
    ) {
      const diffPct = ((currentPrice - costBasis) / costBasis) * 100;
      return utils.parseSignedPercent(`${diffPct.toFixed(2)}%`, '--');
    }

    return {
      valid: false,
      num: NaN,
      state: 'flat',
      className: 'flat',
      display: parsed.display || '--',
    };
  }

  function formatPriceChipValue(price, stockCode) {
    const utils = getUtils();
    if (price === null || price === undefined || price === '') return '--';
    const num = typeof price === 'number' ? price : parseFloat(price);
    if (!Number.isFinite(num) || num <= 0) return '--';
    return `¥${utils.formatStockPrice(price, stockCode)}`;
  }

  function formatClearedTotalGainLoss(totalGainLossVal) {
    const num = Number(totalGainLossVal) || 0;
    if (Math.abs(num) < 1e-9) {
      return { state: 'flat', className: 'flat', display: '0元' };
    }
    const state = num > 0 ? 'profit' : 'loss';
    const className = num > 0 ? 'positive' : 'negative';
    const sign = num > 0 ? '+' : '';
    const abs = Math.abs(num);

    if (abs >= 100000000) {
      return { state, className, display: `${sign}${(num / 100000000).toFixed(2)}亿` };
    }
    if (abs >= 10000) {
      return { state, className, display: `${sign}${(num / 10000).toFixed(1)}万` };
    }
    if (abs < 1) {
      return { state, className, display: `${sign}${num.toFixed(2)}元` };
    }
    return { state, className, display: `${sign}${num.toFixed(0)}元` };
  }

  function sortActivePositions(activePositions, sortBy = 'weight') {
    const decorated = activePositions.map((pos, idx) => ({
      pos,
      idx,
      weight: Number(pos?.weight) || 0,
      pnl: computePositionPnL(pos),
    }));

    decorated.sort((a, b) => {
      if (sortBy === 'pnl') {
        const aScore = a.pnl.valid ? a.pnl.num : -Infinity;
        const bScore = b.pnl.valid ? b.pnl.num : -Infinity;
        if (bScore !== aScore) return bScore - aScore;
        if (b.weight !== a.weight) return b.weight - a.weight;
        return a.idx - b.idx;
      }

      if (b.weight !== a.weight) return b.weight - a.weight;
      const aScore = a.pnl.valid ? a.pnl.num : -Infinity;
      const bScore = b.pnl.valid ? b.pnl.num : -Infinity;
      if (bScore !== aScore) return bScore - aScore;
      return a.idx - b.idx;
    });

    return decorated.map(item => item.pos);
  }

  function renderActivePositionCard(position, jinNangId, appState) {
    const utils = getUtils();
    const { escapeHtml, isPositionOpenedToday, parseSignedPercent } = utils;

    const weight = Math.max(0, Number(position?.weight) || 0);
    const stockName = position?.stockName || '未知';
    const stockCode = String(position?.stockCode || '').trim();
    const industry = String(position?.industry || '').trim();
    const isNewToday = isPositionOpenedToday(position, jinNangId, appState);
    const pnl = computePositionPnL(position);
    const dayPnl = parseSignedPercent(position?.dayChange, '--');

    const currentPriceDisplay = formatPriceChipValue(position?.currentPrice, stockCode);
    const costBasisDisplay = formatPriceChipValue(position?.costBasis, stockCode);
    const hasPriceInfo = currentPriceDisplay !== '--' || costBasisDisplay !== '--';

    const copyBtnHtml = stockCode
      ? `<button type="button" class="copy-stock-btn" data-copy-code="${escapeHtml(stockCode)}" title="复制股票代码" aria-label="复制股票代码">${COPY_ICON_SVG}${CHECK_ICON_SVG}<span class="copy-feedback-tip" aria-hidden="true">已复制</span></button>`
      : '';

    const newTagHtml = isNewToday
      ? '<span class="new-position-tag" title="今日建仓">新</span>'
      : '';

    const industryTagHtml = industry
      ? `<span class="stock-industry-tag" title="${escapeHtml(industry)}">${escapeHtml(industry)}</span>`
      : '';

    const hoverPriceHtml = hasPriceInfo
      ? `<div class="pos-hover-price-tip" role="tooltip">` +
          `<span class="price-tip-item"><span class="price-tip-label">现价</span><span class="price-tip-val">${escapeHtml(currentPriceDisplay)}</span></span>` +
          `<span class="price-tip-sep">·</span>` +
          `<span class="price-tip-item"><span class="price-tip-label">成本</span><span class="price-tip-val">${escapeHtml(costBasisDisplay)}</span></span>` +
        `</div>`
      : '';

    return `
      <div class="ykt-position-card active-holding is-${pnl.state}" data-stock="${escapeHtml(stockCode)}">
        ${hoverPriceHtml}
        <div class="pos-row-primary">
          <span class="stock-title-group">
            <span class="stock-name" title="${escapeHtml(stockName)}">${escapeHtml(stockName)}</span>
            ${newTagHtml}
          </span>
          <span class="weight-pill">仓位${weight.toFixed(1)}%</span>
        </div>
        <div class="pos-row-meta">
          <span class="stock-code-group">
            <span class="stock-code">${escapeHtml(stockCode || '--')}</span>
            ${copyBtnHtml}
          </span>
          ${industryTagHtml ? `<span class="pos-tags-right">${industryTagHtml}</span>` : ''}
        </div>
        <div class="pos-metrics-row">
          <div class="pos-metric-col">
            <span class="pos-metric-label">持仓盈亏</span>
            <span class="pos-metric-val gain-loss ${pnl.className}">${escapeHtml(pnl.display)}</span>
          </div>
          <div class="pos-metric-divider" aria-hidden="true"></div>
          <div class="pos-metric-col is-right">
            <span class="pos-metric-label">今日涨跌</span>
            <span class="pos-metric-val ${dayPnl.className}">${escapeHtml(dayPnl.display)}</span>
          </div>
        </div>
      </div>
    `;
  }

  function renderClearedPositionCard(position, jinNangId, appState) {
    const utils = getUtils();
    const { escapeHtml, parseSignedPercent } = utils;

    const stockName = position?.stockName || '未知';
    const stockCode = String(position?.stockCode || '').trim();
    const industry = String(position?.industry || '').trim();

    const closeTrade = findTodayCloseTradeFromState(position, jinNangId, appState);
    const rawClosedPl = position?.closedPlScale || closeTrade?.pl || null;
    const parsedPlPct = parseSignedPercent(rawClosedPl, '--');
    const yuanPnl = formatClearedTotalGainLoss(position?.totalGainLoss);

    // 优先展示百分比清仓盈亏（与在持卡片单位完全一致），若缺失或0%且存在累计盈亏金额则回退金额
    const usePctDisplay =
      parsedPlPct.valid && (Math.abs(parsedPlPct.num) > 1e-9 || Math.abs(Number(position?.totalGainLoss) || 0) < 1e-9);
    const realizedDisplay = usePctDisplay ? parsedPlPct.display : yuanPnl.display;
    const realizedClass = usePctDisplay ? parsedPlPct.className : yuanPnl.className;

    const dayPnl = parseSignedPercent(position?.dayChange, '--');

    const closePriceVal = formatPriceChipValue(position?.closePrice || closeTrade?.price, stockCode);
    const currentPriceVal = formatPriceChipValue(position?.currentPrice, stockCode);

    const tipItems = [];
    if (closePriceVal !== '--') {
      tipItems.push(`<span class="price-tip-item"><span class="price-tip-label">清仓</span><span class="price-tip-val">${escapeHtml(closePriceVal)}</span></span>`);
    }
    if (currentPriceVal !== '--') {
      tipItems.push(`<span class="price-tip-item"><span class="price-tip-label">现价</span><span class="price-tip-val">${escapeHtml(currentPriceVal)}</span></span>`);
    }
    if (tipItems.length < 2 && yuanPnl.display && usePctDisplay) {
      tipItems.push(`<span class="price-tip-item"><span class="price-tip-label">盈亏</span><span class="price-tip-val">${escapeHtml(yuanPnl.display)}</span></span>`);
    }

    const hoverPriceHtml = tipItems.length > 0
      ? `<div class="pos-hover-price-tip" role="tooltip">${tipItems.join('<span class="price-tip-sep">·</span>')}</div>`
      : '';

    const copyBtnHtml = stockCode
      ? `<button type="button" class="copy-stock-btn" data-copy-code="${escapeHtml(stockCode)}" title="复制股票代码" aria-label="复制股票代码">${COPY_ICON_SVG}${CHECK_ICON_SVG}<span class="copy-feedback-tip" aria-hidden="true">已复制</span></button>`
      : '';

    const industryTagHtml = industry
      ? `<span class="stock-industry-tag" title="${escapeHtml(industry)}">${escapeHtml(industry)}</span>`
      : '';

    return `
      <div class="ykt-position-card active-holding is-cleared" data-stock="${escapeHtml(stockCode)}">
        ${hoverPriceHtml}
        <div class="pos-row-primary">
          <span class="stock-title-group">
            <span class="stock-name" title="${escapeHtml(stockName)}">${escapeHtml(stockName)}</span>
          </span>
          <span class="cleared-pill" title="今日已清仓">今日清仓</span>
        </div>
        <div class="pos-row-meta">
          <span class="stock-code-group">
            <span class="stock-code">${escapeHtml(stockCode || '--')}</span>
            ${copyBtnHtml}
          </span>
          ${industryTagHtml ? `<span class="pos-tags-right">${industryTagHtml}</span>` : ''}
        </div>
        <div class="pos-metrics-row">
          <div class="pos-metric-col">
            <span class="pos-metric-label">清仓盈亏</span>
            <span class="pos-metric-val gain-loss ${realizedClass}">${escapeHtml(realizedDisplay)}</span>
          </div>
          <div class="pos-metric-divider" aria-hidden="true"></div>
          <div class="pos-metric-col is-right">
            <span class="pos-metric-label">今日涨跌</span>
            <span class="pos-metric-val ${dayPnl.className}">${escapeHtml(dayPnl.display)}</span>
          </div>
        </div>
      </div>
    `;
  }

  function renderPositionCard(position, jinNangId, appState) {
    if (isClearedPosition(position)) {
      return renderClearedPositionCard(position, jinNangId, appState);
    }
    return renderActivePositionCard(position, jinNangId, appState);
  }

  function renderPositionsSection(positions, jinNangId, appState) {
    const { escapeHtml } = getUtils();
    const jnKey = String(jinNangId ?? '');
    const safeId = escapeHtml(jnKey);

    if (!Array.isArray(positions) || positions.length === 0) {
      return `
        <div class="ykt-block ykt-positions-block" data-jinnang="${safeId}">
          <div class="ykt-empty-state">暂无持仓数据</div>
        </div>
      `;
    }

    const rawActive = positions.filter(p => p && !isClearedPosition(p));
    const activePositions = sortActivePositions(rawActive, 'weight');
    const todayClearedPositions = positions.filter(p => p && isClearedTodayPosition(p, jnKey, appState));

    if (activePositions.length === 0 && todayClearedPositions.length === 0) {
      return `
        <div class="ykt-block ykt-positions-block" data-jinnang="${safeId}">
          <div class="ykt-empty-state ykt-empty-holding">当前空仓</div>
        </div>
      `;
    }

    const cardsHtml = [
      ...activePositions.map(pos => renderActivePositionCard(pos, jnKey, appState)),
      ...todayClearedPositions.map(pos => renderClearedPositionCard(pos, jnKey, appState)),
    ].join('');

    return `
      <div class="ykt-block ykt-positions-block" data-jinnang="${safeId}">
        <div class="ykt-positions-grid">
          ${cardsHtml}
        </div>
      </div>
    `;
  }

  function handlePositionsClick(target, e, _appState, callbacks) {
    const el =
      target && typeof target.closest === 'function'
        ? target
        : target?.parentElement;
    if (!el || typeof el.closest !== 'function') {
      return false;
    }

    // 1. 复制股票代码微按钮（阻止冒泡，不触发雪球跳转）
    const copyBtn = el.closest('.copy-stock-btn');
    if (copyBtn) {
      if (e && typeof e.preventDefault === 'function') e.preventDefault();
      if (e && typeof e.stopPropagation === 'function') e.stopPropagation();

      const code = String(
        copyBtn.dataset?.copyCode || copyBtn.getAttribute?.('data-copy-code') || ''
      ).trim();

      if (code) {
        const clipboard = global.navigator?.clipboard || (typeof navigator !== 'undefined' ? navigator.clipboard : null);
        if (clipboard && typeof clipboard.writeText === 'function') {
          Promise.resolve(clipboard.writeText(code)).catch(() => {});
        }
      }

      copyBtn.classList?.add('copied');
      if (typeof copyBtn.setAttribute === 'function') {
        copyBtn.setAttribute('title', '已复制');
        copyBtn.setAttribute('aria-label', '已复制');
      }

      const prevTimer = copyFeedbackTimers.get(copyBtn);
      if (prevTimer) clearTimeout(prevTimer);

      const timer = setTimeout(() => {
        copyBtn.classList?.remove('copied');
        if (typeof copyBtn.setAttribute === 'function') {
          copyBtn.setAttribute('title', '复制股票代码');
          copyBtn.setAttribute('aria-label', '复制股票代码');
        }
        copyFeedbackTimers.delete(copyBtn);
      }, COPY_FEEDBACK_MS);

      if (typeof timer === 'object' && typeof timer.unref === 'function') {
        timer.unref();
      }
      copyFeedbackTimers.set(copyBtn, timer);

      return true;
    }

    // 2. 在持或今日清仓个股卡片点击 -> 打开雪球行情
    const stockCard = el.closest('.ykt-position-card');
    if (stockCard) {
      const stockCode = String(
        stockCard.dataset?.stock || stockCard.getAttribute?.('data-stock') || ''
      ).trim();
      if (stockCode && typeof callbacks?.onOpenStock === 'function') {
        callbacks.onOpenStock(stockCode);
      }
      return true;
    }

    return false;
  }

  YKT_UI.positionsPanel = {
    renderPositionsSection,
    renderPositionCard,
    handlePositionsClick,
    computePositionPnL,
    sortActivePositions,
  };
})(typeof window !== 'undefined' ? window : globalThis);
