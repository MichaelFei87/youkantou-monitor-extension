// ============================================
// 有看投锦囊监控 - 当前持仓与已清仓面板模块 (window.YKT_UI.positionsPanel)
// ============================================

(function (global) {
  const YKT_UI = (global.YKT_UI = global.YKT_UI || {});

  const COPY_FEEDBACK_MS = 1200;
  const copyFeedbackTimers = new WeakMap();
  const lastRenderedPositions = new Map();

  const COPY_ICON_SVG =
    '<svg class="icon-copy" viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.6" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">' +
    '<rect x="5.5" y="5.5" width="8" height="8" rx="1.5"></rect>' +
    '<path d="M10.5 5.5V3.8c0-.72-.58-1.3-1.3-1.3H3.8c-.72 0-1.3.58-1.3 1.3v5.4c0 .72.58 1.3 1.3 1.3H5.5"></path>' +
    '</svg>';

  const CHECK_ICON_SVG =
    '<svg class="icon-check" viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">' +
    '<path d="M3.2 8.4l3.1 3.1 6.5-6.6"></path>' +
    '</svg>';

  const EXTERNAL_JUMP_SVG =
    '<svg viewBox="0 0 12 12" fill="none" stroke="currentColor" stroke-width="1.6" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">' +
    '<path d="M3.5 8.5L8.5 3.5M4.5 3.5h4v4"></path>' +
    '</svg>';

  const CHEVRON_DOWN_SVG =
    '<svg class="ykt-cleared-chevron" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">' +
    '<path d="M19 9l-7 7-7-7"></path>' +
    '</svg>';

  function getUtils() {
    if (!YKT_UI.utils) {
      throw new Error('[YKT_UI.positionsPanel] Missing window.YKT_UI.utils');
    }
    return YKT_UI.utils;
  }

  function ensureUiState(appState) {
    if (!appState || typeof appState !== 'object') {
      return { positionSortBy: {}, clearedExpanded: {} };
    }
    if (!appState.uiState || typeof appState.uiState !== 'object') {
      appState.uiState = {};
    }
    if (!appState.uiState.positionSortBy || typeof appState.uiState.positionSortBy !== 'object') {
      appState.uiState.positionSortBy = {};
    }
    if (!appState.uiState.clearedExpanded || typeof appState.uiState.clearedExpanded !== 'object') {
      appState.uiState.clearedExpanded = {};
    }
    return appState.uiState;
  }

  function isClearedPosition(position) {
    if (!position) return true;
    const weight = Number(position.weight) || 0;
    return Boolean(position.isCleared) || weight <= 0;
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
    const { escapeHtml, isPositionOpenedToday } = utils;

    const weight = Math.max(0, Number(position?.weight) || 0);
    const barWidth = Math.min(weight, 100);
    const stockName = position?.stockName || '未知';
    const stockCode = String(position?.stockCode || '').trim();
    const industry = String(position?.industry || '').trim();
    const isNewToday = isPositionOpenedToday(position, jinNangId, appState);
    const pnl = computePositionPnL(position);

    const currentPriceDisplay = formatPriceChipValue(position?.currentPrice, stockCode);
    const costBasisDisplay = formatPriceChipValue(position?.costBasis, stockCode);

    const copyBtnHtml = stockCode
      ? `<button type="button" class="copy-stock-btn" data-copy-code="${escapeHtml(stockCode)}" title="复制股票代码" aria-label="复制股票代码">${COPY_ICON_SVG}${CHECK_ICON_SVG}<span class="copy-feedback-tip" aria-hidden="true">已复制</span></button>`
      : '';

    const newTagHtml = isNewToday
      ? '<span class="new-position-tag">新建仓</span>'
      : '';

    const industryTagHtml = industry
      ? `<span class="stock-industry-tag" title="${escapeHtml(industry)}">${escapeHtml(industry)}</span>`
      : '';

    return `
      <div class="ykt-position-card active-holding is-${pnl.state}" data-stock="${escapeHtml(stockCode)}">
        <div class="pos-row-primary">
          <span class="stock-name" title="${escapeHtml(stockName)}">${escapeHtml(stockName)}</span>
          <span class="gain-loss-hero gain-loss ${pnl.className}">${escapeHtml(pnl.display)}</span>
        </div>
        <div class="pos-row-meta">
          <span class="stock-code-group">
            <span class="stock-code">${escapeHtml(stockCode || '--')}</span>
            ${copyBtnHtml}
          </span>
          ${newTagHtml}
          ${industryTagHtml}
        </div>
        <div class="price-compare-row">
          <span class="price-compare-item">
            <span class="price-compare-label">现价</span>
            <span class="price-compare-val">${escapeHtml(currentPriceDisplay)}</span>
          </span>
          <span class="price-compare-item">
            <span class="price-compare-label">成本</span>
            <span class="price-compare-val">${escapeHtml(costBasisDisplay)}</span>
          </span>
        </div>
        <div class="weight-footer">
          <div class="weight-bar">
            <div class="weight-fill" style="width: ${barWidth}%"></div>
          </div>
          <div class="weight-meta-row">
            <span class="weight-text">仓位 ${weight.toFixed(1)}%</span>
            <span class="xueqiu-jump-indicator" aria-hidden="true">
              <span>雪球</span>
              ${EXTERNAL_JUMP_SVG}
            </span>
          </div>
        </div>
      </div>
    `;
  }

  function renderClearedPositionCard(position) {
    const { escapeHtml } = getUtils();
    const stockName = position?.stockName || '未知';
    const stockCode = String(position?.stockCode || '').trim();
    const industry = String(position?.industry || '').trim();
    const pnl = formatClearedTotalGainLoss(position?.totalGainLoss);

    const industryHtml = industry
      ? `<span class="stock-industry-tag" title="${escapeHtml(industry)}">${escapeHtml(industry)}</span>`
      : '';

    return `
      <div class="ykt-position-card cleared" data-stock="${escapeHtml(stockCode)}">
        <div class="cleared-left">
          <span class="cleared-tag">已清仓</span>
          <span class="stock-name" title="${escapeHtml(stockName)}">${escapeHtml(stockName)}</span>
          ${stockCode ? `<span class="stock-code">${escapeHtml(stockCode)}</span>` : ''}
          ${industryHtml}
        </div>
        <div class="cleared-right">
          <span class="cleared-pnl-label">累计</span>
          <span class="gain-loss ${pnl.className}">${escapeHtml(pnl.display)}</span>
        </div>
      </div>
    `;
  }

  function renderPositionCard(position, jinNangId, appState) {
    if (isClearedPosition(position)) {
      return renderClearedPositionCard(position);
    }
    return renderActivePositionCard(position, jinNangId, appState);
  }

  function renderClearedSection(clearedPositions, safeId, isExpanded) {
    if (!clearedPositions || clearedPositions.length === 0) return '';

    let winCount = 0;
    let lossCount = 0;
    for (const pos of clearedPositions) {
      const val = Number(pos?.totalGainLoss) || 0;
      if (val > 0) winCount += 1;
      else if (val < 0) lossCount += 1;
    }

    const listHtml = isExpanded
      ? `<div class="ykt-cleared-list">
          ${clearedPositions.map(pos => renderClearedPositionCard(pos)).join('')}
        </div>`
      : '';

    return `
      <div class="ykt-cleared-section">
        <button
          type="button"
          class="ykt-cleared-toggle ${isExpanded ? 'is-expanded' : ''}"
          data-action="toggle-cleared"
          data-jinnang="${safeId}"
          aria-expanded="${isExpanded ? 'true' : 'false'}"
        >
          <span class="ykt-cleared-toggle-left">
            <span class="ykt-cleared-title">已清仓 (${clearedPositions.length})</span>
            <span class="ykt-cleared-wl-pill">
              <span class="wl-win ${winCount > 0 ? 'has-val' : ''}">${winCount}盈</span>
              <span class="wl-sep">·</span>
              <span class="wl-loss ${lossCount > 0 ? 'has-val' : ''}">${lossCount}亏</span>
            </span>
          </span>
          <span class="ykt-cleared-toggle-right">
            <span>${isExpanded ? '收起' : '展开'}</span>
            ${CHEVRON_DOWN_SVG}
          </span>
        </button>
        ${listHtml}
      </div>
    `;
  }

  function renderPositionsSection(positions, jinNangId, appState) {
    const { escapeHtml } = getUtils();
    const jnKey = String(jinNangId ?? '');
    const safeId = escapeHtml(jnKey);

    if (Array.isArray(positions)) {
      lastRenderedPositions.set(jnKey, positions);
    } else {
      lastRenderedPositions.delete(jnKey);
    }

    if (!Array.isArray(positions) || positions.length === 0) {
      return `
        <div class="ykt-block ykt-positions-block" data-jinnang="${safeId}">
          <div class="ykt-positions-header">
            <div class="ykt-positions-heading-left">
              <div class="ykt-section-title">当前持仓</div>
            </div>
          </div>
          <div class="ykt-empty-state">暂无持仓数据</div>
        </div>
      `;
    }

    const rawActive = positions.filter(p => p && !isClearedPosition(p));
    const clearedPositions = positions.filter(p => p && isClearedPosition(p));

    const sortBy = appState?.uiState?.positionSortBy?.[jnKey] === 'pnl' ? 'pnl' : 'weight';
    const activePositions = sortActivePositions(rawActive, sortBy);

    const totalWeight = activePositions.reduce((sum, pos) => sum + (Number(pos.weight) || 0), 0);
    const gaugeWidth = Math.max(0, Math.min(totalWeight, 100));

    const explicitExpanded = appState?.uiState?.clearedExpanded?.[jnKey];
    const isClearedExpanded =
      typeof explicitExpanded === 'boolean'
        ? explicitExpanded
        : activePositions.length === 0;

    const sortTabsHtml =
      activePositions.length > 1
        ? `<div class="ykt-pos-sort-tabs" role="tablist" aria-label="持仓排序">
            <button
              type="button"
              class="ykt-pos-sort-btn ${sortBy === 'weight' ? 'active' : ''}"
              data-action="sort-positions"
              data-sort="weight"
              data-jinnang="${safeId}"
              aria-pressed="${sortBy === 'weight' ? 'true' : 'false'}"
            >按仓位</button>
            <button
              type="button"
              class="ykt-pos-sort-btn ${sortBy === 'pnl' ? 'active' : ''}"
              data-action="sort-positions"
              data-sort="pnl"
              data-jinnang="${safeId}"
              aria-pressed="${sortBy === 'pnl' ? 'true' : 'false'}"
            >按盈亏</button>
          </div>`
        : '';

    const activeHtml =
      activePositions.length > 0
        ? `<div class="ykt-positions-grid">
            ${activePositions.map(pos => renderActivePositionCard(pos, jnKey, appState)).join('')}
          </div>`
        : '<div class="ykt-empty-state ykt-empty-holding">当前空仓</div>';

    const clearedHtml = renderClearedSection(clearedPositions, safeId, isClearedExpanded);

    return `
      <div class="ykt-block ykt-positions-block" data-jinnang="${safeId}">
        <div class="ykt-positions-header">
          <div class="ykt-positions-heading-left">
            <div class="ykt-section-title">当前持仓</div>
            <div class="ykt-section-stats">
              <span>${activePositions.length}只 · ${totalWeight.toFixed(1)}%</span>
              <span class="ykt-total-weight-gauge" title="总仓位 ${totalWeight.toFixed(1)}%">
                <span class="ykt-total-weight-gauge-fill" style="width: ${gaugeWidth.toFixed(1)}%"></span>
              </span>
            </div>
          </div>
          ${sortTabsHtml}
        </div>
        ${activeHtml}
        ${clearedHtml}
      </div>
    `;
  }

  function resolveJinNangIdFromTarget(actionEl, blockEl) {
    return String(
      actionEl?.dataset?.jinnang ||
        actionEl?.getAttribute?.('data-jinnang') ||
        blockEl?.dataset?.jinnang ||
        blockEl?.getAttribute?.('data-jinnang') ||
        actionEl?.closest?.('.jinnang-section')?.dataset?.id ||
        ''
    );
  }

  function getPositionsForJinNang(jnId, appState) {
    if (Array.isArray(appState?.positions?.[jnId])) {
      return appState.positions[jnId];
    }
    return lastRenderedPositions.get(jnId) || [];
  }

  function handlePositionsClick(target, e, appState, callbacks) {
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

    // 2. 持仓排序切换（按仓位 / 按盈亏）
    const sortBtn = el.closest('[data-action="sort-positions"]');
    if (sortBtn) {
      if (e && typeof e.preventDefault === 'function') e.preventDefault();
      if (e && typeof e.stopPropagation === 'function') e.stopPropagation();

      const blockEl = sortBtn.closest('.ykt-positions-block');
      const jnId = resolveJinNangIdFromTarget(sortBtn, blockEl);
      if (!jnId) return true;

      const rawSort = sortBtn.dataset?.sort || sortBtn.getAttribute?.('data-sort');
      const nextSort = rawSort === 'pnl' ? 'pnl' : 'weight';
      const uiState = ensureUiState(appState);
      uiState.positionSortBy[jnId] = nextSort;

      if (blockEl) {
        const positions = getPositionsForJinNang(jnId, appState);
        blockEl.outerHTML = renderPositionsSection(positions, jnId, appState);
      }
      return true;
    }

    // 3. 已清仓折叠手风琴切换
    const toggleBtn = el.closest('[data-action="toggle-cleared"]');
    if (toggleBtn) {
      if (e && typeof e.preventDefault === 'function') e.preventDefault();
      if (e && typeof e.stopPropagation === 'function') e.stopPropagation();

      const blockEl = toggleBtn.closest('.ykt-positions-block');
      const jnId = resolveJinNangIdFromTarget(toggleBtn, blockEl);
      if (!jnId) return true;

      const uiState = ensureUiState(appState);
      const positions = getPositionsForJinNang(jnId, appState);

      let currentExpanded;
      if (typeof uiState.clearedExpanded[jnId] === 'boolean') {
        currentExpanded = uiState.clearedExpanded[jnId];
      } else if (typeof toggleBtn.getAttribute === 'function' && toggleBtn.getAttribute('aria-expanded') !== null) {
        currentExpanded = toggleBtn.getAttribute('aria-expanded') === 'true';
      } else {
        const activeCount = positions.filter(p => p && !isClearedPosition(p)).length;
        currentExpanded = activeCount === 0;
      }

      uiState.clearedExpanded[jnId] = !currentExpanded;

      if (blockEl) {
        blockEl.outerHTML = renderPositionsSection(positions, jnId, appState);
      }
      return true;
    }

    // 4. 在持或已清仓个股卡片点击 -> 打开雪球行情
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
