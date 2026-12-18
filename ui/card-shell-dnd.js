// ============================================
// 有看投锦囊监控 - 锦囊卡片外壳、高密折叠雷达条、安全移除与平滑拖拽排序
// (window.YKT_UI.cardShell)
// ============================================

(function (global) {
  const YKT_UI = (global.YKT_UI = global.YKT_UI || {});

  const DELETE_CONFIRM_TIMEOUT_MS = 3000;
  const POPOVER_CLOSE_DELAY_MS = 220;
  const DRAG_THRESHOLD_PX = 4;
  const AUTO_SCROLL_EDGE_PX = 48;
  const AUTO_SCROLL_MAX_STEP_PX = 12;
  const POST_DRAG_CLICK_GUARD_MS = 260;

  let pendingDeleteId = null;
  let pendingDeleteTimer = null;
  let suppressClickUntil = 0;

  // 头部悬停/锁定浮层状态管理（解决跨间隙移入消失无法滚轮浏览的问题）
  let activePopoverWrap = null;
  let popoverCloseTimer = null;

  function clearPopoverCloseTimer() {
    if (popoverCloseTimer) {
      clearTimeout(popoverCloseTimer);
      popoverCloseTimer = null;
    }
  }

  function ensureActivePopoverConnected() {
    if (activePopoverWrap && activePopoverWrap.isConnected === false) {
      clearPopoverCloseTimer();
      activePopoverWrap = null;
    }
  }

  function closeActivePopover({ force = false } = {}) {
    ensureActivePopoverConnected();
    clearPopoverCloseTimer();
    if (!activePopoverWrap) return;
    if (!force && activePopoverWrap.classList?.contains('is-pinned')) return;

    const prevWrap = activePopoverWrap;
    activePopoverWrap = null;
    prevWrap.classList?.remove('is-open', 'is-pinned');
    const cardEl = prevWrap.closest?.('.jinnang-section');
    if (cardEl && !cardEl.querySelector('.ykt-overview-trigger-wrap.is-open, .ykt-trades-trigger-wrap.is-open')) {
      cardEl.classList.remove('has-open-popover');
    }
  }

  function openPopoverWrap(wrapEl, { pin = false } = {}) {
    ensureActivePopoverConnected();
    if (!wrapEl) return;
    clearPopoverCloseTimer();

    if (activePopoverWrap && activePopoverWrap !== wrapEl) {
      const prevWrap = activePopoverWrap;
      activePopoverWrap = null;
      prevWrap.classList?.remove('is-open', 'is-pinned');
      const prevCard = prevWrap.closest?.('.jinnang-section');
      if (prevCard) prevCard.classList.remove('has-open-popover');
    }

    activePopoverWrap = wrapEl;
    wrapEl.classList.add('is-open');
    if (pin) {
      wrapEl.classList.add('is-pinned');
    }
    const cardEl = wrapEl.closest?.('.jinnang-section');
    if (cardEl) {
      cardEl.classList.add('has-open-popover');
    }
  }

  function scheduleClosePopover(wrapEl) {
    if (!wrapEl || wrapEl !== activePopoverWrap) return;
    if (wrapEl.classList?.contains('is-pinned')) return;

    clearPopoverCloseTimer();
    popoverCloseTimer = setTimeout(() => {
      popoverCloseTimer = null;
      if (activePopoverWrap === wrapEl && !wrapEl.classList?.contains('is-pinned')) {
        closeActivePopover({ force: true });
      }
    }, POPOVER_CLOSE_DELAY_MS);
  }

  const GRIP_ICON_SVG =
    '<svg viewBox="0 0 16 16" fill="currentColor" aria-hidden="true">' +
      '<circle cx="5.5" cy="3.5" r="1.25"></circle>' +
      '<circle cx="10.5" cy="3.5" r="1.25"></circle>' +
      '<circle cx="5.5" cy="8" r="1.25"></circle>' +
      '<circle cx="10.5" cy="8" r="1.25"></circle>' +
      '<circle cx="5.5" cy="12.5" r="1.25"></circle>' +
      '<circle cx="10.5" cy="12.5" r="1.25"></circle>' +
    '</svg>';

  const EXTERNAL_LINK_ICON_SVG =
    '<svg class="ykt-external-link-icon" viewBox="0 0 16 16" fill="none" stroke="currentColor" aria-hidden="true">' +
      '<path stroke-linecap="round" stroke-linejoin="round" stroke-width="1.65" d="M6.25 3.75h6v6M12 4L5.25 10.75"></path>' +
    '</svg>';

  const COLLAPSE_CHEVRON_SVG =
    '<svg class="ykt-collapse-chevron" fill="none" stroke="currentColor" viewBox="0 0 24 24" aria-hidden="true">' +
      '<path stroke-linecap="round" stroke-linejoin="round" stroke-width="2" d="M19 9l-7 7-7-7"></path>' +
    '</svg>';

  const DELETE_ICON_SVG =
    '<svg fill="none" stroke="currentColor" viewBox="0 0 24 24" aria-hidden="true">' +
      '<path stroke-linecap="round" stroke-linejoin="round" stroke-width="1.85" d="M19 7l-.867 12.142A2 2 0 0116.138 21H7.862a2 2 0 01-1.995-1.858L5 7m5 4v6m4-6v6m1-10V4a1 1 0 00-1-1h-4a1 1 0 00-1 1v3M4 7h16"></path>' +
    '</svg>';

  function getUtils() {
    return YKT_UI.utils || {};
  }

  function escapeHtml(val) {
    const u = getUtils();
    if (typeof u.escapeHtml === 'function') return u.escapeHtml(val);
    if (val === null || val === undefined) return '';
    return String(val)
      .replace(/&/g, '&amp;')
      .replace(/</g, '&lt;')
      .replace(/>/g, '&gt;')
      .replace(/"/g, '&quot;')
      .replace(/'/g, '&#39;');
  }

  function parseSignedPercent(val, fallback = '--') {
    const u = getUtils();
    if (typeof u.parseSignedPercent === 'function') {
      return u.parseSignedPercent(val, fallback);
    }
    const raw = val === null || val === undefined ? '' : String(val).trim();
    if (!raw || raw === '--') {
      return { valid: false, num: NaN, state: 'flat', className: 'flat', display: fallback };
    }
    const num = Number(raw.replace('%', '').replace(/^\+/, ''));
    if (!Number.isFinite(num) || Math.abs(num) < 1e-9) {
      return { valid: Number.isFinite(num), num: 0, state: 'flat', className: 'flat', display: Number.isFinite(num) ? '0.00%' : raw };
    }
    return num > 0
      ? { valid: true, num, state: 'profit', className: 'positive', display: (raw.startsWith('+') ? raw : '+' + raw) }
      : { valid: true, num, state: 'loss', className: 'negative', display: raw };
  }

  function formatSyncLabel(fetchedAt) {
    if (!fetchedAt) return '';
    const u = getUtils();
    if (typeof u.formatSyncTimestamp === 'function') {
      return u.formatSyncTimestamp(fetchedAt);
    }
    if (typeof u.formatShortTime === 'function') {
      return u.formatShortTime(fetchedAt);
    }
    return '';
  }

  function resolveDataMap(appState, key) {
    if (!appState || typeof appState !== 'object') return {};
    if (appState[key] && typeof appState[key] === 'object') return appState[key];
    if (appState.currentData?.[key] && typeof appState.currentData[key] === 'object') {
      return appState.currentData[key];
    }
    if (appState.data?.[key] && typeof appState.data[key] === 'object') {
      return appState.data[key];
    }
    return {};
  }

  function checkCollectionHas(collection, jnId) {
    if (!collection) return null;
    if (collection instanceof Set) return collection.has(jnId);
    if (Array.isArray(collection)) return collection.some(item => String(item) === jnId);
    if (typeof collection === 'object') return Boolean(collection[jnId]);
    return null;
  }

  function isCardCollapsed(jnId, appState, cardEl = null) {
    const idStr = String(jnId ?? '');
    if (typeof appState?.isCollapsed === 'boolean') return appState.isCollapsed;

    const candidates = [
      appState?.collapsedJinNang,
      appState?.collapsedIds,
      appState?.collapsedJinNangIds,
      appState?.uiState?.collapsedJinNang,
      appState?.uiState?.collapsedIds,
    ];
    for (const col of candidates) {
      const hit = checkCollectionHas(col, idStr);
      if (hit !== null) return hit;
    }

    if (cardEl && cardEl.classList) {
      return cardEl.classList.contains('is-collapsed');
    }
    return false;
  }

  function isCardRefreshing(jnId, appState) {
    const idStr = String(jnId ?? '');
    if (!idStr) return false;
    const rs = appState?.refreshState;
    if (rs && rs.isRefreshing && rs.jinNangId !== null && rs.jinNangId !== undefined) {
      return String(rs.jinNangId) === idStr;
    }
    if (appState?.refreshing !== undefined && appState?.refreshing !== null) {
      return String(appState.refreshing) === idStr;
    }
    return false;
  }

  function isConfirmingDelete(jnId, appState) {
    const idStr = String(jnId ?? '');
    if (!idStr) return false;
    if (pendingDeleteId === idStr) return true;
    const extPending = appState?.uiState?.pendingDeleteId;
    return extPending !== null && extPending !== undefined && String(extPending) === idStr;
  }

  function formatJinNangTooltip(jinNang, fetchedAt) {
    const jnId = String(jinNang?.id ?? '');
    const syncLabel = formatSyncLabel(fetchedAt);
    const syncPart = syncLabel ? ` · 最近同步 ${syncLabel}` : '';
    return `点击打开有看投原网页 (ID: ${jnId}${syncPart})`;
  }

  function getRefreshIconSvg(isRefreshing) {
    return (
      `<svg class="ykt-refresh-icon${isRefreshing ? ' spin' : ''}" fill="none" stroke="currentColor" viewBox="0 0 24 24" aria-hidden="true">` +
        '<path stroke-linecap="round" stroke-linejoin="round" stroke-width="1.9" d="M4 4v5h.582m15.356 2A8.001 8.001 0 004.582 9m0 0H9m11 11v-5h-.581m0 0a8.003 8.003 0 01-15.357-2m15.357 2H15"></path>' +
      '</svg>'
    );
  }

  function renderDeleteControlHtml(safeId, confirming) {
    if (confirming) {
      return `<button type="button" class="ykt-confirm-delete-btn" data-id="${safeId}" title="再次点击确认移除监控">确认移除</button>`;
    }
    return `<button type="button" class="ykt-icon-btn delete-btn" data-id="${safeId}" title="移除监控" aria-label="移除监控">${DELETE_ICON_SVG}</button>`;
  }

  function renderHeaderMetaInner(summary, positions, todayTrades, recentTrades) {
    const parts = [];
    const activePositions = Array.isArray(positions)
      ? positions.filter(p => p && !p.isCleared && (Number(p.weight) || 0) > 0)
      : [];
    const totalWeight = activePositions.reduce((sum, p) => sum + (Number(p.weight) || 0), 0);

    if (YKT_UI.summaryPanel && typeof YKT_UI.summaryPanel.renderOverviewHeaderTrigger === 'function') {
      parts.push(
        YKT_UI.summaryPanel.renderOverviewHeaderTrigger(summary, {
          totalWeight,
          activeCount: activePositions.length,
        })
      );
    }

    if (YKT_UI.tradesPanel && typeof YKT_UI.tradesPanel.renderTradesHeaderTrigger === 'function') {
      parts.push(YKT_UI.tradesPanel.renderTradesHeaderTrigger(todayTrades, recentTrades));
    }

    return parts.join('');
  }

  function countTodayTradeSignals(todayTrades) {
    let buyCount = 0;
    let sellCount = 0;
    let validCount = 0;
    if (!Array.isArray(todayTrades)) {
      return { total: 0, buyCount: 0, sellCount: 0 };
    }
    const u = getUtils();
    const todayStart = typeof u.getBeijingTodayStart === 'function' ? u.getBeijingTodayStart() : 0;

    for (const t of todayTrades) {
      if (!t) continue;
      if (todayStart > 0 && Number(t.tradeTime) > 0 && Number(t.tradeTime) < todayStart) {
        continue;
      }
      validCount += 1;
      const cat = t.tradeCategory || '';
      const typeText = String(t.tradeType || '');
      if (cat === 'open' || cat === 'add' || /买|建仓|加仓/.test(typeText)) {
        buyCount += 1;
      } else if (cat === 'reduce' || cat === 'close' || /卖|减仓|清仓/.test(typeText)) {
        sellCount += 1;
      }
    }
    return { total: validCount, buyCount, sellCount };
  }

  function renderCollapsedRadarInner(summary, positions, todayTrades, fetchedAt) {
    // 1. 今日收益胶囊
    const yieldInfo = parseSignedPercent(summary?.dayYield, '--');
    const yieldHtml =
      `<span class="ykt-radar-yield is-${yieldInfo.state} ${yieldInfo.className}">` +
        '<span class="ykt-radar-yield-label">今日</span>' +
        `<span class="ykt-radar-yield-val">${escapeHtml(yieldInfo.display)}</span>` +
      '</span>';

    // 2. 仓位指标（纯文本展示，不显示无意义进度条）
    const activePositions = Array.isArray(positions)
      ? positions.filter(p => p && !p.isCleared && (Number(p.weight) || 0) > 0)
      : [];
    const activeCount = activePositions.length;
    const rawWeight = activePositions.reduce((sum, p) => sum + (Number(p.weight) || 0), 0);
    const clampedWeight = Math.min(100, Math.max(0, rawWeight));
    const weightRounded = clampedWeight.toFixed(0);

    const posHtml =
      '<span class="ykt-radar-pos">' +
        `<span class="ykt-radar-pos-text">${activeCount}只 · 仓位 ${weightRounded}%</span>` +
      '</span>';

    // 3. 今日调仓信号（严格按实际操作笔数统计）
    const sig = countTodayTradeSignals(todayTrades);
    let signalHtml;
    if (sig.total > 0) {
      let innerSignal;
      if (sig.buyCount > 0 && sig.sellCount > 0) {
        innerSignal = `<span class="is-buy">买${sig.buyCount}笔</span><span class="ykt-radar-sep">·</span><span class="is-sell">卖${sig.sellCount}笔</span>`;
      } else if (sig.buyCount > 0) {
        innerSignal = `<span class="is-buy">买${sig.buyCount}笔</span>`;
      } else if (sig.sellCount > 0) {
        innerSignal = `<span class="is-sell">卖${sig.sellCount}笔</span>`;
      } else {
        innerSignal = `${sig.total}笔调仓`;
      }
      signalHtml =
        '<span class="ykt-radar-signal has-trades">' +
          '<span class="ykt-radar-signal-dot" aria-hidden="true"></span>' +
          innerSignal +
        '</span>';
    } else {
      const syncLabel = formatSyncLabel(fetchedAt);
      const syncAttr = syncLabel ? ` title="最近同步 ${escapeHtml(syncLabel)}"` : '';
      signalHtml = `<span class="ykt-radar-signal is-empty"${syncAttr}>无调仓</span>`;
    }

    return `${yieldHtml}${posHtml}${signalHtml}`;
  }

  function extractCardMetrics(jnId, appState) {
    const positionsMap = resolveDataMap(appState, 'positions');
    const todayTradesMap = resolveDataMap(appState, 'todayTrades');
    const recentTradesMap = resolveDataMap(appState, 'recentTrades');
    const summariesMap = resolveDataMap(appState, 'summaries');
    const fetchedAtMap = resolveDataMap(appState, 'fetchedAtMap');

    return {
      positions: positionsMap[jnId] || [],
      todayTrades: todayTradesMap[jnId] || [],
      recentTrades: recentTradesMap[jnId] || [],
      summary: summariesMap[jnId] || null,
      fetchedAt: fetchedAtMap[jnId] || null,
    };
  }

  /**
   * 渲染完整锦囊卡片外壳（含拖拽把手、标题外链、单卡刷新、行内安全删除、折叠态高密雷达条与正文容器）
   */
  function renderJinNangCard(jinNang, appState, innerSectionsHtml = '') {
    const jnId = String(jinNang?.id ?? '');
    const safeId = escapeHtml(jnId);
    const displayName = escapeHtml(jinNang?.name || `锦囊 ${jnId}`);

    const isCollapsed = isCardCollapsed(jnId, appState);
    const isRefreshing = isCardRefreshing(jnId, appState);
    const isConfirming = isConfirmingDelete(jnId, appState);
    const { positions, todayTrades, recentTrades, summary, fetchedAt } = extractCardMetrics(jnId, appState);

    const safeTooltip = escapeHtml(formatJinNangTooltip(jinNang, fetchedAt));
    const headerMetaHtml = renderHeaderMetaInner(summary, positions, todayTrades, recentTrades);
    const radarInnerHtml = renderCollapsedRadarInner(summary, positions, todayTrades, fetchedAt);

    const rootClasses = [
      'jinnang-section',
      isCollapsed ? 'is-collapsed' : '',
      isRefreshing ? 'refreshing' : '',
    ].filter(Boolean).join(' ');

    return (
      `<div class="${rootClasses}" data-id="${safeId}">` +
        `<div class="ykt-jinnang-header" data-id="${safeId}">` +
          '<div class="ykt-jinnang-header-left">' +
            `<span class="ykt-drag-handle" role="button" tabindex="0" data-id="${safeId}" title="按住上下拖拽调整顺序" aria-label="按住上下拖拽调整顺序">${GRIP_ICON_SVG}</span>` +
            '<div class="ykt-jinnang-title-wrap">' +
              `<h3 class="jinnang-title-link" data-id="${safeId}" title="${safeTooltip}">` +
                `<span class="ykt-jinnang-title-text">${displayName}</span>` +
                EXTERNAL_LINK_ICON_SVG +
              '</h3>' +
              `<div class="ykt-card-header-meta">${headerMetaHtml}</div>` +
            '</div>' +
          '</div>' +
          '<div class="ykt-jinnang-actions">' +
            `<button type="button" class="ykt-icon-btn refresh-btn${isRefreshing ? ' is-spinning' : ''}" data-id="${safeId}" title="刷新此锦囊" aria-label="刷新此锦囊">${getRefreshIconSvg(isRefreshing)}</button>` +
            `<button type="button" class="ykt-icon-btn collapse-btn${isCollapsed ? ' is-collapsed' : ''}" data-id="${safeId}" title="折叠/展开" aria-expanded="${!isCollapsed}" aria-label="折叠/展开">${COLLAPSE_CHEVRON_SVG}</button>` +
            `<span class="ykt-delete-slot" data-id="${safeId}">${renderDeleteControlHtml(safeId, isConfirming)}</span>` +
          '</div>' +
        '</div>' +
        `<div class="ykt-collapsed-radar" data-id="${safeId}" aria-hidden="${!isCollapsed}" title="点击展开锦囊详情">${radarInnerHtml}</div>` +
        `<div class="ykt-jinnang-content${isCollapsed ? '' : ' expanded'}">${innerSectionsHtml ?? ''}</div>` +
      '</div>'
    );
  }

  /**
   * 增量同步卡片外壳状态（绝不销毁或重写 .ykt-jinnang-content 内部节点）
   */
  function syncCardShellState(cardEl, jinNang, appState) {
    if (!cardEl || !jinNang) return;

    const jnId = String(jinNang.id ?? '');
    const safeId = escapeHtml(jnId);
    const rawName = jinNang.name || `锦囊 ${jnId}`;

    const isCollapsed = isCardCollapsed(jnId, appState, cardEl);
    const isRefreshing = isCardRefreshing(jnId, appState);
    const isConfirming = isConfirmingDelete(jnId, appState);
    const { positions, todayTrades, recentTrades, summary, fetchedAt } = extractCardMetrics(jnId, appState);

    cardEl.classList.toggle('is-collapsed', isCollapsed);
    cardEl.classList.toggle('refreshing', isRefreshing);

    // 1. 标题与悬浮提示
    const titleLink = cardEl.querySelector('.jinnang-title-link');
    if (titleLink) {
      const titleTextEl = titleLink.querySelector('.ykt-jinnang-title-text');
      if (titleTextEl) {
        if (titleTextEl.textContent !== rawName) {
          titleTextEl.textContent = rawName;
        }
      } else {
        titleLink.innerHTML = `<span class="ykt-jinnang-title-text">${escapeHtml(rawName)}</span>${EXTERNAL_LINK_ICON_SVG}`;
      }
      const nextTooltip = formatJinNangTooltip(jinNang, fetchedAt);
      if (titleLink.title !== nextTooltip) {
        titleLink.title = nextTooltip;
      }
    }

    // 2. 展开态头部概览悬停胶囊与调仓悬停胶囊（后台刷新时无损保留已打开浮层与滚动条位置）
    const headerMetaEl = cardEl.querySelector('.ykt-card-header-meta');
    if (headerMetaEl) {
      const nextMetaHtml = renderHeaderMetaInner(summary, positions, todayTrades, recentTrades);
      if (headerMetaEl.innerHTML !== nextMetaHtml) {
        const openOverview = headerMetaEl.querySelector('.ykt-overview-trigger-wrap.is-open');
        const openTrades = headerMetaEl.querySelector('.ykt-trades-trigger-wrap.is-open');
        const wasPinned = Boolean(
          (openOverview && openOverview.classList.contains('is-pinned')) ||
          (openTrades && openTrades.classList.contains('is-pinned'))
        );
        const prevTradesList = headerMetaEl.querySelector('.ykt-trades-popover-list');
        const savedScrollTop = prevTradesList ? prevTradesList.scrollTop : 0;

        headerMetaEl.innerHTML = nextMetaHtml;

        if (openOverview) {
          const nextWrap = headerMetaEl.querySelector('.ykt-overview-trigger-wrap');
          if (nextWrap) openPopoverWrap(nextWrap, { pin: wasPinned });
        } else if (openTrades) {
          const nextWrap = headerMetaEl.querySelector('.ykt-trades-trigger-wrap');
          if (nextWrap) {
            openPopoverWrap(nextWrap, { pin: wasPinned });
            const nextList = nextWrap.querySelector('.ykt-trades-popover-list');
            if (nextList && savedScrollTop > 0) {
              nextList.scrollTop = savedScrollTop;
            }
          }
        }
      }
    }

    // 3. 单卡刷新按钮与旋转图标
    const refreshBtn = cardEl.querySelector('.refresh-btn');
    if (refreshBtn) {
      refreshBtn.classList.toggle('is-spinning', isRefreshing);
      const refreshSvg = refreshBtn.querySelector('svg');
      if (refreshSvg) {
        refreshSvg.classList.toggle('spin', isRefreshing);
      }
    }

    // 4. 折叠按钮状态与内容区显隐
    const collapseBtn = cardEl.querySelector('.collapse-btn');
    if (collapseBtn) {
      collapseBtn.classList.toggle('is-collapsed', isCollapsed);
      collapseBtn.setAttribute('aria-expanded', String(!isCollapsed));
      collapseBtn.title = '折叠/展开';
    }

    const contentEl = cardEl.querySelector('.ykt-jinnang-content');
    if (contentEl) {
      contentEl.classList.toggle('expanded', !isCollapsed);
    }

    // 5. 折叠态雷达摘要条
    const radarEl = cardEl.querySelector('.ykt-collapsed-radar');
    if (radarEl) {
      radarEl.setAttribute('aria-hidden', String(!isCollapsed));
      const nextRadarHtml = renderCollapsedRadarInner(summary, positions, todayTrades, fetchedAt);
      if (radarEl.innerHTML !== nextRadarHtml) {
        radarEl.innerHTML = nextRadarHtml;
      }
    }

    // 6. 删除确认状态（保留 .ykt-jinnang-content 不受影响）
    updateDeleteSlotInCard(cardEl, safeId, isConfirming);
  }

  function updateDeleteSlotInCard(cardEl, safeId, confirming) {
    if (!cardEl) return;
    const slot = cardEl.querySelector('.ykt-delete-slot');
    if (slot) {
      const currentlyConfirming = Boolean(slot.querySelector('.ykt-confirm-delete-btn'));
      if (currentlyConfirming !== confirming) {
        slot.innerHTML = renderDeleteControlHtml(safeId, confirming);
      }
      return;
    }
    const existingBtn = cardEl.querySelector('.ykt-confirm-delete-btn, .delete-btn');
    if (existingBtn) {
      const currentlyConfirming = existingBtn.classList.contains('ykt-confirm-delete-btn');
      if (currentlyConfirming !== confirming) {
        existingBtn.outerHTML = renderDeleteControlHtml(safeId, confirming);
      }
    }
  }

  function findCardElementById(jnId) {
    if (typeof document === 'undefined' || !jnId) return null;
    const cards = document.querySelectorAll('.jinnang-section');
    for (const card of cards) {
      if (card.dataset && String(card.dataset.id) === String(jnId)) {
        return card;
      }
    }
    return null;
  }

  function cancelPendingDelete(appState = null, restoreDom = true) {
    if (pendingDeleteTimer) {
      clearTimeout(pendingDeleteTimer);
      pendingDeleteTimer = null;
    }
    const prevId = pendingDeleteId;
    pendingDeleteId = null;

    if (appState?.uiState && typeof appState.uiState === 'object') {
      if (prevId === null || String(appState.uiState.pendingDeleteId ?? '') === String(prevId)) {
        appState.uiState.pendingDeleteId = null;
      }
    }

    if (restoreDom && prevId) {
      const prevCard = findCardElementById(prevId);
      if (prevCard) {
        updateDeleteSlotInCard(prevCard, escapeHtml(prevId), false);
      }
    }
  }

  function enterPendingDeleteState(jnId, cardEl, appState) {
    const idStr = String(jnId ?? '');
    if (!idStr) return;

    if (pendingDeleteId && pendingDeleteId !== idStr) {
      cancelPendingDelete(appState, true);
    } else if (pendingDeleteTimer) {
      clearTimeout(pendingDeleteTimer);
      pendingDeleteTimer = null;
    }

    pendingDeleteId = idStr;
    if (appState?.uiState && typeof appState.uiState === 'object') {
      appState.uiState.pendingDeleteId = idStr;
    }

    const targetCard = cardEl || findCardElementById(idStr);
    updateDeleteSlotInCard(targetCard, escapeHtml(idStr), true);

    pendingDeleteTimer = setTimeout(() => {
      pendingDeleteTimer = null;
      if (pendingDeleteId === idStr) {
        pendingDeleteId = null;
        if (appState?.uiState && String(appState.uiState.pendingDeleteId ?? '') === idStr) {
          appState.uiState.pendingDeleteId = null;
        }
        const liveCard = findCardElementById(idStr) || targetCard;
        updateDeleteSlotInCard(liveCard, escapeHtml(idStr), false);
      }
    }, DELETE_CONFIRM_TIMEOUT_MS);
  }

  function getJinNangIdFromEl(el, fallbackCardEl = null) {
    const direct = el?.dataset?.id || el?.getAttribute?.('data-id');
    if (direct) return String(direct);
    const card = fallbackCardEl || el?.closest?.('.jinnang-section');
    const fromCard = card?.dataset?.id || card?.getAttribute?.('data-id');
    return fromCard ? String(fromCard) : '';
  }

  /**
   * 卡片外壳事件委托处理器
   * @returns {boolean} 若事件已被卡片外壳消费则返回 true，否则返回 false
   */
  function handleCardShellClick(target, e, appState, callbacks = {}) {
    const rawTarget = target || e?.target;
    const el = rawTarget && typeof rawTarget.closest === 'function'
      ? rawTarget
      : rawTarget?.parentElement;
    if (!el || typeof el.closest !== 'function') return false;

    // 拖拽刚结束时拦截浏览器派发的合成 click，防止误触折叠或外链跳转
    if (Date.now() < suppressClickUntil && el.closest('.jinnang-section')) {
      e?.preventDefault?.();
      e?.stopPropagation?.();
      return true;
    }

    // 拖拽把手不触发头部折叠
    if (el.closest('.ykt-drag-handle')) {
      e?.stopPropagation?.();
      return true;
    }

    // 悬停概览/调仓胶囊：点击胶囊可锁定/解锁常驻浮层，点击浮层空白区域不触发卡片折叠
    const triggerBtn = el.closest('.ykt-overview-pill, .ykt-trades-pill');
    if (triggerBtn) {
      e?.preventDefault?.();
      e?.stopPropagation?.();
      const wrapEl = triggerBtn.closest('.ykt-overview-trigger-wrap, .ykt-trades-trigger-wrap');
      if (wrapEl) {
        if (wrapEl.classList.contains('is-pinned')) {
          closeActivePopover({ force: true });
        } else {
          openPopoverWrap(wrapEl, { pin: true });
        }
      }
      return true;
    }

    if (el.closest('.ykt-overview-trigger-wrap') || el.closest('.ykt-trades-trigger-wrap')) {
      e?.stopPropagation?.();
      return true;
    }

    // 1. 锦囊名称 -> 打开有看投原网页
    const titleLink = el.closest('.jinnang-title-link');
    if (titleLink) {
      e?.preventDefault?.();
      e?.stopPropagation?.();
      const jnId = getJinNangIdFromEl(titleLink);
      if (jnId) callbacks.onOpenJinNangPage?.(jnId);
      return true;
    }

    // 2. 单卡片立即刷新
    const refreshBtn = el.closest('.refresh-btn');
    if (refreshBtn) {
      e?.preventDefault?.();
      e?.stopPropagation?.();
      const jnId = getJinNangIdFromEl(refreshBtn);
      if (jnId) callbacks.onRefreshSingle?.(jnId);
      return true;
    }

    // 3a. 行内二次确认移除 -> 执行真正删除
    const confirmDeleteBtn = el.closest('.ykt-confirm-delete-btn');
    if (confirmDeleteBtn) {
      e?.preventDefault?.();
      e?.stopPropagation?.();
      const jnId = getJinNangIdFromEl(confirmDeleteBtn);
      cancelPendingDelete(appState, false);
      if (jnId) callbacks.onRemoveJinNang?.(jnId);
      return true;
    }

    // 3b. 首次点击删除图标 -> 进入 3 秒行内“确认移除”态
    const deleteBtn = el.closest('.delete-btn');
    if (deleteBtn) {
      e?.preventDefault?.();
      e?.stopPropagation?.();
      const cardEl = deleteBtn.closest('.jinnang-section');
      const jnId = getJinNangIdFromEl(deleteBtn, cardEl);
      if (jnId) enterPendingDeleteState(jnId, cardEl, appState);
      return true;
    }

    // 4. 折叠/展开按钮
    const collapseBtn = el.closest('.collapse-btn');
    if (collapseBtn) {
      e?.preventDefault?.();
      e?.stopPropagation?.();
      const cardEl = collapseBtn.closest('.jinnang-section');
      const jnId = getJinNangIdFromEl(collapseBtn, cardEl);
      if (jnId) callbacks.onToggleCollapse?.(cardEl, jnId);
      return true;
    }

    // 5. 点击高密折叠雷达条 -> 展开卡片
    const radarEl = el.closest('.ykt-collapsed-radar');
    if (radarEl) {
      e?.preventDefault?.();
      e?.stopPropagation?.();
      const cardEl = radarEl.closest('.jinnang-section');
      const jnId = getJinNangIdFromEl(radarEl, cardEl);
      if (jnId) callbacks.onToggleCollapse?.(cardEl, jnId);
      return true;
    }

    // 6. 点击卡片头部空白区域（排除把手与右侧操作按钮组） -> 切换折叠
    const headerEl = el.closest('.ykt-jinnang-header');
    if (headerEl && !el.closest('.ykt-jinnang-actions')) {
      e?.stopPropagation?.();
      const cardEl = headerEl.closest('.jinnang-section');
      const jnId = getJinNangIdFromEl(headerEl, cardEl);
      if (jnId) callbacks.onToggleCollapse?.(cardEl, jnId);
      return true;
    }

    return false;
  }

  // ============================================
  // 丝滑指针拖拽与键盘无障碍重排 (initDragAndDrop)
  // ============================================

  function isElementVisible(el) {
    if (!el || el.classList?.contains('hidden')) return false;
    if (typeof el.getBoundingClientRect === 'function') {
      const r = el.getBoundingClientRect();
      return r.height > 0 && r.width > 0;
    }
    return true;
  }

  function getOrderedCardIds(listContainerEl) {
    if (!listContainerEl) return [];
    return Array.from(listContainerEl.querySelectorAll('.jinnang-section'))
      .map(el => el.dataset?.id || el.getAttribute?.('data-id') || '')
      .filter(Boolean);
  }

  function arraysEqual(a, b) {
    if (a === b) return true;
    if (!Array.isArray(a) || !Array.isArray(b) || a.length !== b.length) return false;
    for (let i = 0; i < a.length; i += 1) {
      if (String(a[i]) !== String(b[i])) return false;
    }
    return true;
  }

  function initDragAndDrop(listContainerEl, options = {}) {
    if (!listContainerEl || typeof listContainerEl.addEventListener !== 'function') {
      return {
        isDragging: () => false,
        destroy: () => {},
      };
    }

    const doc = listContainerEl.ownerDocument || (typeof document !== 'undefined' ? document : null);
    const win = doc?.defaultView || (typeof window !== 'undefined' ? window : global);

    let dragState = null;
    let kbGrabState = null;

    function resolveScrollContainer() {
      if (typeof options.getScrollContainer === 'function') {
        const el = options.getScrollContainer();
        if (el) return el;
      }
      return listContainerEl.closest?.('main.ykt-main') || listContainerEl.parentElement || null;
    }

    function stopAutoScrollLoop() {
      if (dragState && dragState.rafId !== null) {
        if (typeof win.cancelAnimationFrame === 'function') {
          win.cancelAnimationFrame(dragState.rafId);
        }
        dragState.rafId = null;
      }
    }

    function updateDraggedCardPosition(clientY) {
      if (!dragState || !dragState.active) return;
      const rawTop = clientY - dragState.pointerOffsetY;
      const viewHeight = win.innerHeight || 800;
      const minTop = -Math.min(48, dragState.cardHeight * 0.35);
      const maxTop = Math.max(minTop, viewHeight - 28);
      const clampedTop = Math.min(maxTop, Math.max(minTop, rawTop));
      dragState.cardEl.style.top = `${clampedTop}px`;
    }

    function updatePlaceholderPosition(clientY) {
      if (!dragState || !dragState.active || !dragState.placeholder) return;
      const { placeholder, cardEl } = dragState;

      const siblings = Array.from(
        listContainerEl.querySelectorAll('.jinnang-section:not(.is-dragging)')
      ).filter(isElementVisible);

      let insertBeforeNode = null;
      for (const sib of siblings) {
        const rect = sib.getBoundingClientRect();
        const midY = rect.top + rect.height / 2;
        if (clientY < midY) {
          insertBeforeNode = sib;
          break;
        }
      }

      // 跳过脱离文档流的 cardEl 比较真实相邻节点，避免无意义的重复 DOM 移动
      let nextEffective = placeholder.nextElementSibling;
      while (nextEffective === cardEl) {
        nextEffective = nextEffective.nextElementSibling;
      }

      if (insertBeforeNode) {
        if (nextEffective !== insertBeforeNode) {
          listContainerEl.insertBefore(placeholder, insertBeforeNode);
        }
      } else if (nextEffective !== null) {
        listContainerEl.appendChild(placeholder);
      }
    }

    function autoScrollTick() {
      if (!dragState || !dragState.active) return;

      const scrollEl = resolveScrollContainer();
      if (scrollEl && typeof scrollEl.getBoundingClientRect === 'function') {
        const rect = scrollEl.getBoundingClientRect();
        const distTop = dragState.lastY - rect.top;
        const distBottom = rect.bottom - dragState.lastY;
        let delta = 0;

        if (distTop < AUTO_SCROLL_EDGE_PX && scrollEl.scrollTop > 0) {
          const ratio = Math.min(1, Math.max(0, (AUTO_SCROLL_EDGE_PX - distTop) / AUTO_SCROLL_EDGE_PX));
          delta = -Math.max(2, Math.round(ratio * AUTO_SCROLL_MAX_STEP_PX));
        } else if (
          distBottom < AUTO_SCROLL_EDGE_PX &&
          scrollEl.scrollTop + scrollEl.clientHeight < scrollEl.scrollHeight
        ) {
          const ratio = Math.min(1, Math.max(0, (AUTO_SCROLL_EDGE_PX - distBottom) / AUTO_SCROLL_EDGE_PX));
          delta = Math.max(2, Math.round(ratio * AUTO_SCROLL_MAX_STEP_PX));
        }

        if (delta !== 0) {
          const prevScrollTop = scrollEl.scrollTop;
          scrollEl.scrollTop += delta;
          if (scrollEl.scrollTop !== prevScrollTop) {
            updatePlaceholderPosition(dragState.lastY);
          }
        }
      }

      if (dragState && dragState.active && typeof win.requestAnimationFrame === 'function') {
        dragState.rafId = win.requestAnimationFrame(autoScrollTick);
      }
    }

    function activatePointerDrag(e) {
      if (!dragState || dragState.active) return;

      cancelPendingDelete(null, true);
      win.getSelection?.()?.removeAllRanges?.();

      const { cardEl, handleEl } = dragState;
      const rect = cardEl.getBoundingClientRect();
      const computed = typeof win.getComputedStyle === 'function' ? win.getComputedStyle(cardEl) : null;
      const marginTop = computed?.marginTop || '0px';
      const marginBottom = computed?.marginBottom || '11px';

      const placeholder = doc.createElement('div');
      placeholder.className = 'ykt-drop-placeholder';
      placeholder.style.height = `${rect.height}px`;
      placeholder.style.marginTop = marginTop;
      placeholder.style.marginBottom = marginBottom;

      cardEl.parentNode.insertBefore(placeholder, cardEl);

      dragState.active = true;
      dragState.placeholder = placeholder;
      dragState.cardHeight = rect.height;
      dragState.pointerOffsetY = dragState.startY - rect.top;

      cardEl.style.position = 'fixed';
      cardEl.style.width = `${rect.width}px`;
      cardEl.style.left = `${rect.left}px`;
      cardEl.style.top = `${rect.top}px`;
      cardEl.style.margin = '0';
      cardEl.style.zIndex = '50';
      cardEl.style.pointerEvents = 'none';
      cardEl.classList.add('is-dragging');

      listContainerEl.classList.add('is-sorting');
      doc?.body?.classList?.add('ykt-dragging-active');

      try {
        handleEl.setPointerCapture?.(dragState.pointerId);
      } catch (_) {}

      updateDraggedCardPosition(e.clientY);
      updatePlaceholderPosition(e.clientY);

      if (typeof win.requestAnimationFrame === 'function') {
        dragState.rafId = win.requestAnimationFrame(autoScrollTick);
      }
    }

    function cleanupCardInlineStyles(cardEl) {
      if (!cardEl) return;
      cardEl.classList.remove('is-dragging');
      cardEl.style.position = '';
      cardEl.style.width = '';
      cardEl.style.left = '';
      cardEl.style.top = '';
      cardEl.style.margin = '';
      cardEl.style.zIndex = '';
      cardEl.style.pointerEvents = '';
    }

    function finishPointerDrag({ cancelled = false } = {}) {
      if (!dragState) return;
      const state = dragState;
      dragState = null;

      stopAutoScrollLoop();
      if (state.rafId !== null && typeof win.cancelAnimationFrame === 'function') {
        win.cancelAnimationFrame(state.rafId);
      }

      try {
        state.handleEl?.releasePointerCapture?.(state.pointerId);
      } catch (_) {}

      doc?.removeEventListener('pointermove', onPointerMove);
      doc?.removeEventListener('pointerup', onPointerUp);
      doc?.removeEventListener('pointercancel', onPointerCancel);

      if (!state.active) return;

      suppressClickUntil = Date.now() + POST_DRAG_CLICK_GUARD_MS;
      listContainerEl.classList.remove('is-sorting');
      doc?.body?.classList?.remove('ykt-dragging-active');

      const { cardEl, placeholder, initialOrderedIds, originalNextSibling } = state;

      if (cancelled) {
        if (placeholder?.parentNode) {
          placeholder.parentNode.removeChild(placeholder);
        }
        if (cardEl && listContainerEl.contains(cardEl)) {
          if (originalNextSibling && listContainerEl.contains(originalNextSibling)) {
            listContainerEl.insertBefore(cardEl, originalNextSibling);
          } else {
            listContainerEl.appendChild(cardEl);
          }
        }
        cleanupCardInlineStyles(cardEl);
        return;
      }

      if (placeholder && placeholder.parentNode) {
        placeholder.parentNode.insertBefore(cardEl, placeholder);
        placeholder.parentNode.removeChild(placeholder);
      }
      cleanupCardInlineStyles(cardEl);

      const nextOrderedIds = getOrderedCardIds(listContainerEl);
      if (nextOrderedIds.length > 0 && !arraysEqual(initialOrderedIds, nextOrderedIds)) {
        options.onReorder?.(nextOrderedIds);
      }
    }

    function onPointerDown(e) {
      if (e.button !== undefined && e.button !== 0) return;
      const rawTarget = e.target;
      const el = rawTarget && typeof rawTarget.closest === 'function'
        ? rawTarget
        : rawTarget?.parentElement;
      if (!el) return;

      const handleEl = el.closest('.ykt-drag-handle');
      if (!handleEl || !listContainerEl.contains(handleEl)) return;

      const cardEl = handleEl.closest('.jinnang-section');
      if (!cardEl || !listContainerEl.contains(cardEl)) return;

      const visibleCards = Array.from(listContainerEl.querySelectorAll('.jinnang-section')).filter(isElementVisible);
      if (visibleCards.length < 2) return;

      if (kbGrabState) {
        exitKeyboardGrab({ cancelled: false });
      }
      if (dragState) {
        finishPointerDrag({ cancelled: true });
      }

      dragState = {
        pointerId: e.pointerId,
        startX: e.clientX,
        startY: e.clientY,
        lastX: e.clientX,
        lastY: e.clientY,
        handleEl,
        cardEl,
        active: false,
        placeholder: null,
        cardHeight: 0,
        pointerOffsetY: 0,
        rafId: null,
        initialOrderedIds: getOrderedCardIds(listContainerEl),
        originalNextSibling: cardEl.nextElementSibling,
      };

      doc?.addEventListener('pointermove', onPointerMove);
      doc?.addEventListener('pointerup', onPointerUp);
      doc?.addEventListener('pointercancel', onPointerCancel);
    }

    function onPointerMove(e) {
      if (!dragState || e.pointerId !== dragState.pointerId) return;
      dragState.lastX = e.clientX;
      dragState.lastY = e.clientY;

      if (!dragState.active) {
        const dx = e.clientX - dragState.startX;
        const dy = e.clientY - dragState.startY;
        if (Math.hypot(dx, dy) < DRAG_THRESHOLD_PX) return;
        activatePointerDrag(e);
      }

      if (e.cancelable) e.preventDefault();
      updateDraggedCardPosition(e.clientY);
      updatePlaceholderPosition(e.clientY);
    }

    function onPointerUp(e) {
      if (!dragState || e.pointerId !== dragState.pointerId) return;
      finishPointerDrag({ cancelled: false });
    }

    function onPointerCancel(e) {
      if (!dragState || e.pointerId !== dragState.pointerId) return;
      finishPointerDrag({ cancelled: true });
    }

    // ---- 键盘无障碍重排支持 (Alt+ArrowUp/Down 即时移动 & Space/Enter 抓取模式) ----

    function moveCardOneStep(cardEl, handleEl, direction) {
      const visibleCards = Array.from(listContainerEl.querySelectorAll('.jinnang-section')).filter(isElementVisible);
      const idx = visibleCards.indexOf(cardEl);
      if (idx === -1) return false;

      if (direction === -1 && idx > 0) {
        const prevCard = visibleCards[idx - 1];
        listContainerEl.insertBefore(cardEl, prevCard);
      } else if (direction === 1 && idx < visibleCards.length - 1) {
        const nextCard = visibleCards[idx + 1];
        listContainerEl.insertBefore(cardEl, nextCard.nextElementSibling);
      } else {
        return false;
      }

      handleEl?.focus?.({ preventScroll: true });
      cardEl.scrollIntoView?.({ block: 'nearest' });
      cardEl.classList.remove('is-kb-moved');
      void cardEl.offsetWidth;
      cardEl.classList.add('is-kb-moved');
      return true;
    }

    function restoreCardOrderByIds(orderedIds) {
      const map = new Map();
      for (const el of listContainerEl.querySelectorAll('.jinnang-section')) {
        const id = el.dataset?.id || el.getAttribute?.('data-id');
        if (id) map.set(String(id), el);
      }
      for (const id of orderedIds) {
        const el = map.get(String(id));
        if (el) listContainerEl.appendChild(el);
      }
    }

    function exitKeyboardGrab({ cancelled = false } = {}) {
      if (!kbGrabState) return;
      const { cardEl, handleEl, initialOrderedIds } = kbGrabState;
      kbGrabState = null;

      cardEl?.classList.remove('is-kb-grabbed');
      handleEl?.removeAttribute('aria-pressed');

      if (cancelled) {
        restoreCardOrderByIds(initialOrderedIds);
        handleEl?.focus?.({ preventScroll: true });
        return;
      }

      const nextOrderedIds = getOrderedCardIds(listContainerEl);
      if (nextOrderedIds.length > 0 && !arraysEqual(initialOrderedIds, nextOrderedIds)) {
        options.onReorder?.(nextOrderedIds);
      }
    }

    function onKeyDown(e) {
      if (e.key === 'Escape' && dragState?.active) {
        e.preventDefault();
        finishPointerDrag({ cancelled: true });
        return;
      }

      const rawTarget = e.target;
      const el = rawTarget && typeof rawTarget.closest === 'function'
        ? rawTarget
        : rawTarget?.parentElement;
      if (!el) return;

      const handleEl = el.closest('.ykt-drag-handle');
      if (!handleEl || !listContainerEl.contains(handleEl)) return;
      const cardEl = handleEl.closest('.jinnang-section');
      if (!cardEl) return;

      // Alt + ArrowUp / ArrowDown：直接上下移动一步并持久化顺序
      if (e.altKey && (e.key === 'ArrowUp' || e.key === 'ArrowDown')) {
        e.preventDefault();
        e.stopPropagation();
        const beforeIds = getOrderedCardIds(listContainerEl);
        const dir = e.key === 'ArrowUp' ? -1 : 1;
        if (moveCardOneStep(cardEl, handleEl, dir)) {
          const afterIds = getOrderedCardIds(listContainerEl);
          if (!arraysEqual(beforeIds, afterIds)) {
            options.onReorder?.(afterIds);
          }
        }
        return;
      }

      // Space / Enter：进入或提交键盘抓取模式
      if (e.key === ' ' || e.key === 'Enter') {
        e.preventDefault();
        e.stopPropagation();
        if (kbGrabState && kbGrabState.cardEl === cardEl) {
          exitKeyboardGrab({ cancelled: false });
        } else {
          if (kbGrabState) exitKeyboardGrab({ cancelled: false });
          kbGrabState = {
            cardEl,
            handleEl,
            initialOrderedIds: getOrderedCardIds(listContainerEl),
          };
          cardEl.classList.add('is-kb-grabbed');
          handleEl.setAttribute('aria-pressed', 'true');
        }
        return;
      }

      if (kbGrabState && kbGrabState.cardEl === cardEl) {
        if (e.key === 'ArrowUp' || e.key === 'ArrowDown') {
          e.preventDefault();
          e.stopPropagation();
          moveCardOneStep(cardEl, handleEl, e.key === 'ArrowUp' ? -1 : 1);
        } else if (e.key === 'Escape') {
          e.preventDefault();
          e.stopPropagation();
          exitKeyboardGrab({ cancelled: true });
        }
      }
    }

    function onFocusOut(e) {
      if (!kbGrabState) return;
      if (e.target === kbGrabState.handleEl && e.relatedTarget !== kbGrabState.handleEl) {
        exitKeyboardGrab({ cancelled: false });
      }
    }

    function onWindowBlur() {
      if (dragState?.active) {
        finishPointerDrag({ cancelled: true });
      }
    }

    // 悬停意图控制：鼠标从胶囊移向下方浮层时保留 220ms 缓冲，进入浮层后持续保持打开以便顺滑滚轮翻阅
    function onPopoverMouseOver(e) {
      if (dragState?.active) return;
      ensureActivePopoverConnected();
      const rawTarget = e.target;
      const el = rawTarget && typeof rawTarget.closest === 'function' ? rawTarget : rawTarget?.parentElement;
      const wrap = el?.closest?.('.ykt-overview-trigger-wrap, .ykt-trades-trigger-wrap');
      if (!wrap || !listContainerEl.contains(wrap)) return;

      if (activePopoverWrap && activePopoverWrap.classList?.contains('is-pinned') && activePopoverWrap !== wrap) {
        return;
      }
      openPopoverWrap(wrap, { pin: false });
    }

    function onPopoverMouseOut(e) {
      const rawTarget = e.target;
      const el = rawTarget && typeof rawTarget.closest === 'function' ? rawTarget : rawTarget?.parentElement;
      const wrap = el?.closest?.('.ykt-overview-trigger-wrap, .ykt-trades-trigger-wrap');
      if (!wrap || wrap !== activePopoverWrap) return;

      const related = e.relatedTarget;
      if (related && wrap.contains(related)) return;
      scheduleClosePopover(wrap);
    }

    function onDocPointerDown(e) {
      if (!activePopoverWrap) return;
      const target = e.target;
      if (target && !activePopoverWrap.contains(target)) {
        closeActivePopover({ force: true });
      }
    }

    function onDocKeyDown(e) {
      if (e.key === 'Escape' && activePopoverWrap) {
        closeActivePopover({ force: true });
      }
    }

    listContainerEl.addEventListener('pointerdown', onPointerDown);
    listContainerEl.addEventListener('keydown', onKeyDown);
    listContainerEl.addEventListener('focusout', onFocusOut);
    listContainerEl.addEventListener('mouseover', onPopoverMouseOver);
    listContainerEl.addEventListener('mouseout', onPopoverMouseOut);
    doc?.addEventListener?.('pointerdown', onDocPointerDown);
    doc?.addEventListener?.('keydown', onDocKeyDown);
    win?.addEventListener?.('blur', onWindowBlur);

    return {
      isDragging: () => Boolean((dragState && dragState.active) || kbGrabState),
      destroy: () => {
        if (dragState) {
          finishPointerDrag({ cancelled: true });
        }
        if (kbGrabState) {
          exitKeyboardGrab({ cancelled: true });
        }
        closeActivePopover({ force: true });
        listContainerEl.removeEventListener('pointerdown', onPointerDown);
        listContainerEl.removeEventListener('keydown', onKeyDown);
        listContainerEl.removeEventListener('focusout', onFocusOut);
        listContainerEl.removeEventListener('mouseover', onPopoverMouseOver);
        listContainerEl.removeEventListener('mouseout', onPopoverMouseOut);
        doc?.removeEventListener?.('pointerdown', onDocPointerDown);
        doc?.removeEventListener?.('keydown', onDocKeyDown);
        win?.removeEventListener?.('blur', onWindowBlur);
      },
    };
  }

  YKT_UI.cardShell = {
    renderJinNangCard,
    syncCardShellState,
    handleCardShellClick,
    initDragAndDrop,
  };
})(typeof window !== 'undefined' ? window : globalThis);
