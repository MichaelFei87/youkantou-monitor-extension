// ============================================
// 有看投锦囊监控 - 多投顾共识持仓列表模块 (window.YKT_UI.consensusPanel)
// 当个股被至少 2 位不同作者同时持有时展示共识列表（持有作者数、各自成本、盈亏状态）
// ============================================

(function (global) {
  const YKT_UI = (global.YKT_UI = global.YKT_UI || {});

  const COPY_FEEDBACK_MS = 1200;
  const copyFeedbackTimers = new WeakMap();

  const CONSENSUS_ICON_SVG =
    '<svg class="ykt-consensus-icon" viewBox="0 0 20 20" fill="none" stroke="currentColor" stroke-width="1.75" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">' +
      '<circle cx="7.5" cy="6.5" r="2.6"></circle>' +
      '<path d="M2.8 15.5c.6-2.5 2.4-3.9 4.7-3.9s4.1 1.4 4.7 3.9"></path>' +
      '<circle cx="13.8" cy="7.2" r="2.1"></circle>' +
      '<path d="M13.6 11.8c1.7.2 3 1.4 3.6 3.5"></path>' +
    '</svg>';

  const CHEVRON_SVG =
    '<svg class="ykt-consensus-chevron" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">' +
      '<path d="M19 9l-7 7-7-7"></path>' +
    '</svg>';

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
      throw new Error('[YKT_UI.consensusPanel] Missing window.YKT_UI.utils');
    }
    return YKT_UI.utils;
  }

  function formatPrice(val, stockCode) {
    const utils = getUtils();
    const num = Number(val);
    if (!Number.isFinite(num) || num <= 0) return '--';
    return `¥${utils.formatStockPrice(num, stockCode)}`;
  }

  function getProfitabilityLabel(pnlState) {
    if (pnlState === 'profit') return '盈利';
    if (pnlState === 'loss') return '亏损';
    if (pnlState === 'flat') return '持平';
    return '';
  }

  function buildProfitRatioSummary(stock) {
    const total = Number(stock?.authorCount) || 0;
    const prof = Number(stock?.profitAuthorCount) || 0;
    const loss = Number(stock?.lossAuthorCount) || 0;
    const flat = Number(stock?.flatAuthorCount) || 0;
    const knownTotal = prof + loss + flat;
    if (total <= 0 || knownTotal <= 0) return '';
    if (prof === total) {
      return { text: '全员盈利', className: 'is-profit' };
    }
    if (loss === total) {
      return { text: '全员亏损', className: 'is-loss' };
    }
    const parts = [];
    if (prof > 0) parts.push(`${prof}盈`);
    if (loss > 0) parts.push(`${loss}亏`);
    if (flat > 0) parts.push(`${flat}平`);
    return {
      text: parts.join(''),
      className: prof > loss ? 'is-profit' : (loss > prof ? 'is-loss' : 'is-flat'),
    };
  }

  function renderHolderRow(holder, stockCode) {
    const { escapeHtml, parseSignedPercent } = getUtils();
    const authorName = String(holder?.authorName || '未知').trim();
    const costDisplay = formatPrice(holder?.costBasis, stockCode);
    const parsedPnl = parseSignedPercent(holder?.gainLoss, '--');
    const state = parsedPnl.valid ? (holder?.pnlState || parsedPnl.state || 'flat') : 'unknown';
    const stateLabel = getProfitabilityLabel(state);
    const jnCount = Number(holder?.jinNangCount) || 1;
    const jnNames = Array.isArray(holder?.jinNangNames) ? holder.jinNangNames.filter(Boolean) : [];
    const tooltip = jnNames.length > 0
      ? `${authorName}：${jnNames.join('、')}`
      : authorName;

    const multiTagHtml = jnCount > 1
      ? `<span class="ykt-consensus-multi-jn" title="${escapeHtml(tooltip)}">${jnCount}锦囊</span>`
      : '';

    const statePillHtml = stateLabel
      ? `<span class="ykt-consensus-profit-pill is-${escapeHtml(state)}">${escapeHtml(stateLabel)}</span>`
      : '';

    return (
      `<div class="ykt-consensus-holder-row" title="${escapeHtml(tooltip)}">` +
        '<span class="ykt-consensus-holder-name-wrap">' +
          `<span class="ykt-consensus-holder-name">${escapeHtml(authorName)}</span>` +
          multiTagHtml +
        '</span>' +
        `<span class="ykt-consensus-holder-cost"><span class="ykt-consensus-cost-label">成本</span> ${escapeHtml(costDisplay)}</span>` +
        '<span class="ykt-consensus-holder-pnl">' +
          statePillHtml +
          `<span class="ykt-consensus-pnl-val is-${escapeHtml(state === 'unknown' ? 'flat' : state)}">${escapeHtml(parsedPnl.display)}</span>` +
        '</span>' +
      '</div>'
    );
  }

  function renderConsensusStockItem(stock, todayStart) {
    const { escapeHtml, parseSignedPercent } = getUtils();
    const stockCode = String(stock?.stockCode || '').trim();
    const stockName = String(stock?.stockName || '未知').trim();
    const industry = String(stock?.industry || '').trim();
    const authorCount = Number(stock?.authorCount) || 0;
    const currentPriceDisplay = formatPrice(stock?.currentPrice, stockCode);
    const avgCostDisplay = formatPrice(stock?.avgCostBasis, stockCode);
    const dayPnl = parseSignedPercent(stock?.dayChange, '--');
    const ratio = buildProfitRatioSummary(stock);
    const isNewToday = Boolean(todayStart > 0 && Number(stock?.enteredAt) >= todayStart);

    const copyBtnHtml = stockCode
      ? `<button type="button" class="copy-stock-btn ykt-consensus-copy-btn" data-copy-code="${escapeHtml(stockCode)}" title="复制股票代码" aria-label="复制股票代码">${COPY_ICON_SVG}${CHECK_ICON_SVG}<span class="copy-feedback-tip" aria-hidden="true">已复制</span></button>`
      : '';

    const newBadgeHtml = isNewToday
      ? '<span class="ykt-consensus-new-tag" title="今日新晋共识">新晋</span>'
      : '';

    const industryHtml = industry
      ? `<span class="ykt-consensus-industry" title="${escapeHtml(industry)}">${escapeHtml(industry)}</span>`
      : '';

    const avgCostHtml = avgCostDisplay !== '--'
      ? `<span class="ykt-consensus-avg-cost">均本 ${escapeHtml(avgCostDisplay)}</span>`
      : '';

    const ratioHtml = ratio
      ? `<span class="ykt-consensus-ratio ${escapeHtml(ratio.className)}">${escapeHtml(ratio.text)}</span>`
      : '';

    const holdersHtml = (Array.isArray(stock?.authors) ? stock.authors : [])
      .map(holder => renderHolderRow(holder, stockCode))
      .join('');

    return (
      `<div class="ykt-consensus-stock" data-stock="${escapeHtml(stockCode)}">` +
        `<div class="ykt-consensus-stock-head" data-stock="${escapeHtml(stockCode)}" title="点击前往雪球查看 ${escapeHtml(stockName)}">` +
          '<div class="ykt-consensus-stock-top">' +
            '<span class="ykt-consensus-stock-title-group">' +
              `<span class="ykt-consensus-stock-name">${escapeHtml(stockName)}</span>` +
              newBadgeHtml +
              '<span class="ykt-consensus-code-wrap">' +
                `<span class="ykt-consensus-stock-code">${escapeHtml(stockCode || '--')}</span>` +
                copyBtnHtml +
              '</span>' +
            '</span>' +
            `<span class="ykt-consensus-count-pill">${authorCount}人持有</span>` +
          '</div>' +
          '<div class="ykt-consensus-stock-sub">' +
            `<span class="ykt-consensus-sub-left">${industryHtml}${avgCostHtml}</span>` +
            '<span class="ykt-consensus-sub-right">' +
              `<span class="ykt-consensus-price">现价 ${escapeHtml(currentPriceDisplay)}</span>` +
              (dayPnl.valid ? `<span class="ykt-consensus-day-chg ${escapeHtml(dayPnl.className)}">${escapeHtml(dayPnl.display)}</span>` : '') +
              ratioHtml +
            '</span>' +
          '</div>' +
        '</div>' +
        `<div class="ykt-consensus-holders">${holdersHtml}</div>` +
      '</div>'
    );
  }

  function renderConsensusSection(consensusStocks, options = {}) {
    const utils = getUtils();
    const { escapeHtml } = utils;
    const list = Array.isArray(consensusStocks) ? consensusStocks : [];
    if (list.length === 0) {
      return '';
    }

    const collapsed = Boolean(options?.collapsed);
    const minAuthors = Number(options?.minAuthors) >= 2 ? Number(options.minAuthors) : 2;
    const todayStart = typeof utils.getBeijingTodayStart === 'function'
      ? utils.getBeijingTodayStart(options?.nowMs)
      : 0;
    const ruleText = `≥${minAuthors}人持有`;

    const itemsHtml = list
      .map(stock => renderConsensusStockItem(stock, todayStart))
      .join('');

    return (
      `<div class="ykt-consensus-card${collapsed ? ' is-collapsed' : ''}">` +
        `<div class="ykt-consensus-header" role="button" tabindex="0" aria-expanded="${!collapsed}" title="点击展开或折叠共识持仓列表">` +
          '<div class="ykt-consensus-header-left">' +
            CONSENSUS_ICON_SVG +
            '<span class="ykt-consensus-title">多投顾共识</span>' +
            `<span class="ykt-consensus-badge">${list.length}只</span>` +
            `<span class="ykt-consensus-rule">${escapeHtml(ruleText)}</span>` +
          '</div>' +
          `<span class="ykt-consensus-toggle-btn" aria-hidden="true">${CHEVRON_SVG}</span>` +
        '</div>' +
        `<div class="ykt-consensus-list${collapsed ? ' hidden' : ''}">${itemsHtml}</div>` +
      '</div>'
    );
  }

  function handleConsensusClick(target, e, callbacks = {}) {
    const el = target && typeof target.closest === 'function'
      ? target
      : target?.parentElement;
    if (!el || typeof el.closest !== 'function') return false;

    // 1. 复制股票代码微按钮
    const copyBtn = el.closest('.ykt-consensus-copy-btn');
    if (copyBtn) {
      e?.preventDefault?.();
      e?.stopPropagation?.();
      const code = String(copyBtn.dataset?.copyCode || copyBtn.getAttribute?.('data-copy-code') || '').trim();
      if (code) {
        const clipboard = global.navigator?.clipboard || (typeof navigator !== 'undefined' ? navigator.clipboard : null);
        if (clipboard && typeof clipboard.writeText === 'function') {
          Promise.resolve(clipboard.writeText(code)).catch(() => {});
        }
      }
      copyBtn.classList?.add('copied');
      copyBtn.setAttribute?.('title', '已复制');
      const prevTimer = copyFeedbackTimers.get(copyBtn);
      if (prevTimer) clearTimeout(prevTimer);
      const timer = setTimeout(() => {
        copyBtn.classList?.remove('copied');
        copyBtn.setAttribute?.('title', '复制股票代码');
        copyFeedbackTimers.delete(copyBtn);
      }, COPY_FEEDBACK_MS);
      if (typeof timer === 'object' && typeof timer.unref === 'function') timer.unref();
      copyFeedbackTimers.set(copyBtn, timer);
      return true;
    }

    // 2. 折叠 / 展开共识持仓卡片
    const header = el.closest('.ykt-consensus-header');
    if (header) {
      e?.preventDefault?.();
      e?.stopPropagation?.();
      callbacks?.onToggleCollapse?.();
      return true;
    }

    // 3. 点击共识个股头部或卡片 -> 打开雪球行情页
    const stockEl = el.closest('.ykt-consensus-stock');
    if (stockEl) {
      const stockCode = String(stockEl.dataset?.stock || stockEl.getAttribute?.('data-stock') || '').trim();
      if (stockCode && typeof callbacks?.onOpenStock === 'function') {
        callbacks.onOpenStock(stockCode);
      }
      return true;
    }

    return false;
  }

  YKT_UI.consensusPanel = {
    renderConsensusSection,
    handleConsensusClick,
  };
})(typeof window !== 'undefined' ? window : globalThis);
