// ============================================
// 有看投锦囊监控 - 账户概览与量化指标看板 (window.YKT_UI.summaryPanel)
// ============================================

(function (global) {
  const YKT_UI = (global.YKT_UI = global.YKT_UI || {});

  const MINI_CHEVRON_SVG =
    '<svg class="ykt-pill-chevron" viewBox="0 0 12 12" fill="none" stroke="currentColor" stroke-width="1.7" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M3 4.5L6 7.5L9 4.5"></path></svg>';

  const CLOSE_ICON_SVG =
    '<svg viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.9" stroke-linecap="round" aria-hidden="true"><path d="M4.5 4.5l7 7M11.5 4.5l-7 7"></path></svg>';

  function getUtils() {
    if (!YKT_UI.utils) {
      throw new Error('[YKT_UI.summaryPanel] Missing window.YKT_UI.utils');
    }
    return YKT_UI.utils;
  }

  function parsePositivePercentMetric(val, { allowNegativeMagnitude = false } = {}) {
    if (val === null || val === undefined) return null;
    const raw = String(val).trim();
    if (!raw || raw === '--' || raw === '-' || raw.includes('*')) return null;
    const cleaned = raw.replace('%', '').replace(/^\+/, '').trim();
    if (!cleaned) return null;
    const num = Number(cleaned);
    if (!Number.isFinite(num)) return null;
    if (allowNegativeMagnitude ? Math.abs(num) < 1e-9 : num <= 1e-9) return null;
    return raw.endsWith('%') ? raw : `${raw}%`;
  }

  function resolvePositionInfo(summary, context, hasSummary) {
    const u = global.YKT_UI && global.YKT_UI.utils;
    if (u && typeof u.resolvePortfolioPosition === 'function' && Array.isArray(context?.positions)) {
      return u.resolvePortfolioPosition(summary, context.positions);
    }

    const fallbackWeight = Number(context && context.totalWeight);
    if (Number.isFinite(fallbackWeight) && fallbackWeight > 0) {
      const pct = Math.min(100, Math.max(0, fallbackWeight));
      return { pct, display: `${pct.toFixed(1)}%` };
    }

    const rawRatio = summary && summary.positionRatio !== undefined && summary.positionRatio !== null
      ? String(summary.positionRatio).trim()
      : '';

    let parsedRatio = NaN;
    if (rawRatio && rawRatio !== '--' && !rawRatio.includes('*')) {
      parsedRatio = Number(rawRatio.replace('%', '').replace(/^\+/, '').trim());
    }

    if (Number.isFinite(parsedRatio) && parsedRatio >= 0) {
      const pct = Math.min(100, Math.max(0, parsedRatio));
      return { pct, display: `${pct.toFixed(1)}%` };
    }

    if (rawRatio.includes('*')) {
      return { pct: 0, display: rawRatio };
    }

    if (hasSummary && Number(summary && summary.totalAsset) > 0) {
      return { pct: 0, display: '0.0%' };
    }

    return { pct: 0, display: '--' };
  }

  function renderTrendSvg(state) {
    if (state === 'profit') {
      return '<svg viewBox="0 0 12 12" fill="none" stroke="currentColor" stroke-width="1.6" stroke-linecap="round" stroke-linejoin="round"><path d="M2 8.5L5 5.5L7 7.5L10.2 3.8"></path><path d="M7.6 3.8H10.2V6.4"></path></svg>';
    }
    if (state === 'loss') {
      return '<svg viewBox="0 0 12 12" fill="none" stroke="currentColor" stroke-width="1.6" stroke-linecap="round" stroke-linejoin="round"><path d="M2 3.5L5 6.5L7 4.5L10.2 8.2"></path><path d="M7.6 8.2H10.2V5.6"></path></svg>';
    }
    return '<svg viewBox="0 0 12 12" fill="none" stroke="currentColor" stroke-width="1.6" stroke-linecap="round"><path d="M2.5 6H9.5"></path></svg>';
  }

  function buildQuantChips(s, formatMoney, escapeHtml) {
    const chips = [];

    const winRateText = parsePositivePercentMetric(s.winRate, { allowNegativeMagnitude: false });
    if (winRateText) {
      chips.push(
        `<span class="ykt-quant-chip is-winrate">` +
          `<svg class="ykt-quant-chip-icon" viewBox="0 0 14 14" fill="none" stroke="currentColor" stroke-width="1.5" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><circle cx="7" cy="7" r="5.2"></circle><path d="M4.8 7.1L6.3 8.6L9.3 5.5"></path></svg>` +
          `<span class="ykt-quant-chip-text">胜率 ${escapeHtml(winRateText)}</span>` +
        `</span>`
      );
    }

    const maxDrawdownText = parsePositivePercentMetric(s.maxDrawdown, { allowNegativeMagnitude: true });
    if (maxDrawdownText) {
      chips.push(
        `<span class="ykt-quant-chip is-drawdown">` +
          `<svg class="ykt-quant-chip-icon" viewBox="0 0 14 14" fill="none" stroke="currentColor" stroke-width="1.5" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M1.8 4.2L5.2 7.6L7.6 5.4L12.2 10"></path><path d="M9.4 10H12.2V7.2"></path></svg>` +
          `<span class="ykt-quant-chip-text">最大回撤 ${escapeHtml(maxDrawdownText)}</span>` +
        `</span>`
      );
    }

    const tradeCount = Number(s.tradeCount30d);
    if (Number.isFinite(tradeCount) && tradeCount > 0) {
      chips.push(
        `<span class="ykt-quant-chip is-trades">` +
          `<svg class="ykt-quant-chip-icon" viewBox="0 0 14 14" fill="none" stroke="currentColor" stroke-width="1.5" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M2.5 4.8H11.5L9.2 2.5"></path><path d="M11.5 9.2H2.5L4.8 11.5"></path></svg>` +
          `<span class="ykt-quant-chip-text">30日调仓 ${escapeHtml(Math.round(tradeCount))}次</span>` +
        `</span>`
      );
    }

    const availableNum = Number(s.available);
    if (Number.isFinite(availableNum) && availableNum > 0 && chips.length < 3) {
      const formattedAvail = formatMoney(availableNum);
      if (formattedAvail !== '--') {
        chips.push(
          `<span class="ykt-quant-chip is-available">` +
            `<svg class="ykt-quant-chip-icon" viewBox="0 0 14 14" fill="none" stroke="currentColor" stroke-width="1.5" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><rect x="2" y="3.3" width="10" height="7.4" rx="1.6"></rect><circle cx="9.2" cy="7" r="0.9" fill="currentColor" stroke="none"></circle></svg>` +
            `<span class="ykt-quant-chip-text">可用 ¥${escapeHtml(formattedAvail)}</span>` +
          `</span>`
        );
      }
    }

    return chips;
  }

  function renderOverviewPopoverInner(summary, context = {}) {
    const { escapeHtml, formatMoney, parseSignedPercent } = getUtils();
    const hasSummary = Boolean(summary && typeof summary === 'object');
    const s = hasSummary ? summary : {};
    const ctx = context && typeof context === 'object' ? context : {};

    const dayParsed = parseSignedPercent(s.dayYield);
    const totalParsed = parseSignedPercent(s.totalYield);
    const weekParsed = parseSignedPercent(s.weekYield);
    const monthParsed = parseSignedPercent(s.monthYield);
    const yearParsed = parseSignedPercent(s.yearYield);

    const todayCardStateClass =
      dayParsed.state === 'profit'
        ? 'is-profit'
        : dayParsed.state === 'loss'
          ? 'is-loss'
          : 'is-flat';

    const formattedAsset = formatMoney(s.totalAsset);
    const assetDisplay = formattedAsset === '--' ? '--' : `¥${formattedAsset}`;
    const posInfo = resolvePositionInfo(s, ctx, hasSummary);
    const u = getUtils();
    const rawPosPct = Number(posInfo.pct);
    const clampedPosRaw = Number.isFinite(rawPosPct) && rawPosPct > 0 ? Math.min(100, rawPosPct) : 0;
    const clampedPosPct = Math.round(clampedPosRaw * 10) / 10;
    const posPctCss = `${clampedPosPct.toFixed(1)}%`;
    const posDisplayText = typeof u.formatPositionLabel === 'function'
      ? u.formatPositionLabel(clampedPosRaw, posInfo.display)
      : posInfo.display;
    const introText = typeof s.intro === 'string' ? s.intro.trim() : '';

    const validTags = Array.isArray(s.tags)
      ? s.tags
          .map(tag => (typeof tag === 'string' ? tag.trim() : String((tag && tag.text) || '').trim()))
          .filter(Boolean)
          .slice(0, 3)
      : [];

    const tagsHtml = validTags.length > 0
      ? `<div class="ykt-strategy-tags">` +
          validTags
            .map(tag => `<span class="ykt-strategy-tag">${escapeHtml(tag)}</span>`)
            .join('') +
        `</div>`
      : '';

    const quantChips = buildQuantChips(s, formatMoney, escapeHtml);
    const quantBarHtml = quantChips.length > 0
      ? `<div class="ykt-summary-quant-bar">${quantChips.join('')}</div>`
      : '';

    const introLineHtml = introText
      ? `<div class="ykt-summary-intro-line">${escapeHtml(introText)}</div>`
      : '';

    return `
      <div class="ykt-overview-popover-head">
        <div class="ykt-overview-popover-head-left">
          <span class="ykt-overview-popover-title">账户概览</span>
          ${tagsHtml}
        </div>
        <button type="button" class="ykt-popover-close-btn" title="关闭" aria-label="关闭账户概览">${CLOSE_ICON_SVG}</button>
      </div>
      ${introLineHtml}
      <div class="ykt-summary-hero-grid">
        <div class="ykt-kpi-card is-today ${todayCardStateClass}">
          <div class="ykt-kpi-head">
            <span class="ykt-kpi-label">今日收益</span>
            <span class="ykt-kpi-trend-icon" aria-hidden="true">${renderTrendSvg(dayParsed.state)}</span>
          </div>
          <div class="ykt-kpi-value ${dayParsed.className}">${escapeHtml(dayParsed.display)}</div>
        </div>
        <div class="ykt-kpi-card">
          <div class="ykt-kpi-head">
            <span class="ykt-kpi-label">累计收益</span>
          </div>
          <div class="ykt-kpi-value ${totalParsed.className}">${escapeHtml(totalParsed.display)}</div>
        </div>
        <div class="ykt-kpi-card is-asset">
          <div class="ykt-kpi-head">
            <span class="ykt-kpi-label">总资产</span>
          </div>
          <div class="ykt-kpi-value is-money">${escapeHtml(assetDisplay)}</div>
          <div class="ykt-kpi-pos" title="总仓位 ${escapeHtml(posInfo.display)}">
            <div class="ykt-kpi-pos-row">
              <span class="ykt-kpi-pos-label">仓位</span>
              <span class="ykt-kpi-pos-val">${escapeHtml(posDisplayText)}</span>
            </div>
            <span class="ykt-pos-slider is-compact" style="--pos-pct: ${escapeHtml(posPctCss)}" aria-hidden="true">
              <span class="ykt-pos-slider-track"><span class="ykt-pos-slider-fill"></span></span>
              <span class="ykt-pos-slider-thumb"></span>
            </span>
          </div>
        </div>
      </div>
      <div class="ykt-summary-periods">
        <div class="ykt-period-item">
          <span class="ykt-period-label">近一周</span>
          <span class="ykt-period-value ${weekParsed.className}">${escapeHtml(weekParsed.display)}</span>
        </div>
        <div class="ykt-period-item">
          <span class="ykt-period-label">近一月</span>
          <span class="ykt-period-value ${monthParsed.className}">${escapeHtml(monthParsed.display)}</span>
        </div>
        <div class="ykt-period-item">
          <span class="ykt-period-label">近一年</span>
          <span class="ykt-period-value ${yearParsed.className}">${escapeHtml(yearParsed.display)}</span>
        </div>
      </div>
      ${quantBarHtml}
    `;
  }

  /**
   * 挂载在锦囊卡片头部的紧凑概览胶囊，点击展开/收起完整概览浮层
   */
  function renderOverviewHeaderTrigger(summary, context = {}) {
    const { escapeHtml, parseSignedPercent } = getUtils();
    const s = summary && typeof summary === 'object' ? summary : {};
    const dayParsed = parseSignedPercent(s.dayYield);
    const popoverInner = renderOverviewPopoverInner(summary, context);

    return (
      `<div class="ykt-overview-trigger-wrap">` +
        `<button type="button" class="ykt-overview-pill is-${dayParsed.state} ${dayParsed.className}" aria-haspopup="dialog" aria-expanded="false" aria-label="点击查看账户概览">` +
          `<span class="ykt-overview-pill-label">今日</span>` +
          `<span class="ykt-overview-pill-val">${escapeHtml(dayParsed.display)}</span>` +
          MINI_CHEVRON_SVG +
        `</button>` +
        `<div class="ykt-overview-popover" role="dialog" aria-label="账户概览">${popoverInner}</div>` +
      `</div>`
    );
  }

  /**
   * 卡片头部只读“今年以来收益”信息胶囊（不可点击）
   */
  function renderYtdHeaderPill(summary) {
    const { escapeHtml, parseSignedPercent } = getUtils();
    const s = summary && typeof summary === 'object' ? summary : {};
    const ytdParsed = parseSignedPercent(s.ytdYield);
    const dateSuffix = typeof s.ytdTradeDate === 'string' && s.ytdTradeDate.trim()
      ? `（截至 ${s.ytdTradeDate.trim()}）`
      : '';
    const tooltip = ytdParsed.display !== '--'
      ? `今年以来收益 ${ytdParsed.display}${dateSuffix}`
      : '今年以来收益同步中';

    return (
      `<span class="ykt-ytd-pill is-${ytdParsed.state} ${ytdParsed.className}" title="${escapeHtml(tooltip)}" aria-label="今年以来收益 ${escapeHtml(ytdParsed.display)}">` +
        `<span class="ykt-ytd-pill-label">今年</span>` +
        `<span class="ykt-ytd-pill-val">${escapeHtml(ytdParsed.display)}</span>` +
      `</span>`
    );
  }

  YKT_UI.summaryPanel = {
    renderOverviewHeaderTrigger,
    renderYtdHeaderPill,
    renderOverviewPopoverInner,
  };
})(typeof window !== 'undefined' ? window : globalThis);
