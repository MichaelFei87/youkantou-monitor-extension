// ============================================
// 有看投锦囊监控 - 账户概览与量化指标看板 (window.YKT_UI.summaryPanel)
// ============================================

(function (global) {
  const YKT_UI = (global.YKT_UI = global.YKT_UI || {});

  function fallbackEscapeHtml(val) {
    if (val === null || val === undefined) return '';
    return String(val)
      .replace(/&/g, '&amp;')
      .replace(/</g, '&lt;')
      .replace(/>/g, '&gt;')
      .replace(/"/g, '&quot;')
      .replace(/'/g, '&#39;');
  }

  function fallbackFormatMoney(amount) {
    if (typeof amount !== 'number' || !Number.isFinite(amount) || amount <= 0) return '--';
    if (amount >= 100000000) return (amount / 100000000).toFixed(2) + '亿';
    if (amount >= 10000) return (amount / 10000).toFixed(2) + '万';
    return amount.toFixed(2);
  }

  function fallbackParseSignedPercent(val, fallback = '--') {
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
    if (Math.abs(num) < 1e-9) {
      const zeroText = raw.includes('.') ? raw.replace(/^[+-]/, '') : '0.00%';
      return {
        valid: true,
        num: 0,
        state: 'flat',
        className: 'flat',
        display: zeroText.endsWith('%') ? zeroText : zeroText + '%',
      };
    }
    if (num > 0) {
      const normalized = raw.startsWith('+') ? raw : '+' + raw;
      return {
        valid: true,
        num,
        state: 'profit',
        className: 'positive',
        display: normalized.endsWith('%') ? normalized : normalized + '%',
      };
    }
    return {
      valid: true,
      num,
      state: 'loss',
      className: 'negative',
      display: raw.endsWith('%') ? raw : raw + '%',
    };
  }

  function getUtils() {
    const u = global.YKT_UI && global.YKT_UI.utils;
    return {
      escapeHtml: (u && u.escapeHtml) || fallbackEscapeHtml,
      formatMoney: (u && u.formatMoney) || fallbackFormatMoney,
      parseSignedPercent: (u && u.parseSignedPercent) || fallbackParseSignedPercent,
    };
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
    const rawRatio = summary && summary.positionRatio !== undefined && summary.positionRatio !== null
      ? String(summary.positionRatio).trim()
      : '';

    let parsedRatio = NaN;
    if (rawRatio && rawRatio !== '--' && !rawRatio.includes('*')) {
      parsedRatio = Number(rawRatio.replace('%', '').replace(/^\+/, '').trim());
    }

    if (Number.isFinite(parsedRatio) && parsedRatio > 0) {
      const pct = Math.min(100, Math.max(0, parsedRatio));
      const cleanRaw = rawRatio.replace(/^\+/, '');
      const display = cleanRaw.endsWith('%') ? cleanRaw : `${Number(pct.toFixed(1))}%`;
      return { pct, display };
    }

    const fallbackWeight = Number(context && context.totalWeight);
    if (Number.isFinite(fallbackWeight) && fallbackWeight > 0) {
      const pct = Math.min(100, Math.max(0, fallbackWeight));
      return { pct, display: `${pct.toFixed(1)}%` };
    }

    if (rawRatio.includes('*')) {
      return { pct: 0, display: rawRatio };
    }

    if (hasSummary && (Number.isFinite(parsedRatio) || Number(summary && summary.totalAsset) > 0)) {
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

  function renderSummarySection(summary, context = {}) {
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

    const introText = typeof s.intro === 'string' ? s.intro.trim() : '';
    const introTooltipHtml = introText
      ? `<span class="ykt-summary-intro-tip" title="${escapeHtml(introText)}" aria-label="锦囊简介">` +
          `<svg class="ykt-summary-intro-icon" viewBox="0 0 16 16" fill="none" stroke="currentColor" aria-hidden="true">` +
            `<circle cx="8" cy="8" r="6.2" stroke-width="1.35"></circle>` +
            `<path stroke-linecap="round" stroke-width="1.4" d="M8 7.2v3.6"></path>` +
            `<circle cx="8" cy="4.9" r="0.75" fill="currentColor" stroke="none"></circle>` +
          `</svg>` +
        `</span>`
      : '';

    const validTags = Array.isArray(s.tags)
      ? s.tags
          .map(tag => (typeof tag === 'string' ? tag.trim() : String((tag && tag.text) || '').trim()))
          .filter(Boolean)
          .slice(0, 3)
      : [];

    const tagsHtml = validTags.length > 0
      ? `<div class="ykt-strategy-tags">` +
          validTags
            .map(tag => `<span class="ykt-strategy-tag" title="${escapeHtml(tag)}">${escapeHtml(tag)}</span>`)
            .join('') +
        `</div>`
      : '';

    const quantChips = buildQuantChips(s, formatMoney, escapeHtml);
    const quantBarHtml = quantChips.length > 0
      ? `<div class="ykt-summary-quant-bar">${quantChips.join('')}</div>`
      : '';

    return `
      <div class="ykt-block ykt-summary-block">
        <div class="ykt-summary-header">
          <div class="ykt-section-title">
            <span>账户概览</span>
            ${introTooltipHtml}
          </div>
          ${tagsHtml}
        </div>
        <div class="ykt-summary-dashboard">
          <div class="ykt-summary-hero-grid">
            <div class="ykt-kpi-card is-today ${todayCardStateClass}">
              <div class="ykt-kpi-head">
                <span class="ykt-kpi-label">今日收益</span>
                <span class="ykt-kpi-trend-icon" aria-hidden="true">${renderTrendSvg(dayParsed.state)}</span>
              </div>
              <div class="ykt-kpi-value ${dayParsed.className}" title="${escapeHtml(dayParsed.display)}">${escapeHtml(dayParsed.display)}</div>
            </div>
            <div class="ykt-kpi-card">
              <div class="ykt-kpi-head">
                <span class="ykt-kpi-label">累计收益</span>
              </div>
              <div class="ykt-kpi-value ${totalParsed.className}" title="${escapeHtml(totalParsed.display)}">${escapeHtml(totalParsed.display)}</div>
            </div>
            <div class="ykt-kpi-card is-asset">
              <div class="ykt-kpi-head">
                <span class="ykt-kpi-label">总资产</span>
              </div>
              <div class="ykt-kpi-value is-money" title="${escapeHtml(assetDisplay)}">${escapeHtml(assetDisplay)}</div>
              <div class="ykt-kpi-pos">
                <div class="ykt-kpi-pos-row">
                  <span class="ykt-kpi-pos-text">仓位 ${escapeHtml(posInfo.display)}</span>
                </div>
                <div class="ykt-kpi-pos-bar" aria-hidden="true">
                  <div class="ykt-kpi-pos-fill" style="width: ${posInfo.pct.toFixed(1)}%"></div>
                </div>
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
        </div>
      </div>
    `;
  }

  YKT_UI.summaryPanel = {
    renderSummarySection,
  };
})(typeof window !== 'undefined' ? window : globalThis);
