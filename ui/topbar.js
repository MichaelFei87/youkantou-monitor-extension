// ============================================
// 有看投锦囊监控 - 顶部主控栏与全局批量工具栏模块
// (window.YKT_UI.topbar)
// ============================================

(function (global) {
  const YKT_UI = (global.YKT_UI = global.YKT_UI || {});

  const FALLBACK_THEMES = [
    { id: 'slate', label: '石墨灰', color: '#334155' },
    { id: 'blue', label: '深海蓝', color: '#1a73e8' },
    { id: 'teal', label: '青黛蓝', color: '#0891b2' },
    { id: 'purple', label: '极光紫', color: '#6d28d9' },
  ];

  const POLL_OPTIONS = [
    { value: '0.5', label: '30秒' },
    { value: '1', label: '1分钟' },
    { value: '2', label: '2分钟' },
    { value: '5', label: '5分钟' },
    { value: '10', label: '10分钟' },
  ];

  // 纯矢量 SVG 图标集（严禁使用原始 Emoji）
  const ICONS = {
    palette:
      '<svg fill="none" stroke="currentColor" viewBox="0 0 24 24" aria-hidden="true">' +
      '<path stroke-linecap="round" stroke-linejoin="round" stroke-width="1.85" d="M12 3a9 9 0 00-9 9c0 4.97 4.03 9 9 9 1.38 0 2.5-1.12 2.5-2.5 0-.61-.23-1.18-.62-1.61-.37-.41-.58-.95-.58-1.5 0-1.32 1.07-2.39 2.39-2.39H17a4 4 0 004-4c0-3.31-4.03-6-9-6z"></path>' +
      '<circle cx="7.5" cy="10.5" r="1" fill="currentColor"></circle>' +
      '<circle cx="10.5" cy="7.5" r="1" fill="currentColor"></circle>' +
      '<circle cx="14.5" cy="7.5" r="1" fill="currentColor"></circle>' +
      '</svg>',
    check:
      '<svg class="ykt-theme-check" fill="none" stroke="currentColor" viewBox="0 0 24 24" aria-hidden="true">' +
      '<path stroke-linecap="round" stroke-linejoin="round" stroke-width="2.4" d="M5 13l4 4L19 7"></path>' +
      '</svg>',
    refresh:
      '<svg id="refreshAllIcon" fill="none" stroke="currentColor" viewBox="0 0 24 24" aria-hidden="true">' +
      '<path stroke-linecap="round" stroke-linejoin="round" stroke-width="1.95" d="M4 4v5h.582m15.356 2A8.001 8.001 0 004.582 9m0 0H9m11 11v-5h-.581m0 0a8.003 8.003 0 01-15.357-2m15.357 2H15"></path>' +
      '</svg>',
    plus:
      '<svg fill="none" stroke="currentColor" viewBox="0 0 24 24" aria-hidden="true">' +
      '<path stroke-linecap="round" stroke-linejoin="round" stroke-width="2.2" d="M12 5v14m7-7H5"></path>' +
      '</svg>',
    spinner:
      '<svg class="spin" fill="none" stroke="currentColor" viewBox="0 0 24 24" aria-hidden="true">' +
      '<circle cx="12" cy="12" r="9" stroke-width="2.2" stroke-opacity="0.25"></circle>' +
      '<path stroke-linecap="round" stroke-width="2.2" d="M21 12a9 9 0 00-9-9"></path>' +
      '</svg>',
    searchLink:
      '<svg class="ykt-add-input-icon" fill="none" stroke="currentColor" viewBox="0 0 24 24" aria-hidden="true">' +
      '<path stroke-linecap="round" stroke-linejoin="round" stroke-width="1.9" d="M13.828 10.172a4 4 0 00-5.656 0l-3 3a4 4 0 105.656 5.656l1.102-1.101m-.758-4.899a4 4 0 005.656 0l3-3a4 4 0 00-5.656-5.656l-1.1 1.1"></path>' +
      '</svg>',
    radarBolt:
      '<svg class="ykt-quick-add-icon" fill="none" stroke="currentColor" viewBox="0 0 24 24" aria-hidden="true">' +
      '<path stroke-linecap="round" stroke-linejoin="round" stroke-width="2" d="M13 10V3L4 14h7v7l9-11h-7z"></path>' +
      '</svg>',
    arrowRight:
      '<svg class="ykt-quick-add-arrow" fill="none" stroke="currentColor" viewBox="0 0 24 24" aria-hidden="true">' +
      '<path stroke-linecap="round" stroke-linejoin="round" stroke-width="2.1" d="M9 5l7 7-7 7"></path>' +
      '</svg>',
    alertCircle:
      '<svg class="ykt-inline-alert-icon" fill="none" stroke="currentColor" viewBox="0 0 24 24" aria-hidden="true">' +
      '<path stroke-linecap="round" stroke-linejoin="round" stroke-width="2" d="M12 8v4m0 4h.01M21 12a9 9 0 11-18 0 9 9 0 0118 0z"></path>' +
      '</svg>',
    close:
      '<svg fill="none" stroke="currentColor" viewBox="0 0 24 24" aria-hidden="true">' +
      '<path stroke-linecap="round" stroke-linejoin="round" stroke-width="2.1" d="M6 18L18 6M6 6l12 12"></path>' +
      '</svg>',
    expandAll:
      '<svg class="ykt-batch-icon" fill="none" stroke="currentColor" viewBox="0 0 24 24" aria-hidden="true">' +
      '<path stroke-linecap="round" stroke-linejoin="round" stroke-width="2" d="M7 7l5 5 5-5M7 13l5 5 5-5"></path>' +
      '</svg>',
    collapseAll:
      '<svg class="ykt-batch-icon" fill="none" stroke="currentColor" viewBox="0 0 24 24" aria-hidden="true">' +
      '<path stroke-linecap="round" stroke-linejoin="round" stroke-width="2" d="M7 4l5 5 5-5M7 20l5-5 5 5"></path>' +
      '</svg>',
  };

  function getUtils() {
    if (YKT_UI.utils) return YKT_UI.utils;
    return {
      escapeHtml: (v) =>
        v === null || v === undefined
          ? ''
          : String(v)
              .replace(/&/g, '&amp;')
              .replace(/</g, '&lt;')
              .replace(/>/g, '&gt;')
              .replace(/"/g, '&quot;')
              .replace(/'/g, '&#39;'),
      formatSyncTimestamp: () => '',
      getLocalTradingStatus: () => ({ isTrading: false, reason: 'off_hours', label: '休市待命' }),
      THEME_OPTIONS: FALLBACK_THEMES,
    };
  }

  function isIdCollapsed(collapsedContainer, jnId) {
    if (!collapsedContainer || !jnId) return false;
    const key = String(jnId);
    if (typeof collapsedContainer.has === 'function') {
      return collapsedContainer.has(key);
    }
    if (Array.isArray(collapsedContainer)) {
      return collapsedContainer.some((item) => String(item) === key);
    }
    if (typeof collapsedContainer === 'object') {
      return Boolean(collapsedContainer[key]);
    }
    return false;
  }

  function getJinNangId(item) {
    if (item === null || item === undefined) return '';
    if (typeof item === 'object') return String(item.id ?? '');
    return String(item);
  }

  function normalizeAlertActionLabel(alert) {
    const cat = alert?.tradeCategory;
    if (cat === 'open') return '建仓';
    if (cat === 'add') return '加仓';
    if (cat === 'reduce') return '减仓';
    if (cat === 'close') return '清仓';
    if (cat === 'consensus_add') return '新晋共识';
    if (cat === 'consensus_remove') return '退出共识';
    return alert?.tradeType || '调仓';
  }

  // 模块内部状态
  let mountedHeader = null;
  let els = null;
  let activeCallbacks = {};
  let docListenersCleanup = null;
  let lastAppState = null;

  let localAddDrawerOpen = false;
  let lastExplicitDrawerProp = undefined;
  let isSubmittingAdd = false;
  let isQuickAdding = false;
  let isThemePopoverOpen = false;
  let activeQuickAddCandidateId = null;
  let manualSpinTimer = null;

  function applyDrawerVisibility(isOpen, { focusInput = false } = {}) {
    if (!els?.addDrawer || !els?.toggleAddBarBtn) return;

    els.addDrawer.classList.toggle('hidden', !isOpen);
    els.toggleAddBarBtn.classList.toggle('is-active', Boolean(isOpen));
    els.toggleAddBarBtn.setAttribute('aria-expanded', isOpen ? 'true' : 'false');

    if (isOpen && focusInput && els.jinNangInput && typeof els.jinNangInput.focus === 'function') {
      const doc = mountedHeader?.ownerDocument;
      if (!doc || doc.activeElement !== els.jinNangInput) {
        els.jinNangInput.focus();
      }
    }
  }

  function setThemePopoverOpen(nextOpen) {
    isThemePopoverOpen = Boolean(nextOpen);
    if (!els?.themePopover || !els?.themePickerBtn) return;

    els.themePopover.classList.toggle('hidden', !isThemePopoverOpen);
    els.themePickerBtn.classList.toggle('is-active', isThemePopoverOpen);
    els.themePickerBtn.setAttribute('aria-expanded', isThemePopoverOpen ? 'true' : 'false');
  }

  function syncThemeOptionsActiveState(themeId) {
    if (!els?.themePopover) return;
    const targetTheme = String(themeId || 'blue');
    const optionBtns = els.themePopover.querySelectorAll('[data-theme-id]');
    optionBtns.forEach((btn) => {
      const selected = btn.getAttribute('data-theme-id') === targetTheme;
      btn.classList.toggle('is-selected', selected);
      btn.setAttribute('aria-checked', selected ? 'true' : 'false');
    });
  }

  function setAddButtonLoading(loading) {
    if (!els?.addJinNangBtn) return;
    els.addJinNangBtn.disabled = Boolean(loading);
    els.addJinNangBtn.classList.toggle('is-loading', Boolean(loading));
    if (els.addBtnIconSlot) {
      els.addBtnIconSlot.innerHTML = loading ? ICONS.spinner : ICONS.plus;
    }
  }

  function openAddDrawer(options = {}) {
    localAddDrawerOpen = true;
    if (lastAppState?.uiState && typeof lastAppState.uiState === 'object') {
      lastAppState.uiState.addDrawerOpen = true;
      lastExplicitDrawerProp = true;
    }
    const shouldFocus = options?.focus !== false;
    applyDrawerVisibility(true, { focusInput: shouldFocus });
    activeCallbacks.onToggleAddDrawer?.(true);
  }

  function closeAddDrawer() {
    localAddDrawerOpen = false;
    if (lastAppState?.uiState && typeof lastAppState.uiState === 'object') {
      lastAppState.uiState.addDrawerOpen = false;
      lastExplicitDrawerProp = false;
    }
    applyDrawerVisibility(false);
    hideError();
    activeCallbacks.onToggleAddDrawer?.(false);
  }

  function showError(message) {
    if (!els?.errorMessage || !els?.errorMessageText) return;
    const text = String(message || '').trim();
    if (!text) {
      hideError();
      return;
    }
    els.errorMessageText.textContent = text;
    els.errorMessage.classList.remove('hidden');

    // 确保抽屉可见，避免错误提示被折叠隐藏
    if (els.addDrawer?.classList.contains('hidden')) {
      localAddDrawerOpen = true;
      applyDrawerVisibility(true);
    }
  }

  function hideError() {
    if (!els?.errorMessage) return;
    els.errorMessage.classList.add('hidden');
    if (els.errorMessageText) {
      els.errorMessageText.textContent = '';
    }
  }

  async function handleSubmitAdd() {
    if (isSubmittingAdd || !els?.jinNangInput) return;
    const value = els.jinNangInput.value.trim();
    if (!value) {
      showError('请输入锦囊 ID 或有看投页面链接');
      if (typeof els.jinNangInput.focus === 'function') {
        els.jinNangInput.focus();
      }
      return;
    }

    hideError();
    isSubmittingAdd = true;
    setAddButtonLoading(true);

    try {
      const result = await activeCallbacks.onAddJinNang?.(value);
      if (result && result.success) {
        els.jinNangInput.value = '';
        hideError();
      } else if (result && result.error) {
        showError(result.error);
      }
    } catch (err) {
      showError(err?.message || '添加锦囊失败，请稍后重试');
    } finally {
      isSubmittingAdd = false;
      setAddButtonLoading(false);
    }
  }

  async function handleQuickAddTab() {
    if (isQuickAdding || !activeQuickAddCandidateId) return;
    const candidateId = String(activeQuickAddCandidateId);
    hideError();
    isQuickAdding = true;
    if (els?.quickAddTabBar) {
      els.quickAddTabBar.disabled = true;
    }

    try {
      const handler = activeCallbacks.onQuickAddTabJinNang || activeCallbacks.onAddJinNang;
      const result = await handler?.(candidateId);
      if (result && result.error && !result.success) {
        showError(result.error);
      }
    } catch (err) {
      showError(err?.message || '快捷添加失败');
    } finally {
      isQuickAdding = false;
      if (els?.quickAddTabBar) {
        els.quickAddTabBar.disabled = false;
      }
    }
  }

  function mountTopbar(headerEl, callbacks = {}) {
    if (docListenersCleanup) {
      docListenersCleanup();
      docListenersCleanup = null;
    }
    if (manualSpinTimer) {
      clearTimeout(manualSpinTimer);
      manualSpinTimer = null;
    }

    const doc = headerEl?.ownerDocument || (typeof document !== 'undefined' ? document : null);
    const targetHeader = headerEl || doc?.querySelector('header.ykt-topbar');
    if (!targetHeader) return null;

    mountedHeader = targetHeader;
    activeCallbacks = callbacks || {};
    isSubmittingAdd = false;
    isQuickAdding = false;
    isThemePopoverOpen = false;
    lastExplicitDrawerProp = undefined;

    const utils = getUtils();
    const themeOptions = Array.isArray(utils.THEME_OPTIONS) && utils.THEME_OPTIONS.length > 0
      ? utils.THEME_OPTIONS
      : FALLBACK_THEMES;

    targetHeader.classList.add('ykt-topbar');

    const pollOptionsHtml = POLL_OPTIONS.map(
      (opt) => `<option value="${utils.escapeHtml(opt.value)}"${opt.value === '1' ? ' selected' : ''}>${utils.escapeHtml(opt.label)}</option>`
    ).join('');

    const themeOptionsHtml = themeOptions
      .map(
        (opt) => `
        <button
          type="button"
          class="ykt-theme-option${opt.id === 'blue' ? ' is-selected' : ''}"
          role="menuitemradio"
          aria-checked="${opt.id === 'blue' ? 'true' : 'false'}"
          data-theme-id="${utils.escapeHtml(opt.id)}"
        >
          <span class="ykt-theme-option-left">
            <span class="ykt-theme-swatch" style="background-color: ${utils.escapeHtml(opt.color)}"></span>
            <span>${utils.escapeHtml(opt.label)}</span>
          </span>
          ${ICONS.check}
        </button>`
      )
      .join('');

    targetHeader.innerHTML = `
      <div class="ykt-topbar-row">
        <div class="ykt-status-group">
          <label class="ykt-switch" title="开启或暂停自动监控">
            <input type="checkbox" id="globalToggle" checked>
            <span class="ykt-switch-track" aria-hidden="true"></span>
          </label>
          <div class="ykt-status-meta">
            <span id="statusBadge" class="ykt-status-pill active">
              <span class="ykt-status-dot"></span>
              <span id="statusText">监控中</span>
            </span>
            <span id="globalSyncTime" class="ykt-sync-time tabular-nums hidden"></span>
          </div>
        </div>

        <div class="ykt-controls-right">
          <select id="pollIntervalSelect" class="ykt-select" title="自动轮询间隔" aria-label="自动轮询间隔">
            ${pollOptionsHtml}
          </select>

          <button
            type="button"
            id="toggleCollapseAllBtn"
            class="ykt-top-icon-btn hidden"
            data-collapsed-all="false"
            title="全部折叠"
            aria-label="全部折叠"
          >
            <span id="toggleCollapseAllIcon" style="display:inline-flex;align-items:center;">${ICONS.collapseAll}</span>
          </button>

          <div class="ykt-theme-picker-wrap" id="themePickerWrap">
            <button
              type="button"
              id="themePickerBtn"
              class="ykt-top-icon-btn"
              title="切换界面主题色"
              aria-label="切换界面主题色"
              aria-haspopup="menu"
              aria-expanded="false"
            >
              ${ICONS.palette}
              <span class="ykt-theme-indicator-dot" aria-hidden="true"></span>
            </button>
            <div id="themePopover" class="ykt-theme-popover hidden" role="menu" aria-label="主题颜色选择">
              <div class="ykt-theme-popover-title">界面主题色</div>
              ${themeOptionsHtml}
            </div>
          </div>

          <button type="button" id="refreshAllBtn" class="ykt-top-icon-btn" title="立即刷新全部锦囊" aria-label="立即刷新全部锦囊">
            ${ICONS.refresh}
          </button>

          <button
            type="button"
            id="toggleAddBarBtn"
            class="ykt-toggle-add-btn"
            title="展开或收起添加锦囊面板"
            aria-expanded="false"
            aria-controls="addDrawer"
          >
            ${ICONS.plus}
            <span class="ykt-toggle-add-label">添加</span>
          </button>
        </div>
      </div>

      <div id="addDrawer" class="ykt-add-drawer hidden">
        <div class="ykt-add-bar">
          <div class="ykt-add-input-wrap">
            ${ICONS.searchLink}
            <input
              type="text"
              id="jinNangInput"
              placeholder="输入锦囊 ID 或有看投页面链接..."
              autocomplete="off"
              spellcheck="false"
              class="ykt-add-input"
            >
          </div>
          <button type="button" id="addJinNangBtn" class="ykt-add-btn" title="添加锦囊监控">
            <span class="ykt-add-btn-icon" style="display:inline-flex;align-items:center;">${ICONS.plus}</span>
            <span>添加</span>
          </button>
        </div>

        <button type="button" id="quickAddTabBar" class="ykt-quick-add-chip hidden">
          <span class="ykt-quick-add-left">
            ${ICONS.radarBolt}
            <span class="ykt-quick-add-text" id="quickAddTabText"></span>
          </span>
          ${ICONS.arrowRight}
        </button>

        <div id="errorMessage" class="ykt-inline-alert hidden" role="alert">
          <div class="ykt-inline-alert-main">
            ${ICONS.alertCircle}
            <span id="errorMessageText" class="ykt-inline-alert-text"></span>
          </div>
          <button type="button" id="dismissErrorBtn" class="ykt-inline-alert-close" title="关闭提示" aria-label="关闭提示">
            ${ICONS.close}
          </button>
        </div>
      </div>

      <div id="tradeAlertBanner" class="ykt-trade-alert-banner hidden" role="status" aria-live="polite">
        <button type="button" id="tradeAlertMainBtn" class="ykt-trade-alert-main" title="点击跳转查看该股票">
          <span class="ykt-trade-alert-dot" aria-hidden="true"></span>
          <span id="tradeAlertText" class="ykt-trade-alert-text"></span>
        </button>
        <button type="button" id="dismissTradeAlertBtn" class="ykt-trade-alert-close" title="标记已读并关闭" aria-label="关闭提醒">
          ${ICONS.close}
        </button>
      </div>
    `;

    els = {
      globalToggle: targetHeader.querySelector('#globalToggle'),
      statusBadge: targetHeader.querySelector('#statusBadge'),
      statusText: targetHeader.querySelector('#statusText'),
      globalSyncTime: targetHeader.querySelector('#globalSyncTime'),
      pollIntervalSelect: targetHeader.querySelector('#pollIntervalSelect'),
      themePickerWrap: targetHeader.querySelector('#themePickerWrap'),
      themePickerBtn: targetHeader.querySelector('#themePickerBtn'),
      themePopover: targetHeader.querySelector('#themePopover'),
      refreshAllBtn: targetHeader.querySelector('#refreshAllBtn'),
      refreshAllIcon: targetHeader.querySelector('#refreshAllIcon'),
      toggleAddBarBtn: targetHeader.querySelector('#toggleAddBarBtn'),
      addDrawer: targetHeader.querySelector('#addDrawer'),
      jinNangInput: targetHeader.querySelector('#jinNangInput'),
      addJinNangBtn: targetHeader.querySelector('#addJinNangBtn'),
      addBtnIconSlot: targetHeader.querySelector('.ykt-add-btn-icon'),
      quickAddTabBar: targetHeader.querySelector('#quickAddTabBar'),
      quickAddTabText: targetHeader.querySelector('#quickAddTabText'),
      errorMessage: targetHeader.querySelector('#errorMessage'),
      errorMessageText: targetHeader.querySelector('#errorMessageText'),
      dismissErrorBtn: targetHeader.querySelector('#dismissErrorBtn'),
      toggleCollapseAllBtn: targetHeader.querySelector('#toggleCollapseAllBtn'),
      toggleCollapseAllIcon: targetHeader.querySelector('#toggleCollapseAllIcon'),
      tradeAlertBanner: targetHeader.querySelector('#tradeAlertBanner'),
      tradeAlertMainBtn: targetHeader.querySelector('#tradeAlertMainBtn'),
      tradeAlertText: targetHeader.querySelector('#tradeAlertText'),
      dismissTradeAlertBtn: targetHeader.querySelector('#dismissTradeAlertBtn'),
    };

    // 1. 监控总开关
    els.globalToggle?.addEventListener('change', (e) => {
      const enabled = Boolean(e.target.checked);
      const fn = activeCallbacks.onToggleMonitoring || activeCallbacks.onToggleEnabled;
      fn?.(enabled);
    });

    // 2. 轮询间隔切换
    els.pollIntervalSelect?.addEventListener('change', (e) => {
      const val = parseFloat(e.target.value);
      if (Number.isFinite(val) && val > 0) {
        const fn = activeCallbacks.onChangePollInterval || activeCallbacks.onPollIntervalChange;
        fn?.(val);
      }
    });

    // 3. 主题选择器浮层
    els.themePickerBtn?.addEventListener('click', (e) => {
      e.stopPropagation();
      setThemePopoverOpen(!isThemePopoverOpen);
    });

    els.themePopover?.addEventListener('click', (e) => {
      const target = e.target instanceof Element ? e.target : e.target?.parentElement;
      const optionBtn = target?.closest?.('[data-theme-id]');
      if (!optionBtn) return;
      e.stopPropagation();
      const themeId = optionBtn.getAttribute('data-theme-id');
      if (!themeId) return;
      syncThemeOptionsActiveState(themeId);
      setThemePopoverOpen(false);
      activeCallbacks.onChangeTheme?.(themeId);
    });

    if (doc) {
      const onDocClick = (e) => {
        if (!isThemePopoverOpen || !els?.themePickerWrap) return;
        const target = e.target;
        if (target && !els.themePickerWrap.contains(target)) {
          setThemePopoverOpen(false);
        }
      };
      const onDocKeydown = (e) => {
        if (e.key === 'Escape' && isThemePopoverOpen) {
          setThemePopoverOpen(false);
        }
      };
      doc.addEventListener('click', onDocClick);
      doc.addEventListener('keydown', onDocKeydown);
      docListenersCleanup = () => {
        doc.removeEventListener('click', onDocClick);
        doc.removeEventListener('keydown', onDocKeydown);
      };
    }

    // 4. 全部刷新按钮
    els.refreshAllBtn?.addEventListener('click', async () => {
      els.refreshAllIcon?.classList.add('spin');
      if (manualSpinTimer) clearTimeout(manualSpinTimer);
      try {
        await activeCallbacks.onRefreshAll?.();
      } catch (_) {
        // 静默兜底，避免未捕获 Promise rejection
      } finally {
        manualSpinTimer = setTimeout(() => {
          manualSpinTimer = null;
          const stillRefreshing = Boolean(
            lastAppState?.refreshState?.isRefreshing ?? lastAppState?.isRefreshing
          );
          if (!stillRefreshing) {
            els?.refreshAllIcon?.classList.remove('spin');
          }
        }, 550);
      }
    });

    // 5. 添加抽屉展开/收起切换按钮
    els.toggleAddBarBtn?.addEventListener('click', () => {
      const listEmpty =
        Array.isArray(lastAppState?.jinNangList) && lastAppState.jinNangList.length === 0;
      const currentlyOpen = !els.addDrawer?.classList.contains('hidden');

      if (listEmpty && currentlyOpen) {
        // 空列表态保持抽屉常驻打开并直接聚焦输入框
        els.jinNangInput?.focus?.();
        return;
      }

      if (currentlyOpen) {
        closeAddDrawer();
      } else {
        openAddDrawer({ focus: true });
      }
    });

    // 6. 添加锦囊输入与提交
    els.addJinNangBtn?.addEventListener('click', () => {
      handleSubmitAdd();
    });

    els.jinNangInput?.addEventListener('keydown', (e) => {
      if (e.key === 'Enter') {
        e.preventDefault();
        handleSubmitAdd();
      }
    });

    els.jinNangInput?.addEventListener('input', () => {
      if (els.errorMessage && !els.errorMessage.classList.contains('hidden')) {
        hideError();
      }
    });

    els.dismissErrorBtn?.addEventListener('click', () => {
      hideError();
    });

    // 7. 当前浏览页锦囊一键快捷添加
    els.quickAddTabBar?.addEventListener('click', () => {
      handleQuickAddTab();
    });

    // 8. 一键全部展开 / 全部折叠
    els.toggleCollapseAllBtn?.addEventListener('click', () => {
      if (els.toggleCollapseAllBtn.disabled) return;
      const allCollapsed = els.toggleCollapseAllBtn.dataset.collapsedAll === 'true';
      activeCallbacks.onToggleCollapseAll?.({ allCollapsed });
    });

    // 9. 应用内实时调仓提醒横幅（点击查看个股 / 关闭消警）
    els.tradeAlertMainBtn?.addEventListener('click', () => {
      const latestAlert = Array.isArray(lastAppState?.unreadTradeAlerts)
        ? lastAppState.unreadTradeAlerts[0]
        : null;
      if (latestAlert) {
        activeCallbacks.onClickTradeAlert?.(latestAlert);
      }
    });

    els.dismissTradeAlertBtn?.addEventListener('click', (e) => {
      e.stopPropagation();
      activeCallbacks.onDismissTradeAlerts?.();
    });

    if (lastAppState) {
      updateTopbar(lastAppState);
    }

    return els;
  }

  function updateTopbar(appState = {}) {
    lastAppState = appState;
    if (!els || !mountedHeader) return;

    const utils = getUtils();
    const doc = mountedHeader.ownerDocument;
    const settings = appState?.settings || {};
    const enabled =
      settings.enabled !== undefined ? settings.enabled !== false : appState?.enabled !== false;
    const pollInterval = settings.pollInterval ?? appState?.pollInterval ?? 1;
    const jinNangList = Array.isArray(appState?.jinNangList) ? appState.jinNangList : [];
    const totalCount = jinNangList.length;

    // 1. 同步主开关与轮询间隔
    if (els.globalToggle && els.globalToggle.checked !== enabled) {
      els.globalToggle.checked = enabled;
    }

    if (els.pollIntervalSelect && (!doc || doc.activeElement !== els.pollIntervalSelect)) {
      const intervalStr = String(pollInterval);
      if (els.pollIntervalSelect.value !== intervalStr) {
        els.pollIntervalSelect.value = intervalStr;
      }
    }

    // 2. 同步主题激活态
    const currentTheme =
      appState?.currentTheme ||
      appState?.theme ||
      appState?.uiState?.theme ||
      doc?.documentElement?.getAttribute('data-theme') ||
      'blue';
    syncThemeOptionsActiveState(currentTheme);

    // 3. 同步运行状态胶囊与刷新旋转图标
    const refreshObj = appState?.refreshState || {};
    const isRefreshing = Boolean(refreshObj.isRefreshing ?? appState?.isRefreshing);
    const refreshTargetName = refreshObj.jinNangName ?? appState?.refreshingJinNangName ?? null;
    const refreshQueueLength = Number(refreshObj.queueLength ?? appState?.queueLength ?? 0);
    const serverHealth = appState?.serverHealth || null;
    const trading = utils.getLocalTradingStatus(appState?.nowMs);

    if (els.statusBadge && els.statusText) {
      if (isRefreshing) {
        const targetLabel = refreshTargetName || '同步数据';
        els.statusBadge.className = 'ykt-status-pill refreshing';
        els.statusText.textContent = `刷新中 · ${targetLabel}`;
        els.statusBadge.title =
          refreshQueueLength > 0
            ? `正在刷新 ${targetLabel}（队列剩余 ${refreshQueueLength} 个）`
            : `正在刷新 ${targetLabel}`;
        els.refreshAllIcon?.classList.add('spin');
      } else {
        if (!manualSpinTimer) {
          els.refreshAllIcon?.classList.remove('spin');
        }

        if (!enabled) {
          els.statusBadge.className = 'ykt-status-pill paused';
          els.statusText.textContent = '监控已暂停';
          els.statusBadge.title = '自动定时刷新已关闭，仍可点击右侧按钮手动刷新';
        } else if (serverHealth && serverHealth.ok === false) {
          const warnMsg = serverHealth.message || '行情连接异常';
          els.statusBadge.className = 'ykt-status-pill warning';
          els.statusText.textContent = warnMsg;
          els.statusBadge.title = warnMsg;
        } else if (!trading.isTrading) {
          els.statusBadge.className = 'ykt-status-pill standby';
          els.statusText.textContent = trading.label;
          els.statusBadge.title =
            '周末及非交易时段不自动刷新（交易日 09:15-11:32、12:58-15:05 自动监控）';
        } else {
          els.statusBadge.className = 'ykt-status-pill active';
          els.statusText.textContent = totalCount > 0 ? `${totalCount} 个监控中` : '等待添加';
          els.statusBadge.title = '交易时段自动监控中';
        }
      }
    }

    // 4. 全局最近同步时间戳 (#globalSyncTime)
    if (els.globalSyncTime) {
      let maxFetchedAt = 0;
      const fetchedAtMap = appState?.fetchedAtMap;
      if (fetchedAtMap && typeof fetchedAtMap === 'object') {
        for (const val of Object.values(fetchedAtMap)) {
          const ts = Number(val);
          if (Number.isFinite(ts) && ts > maxFetchedAt) {
            maxFetchedAt = ts;
          }
        }
      }
      const syncClock =
        maxFetchedAt > 0 ? utils.formatSyncTimestamp(maxFetchedAt, appState?.nowMs) : '';
      if (syncClock) {
        els.globalSyncTime.textContent = `${syncClock} 同步`;
        els.globalSyncTime.title = `最近数据同步时间：${syncClock}`;
        els.globalSyncTime.classList.remove('hidden');
      } else {
        els.globalSyncTime.textContent = '';
        els.globalSyncTime.removeAttribute('title');
        els.globalSyncTime.classList.add('hidden');
      }
    }

    // 5. 当前浏览页锦囊智能快捷添加提示 (#quickAddTabBar)
    const rawTabId = appState?.uiState?.currentTabJinNangId ?? appState?.currentTabJinNangId ?? null;
    const candidateId =
      rawTabId !== null && rawTabId !== undefined && String(rawTabId).trim() !== ''
        ? String(rawTabId).trim()
        : null;
    const alreadyMonitored =
      candidateId !== null && jinNangList.some((jn) => getJinNangId(jn) === candidateId);
    const showQuickAdd = Boolean(candidateId && !alreadyMonitored);

    activeQuickAddCandidateId = showQuickAdd ? candidateId : null;
    if (els.quickAddTabBar && els.quickAddTabText) {
      if (showQuickAdd) {
        els.quickAddTabText.textContent = `检测到当前浏览页锦囊 #${candidateId} · 一键添加`;
        els.quickAddTabBar.title = `点击立即将锦囊 #${candidateId} 加入监控`;
        els.quickAddTabBar.classList.remove('hidden');
      } else {
        els.quickAddTabText.textContent = '';
        els.quickAddTabBar.classList.add('hidden');
      }
    }
    els.toggleAddBarBtn?.classList.toggle('has-suggestion', showQuickAdd);

    // 6. 可折叠添加抽屉显隐（不抢焦点、不清空用户输入）
    const explicitOpenProp = appState?.uiState?.addDrawerOpen;
    if (typeof explicitOpenProp === 'boolean' && explicitOpenProp !== lastExplicitDrawerProp) {
      localAddDrawerOpen = explicitOpenProp;
      lastExplicitDrawerProp = explicitOpenProp;
    }

    const isInputActiveOrDirty = Boolean(
      els.jinNangInput &&
        ((doc && doc.activeElement === els.jinNangInput) ||
          els.jinNangInput.value.trim().length > 0)
    );
    const hasVisibleError = Boolean(
      els.errorMessage && !els.errorMessage.classList.contains('hidden')
    );

    const isEmptyAfterHydration =
      appState?.dataHydrated !== false && totalCount === 0;

    const shouldDrawerBeOpen =
      isEmptyAfterHydration ||
      explicitOpenProp === true ||
      localAddDrawerOpen ||
      isInputActiveOrDirty ||
      hasVisibleError;

    applyDrawerVisibility(shouldDrawerBeOpen, { focusInput: false });

    // 7. 顶栏内嵌一键全部展开/折叠按钮状态同步
    if (els.toggleCollapseAllBtn) {
      if (totalCount === 0) {
        els.toggleCollapseAllBtn.classList.add('hidden');
      } else {
        els.toggleCollapseAllBtn.classList.remove('hidden');
        const collapsedSource =
          appState?.collapsedJinNang ?? appState?.collapsedJinNangIds ?? null;
        const allCollapsed =
          totalCount > 0 &&
          jinNangList.every((jn) => isIdCollapsed(collapsedSource, getJinNangId(jn)));

        const prevAttr = els.toggleCollapseAllBtn.getAttribute('data-collapsed-all');
        const nextAttr = allCollapsed ? 'true' : 'false';
        if (prevAttr !== nextAttr || !els.toggleCollapseAllIcon?.innerHTML) {
          els.toggleCollapseAllBtn.setAttribute('data-collapsed-all', nextAttr);
          if (els.toggleCollapseAllIcon) {
            els.toggleCollapseAllIcon.innerHTML = allCollapsed
              ? ICONS.expandAll
              : ICONS.collapseAll;
          }
        }
        const labelText = allCollapsed ? '全部展开' : '全部折叠';
        els.toggleCollapseAllBtn.title = labelText;
        els.toggleCollapseAllBtn.setAttribute('aria-label', labelText);
      }
    }

    // 8. 面板内实时新调仓提醒横幅（严格对齐 建仓/加仓=红、减仓=绿、清仓=岩石灰 四态色彩语义，并自动过滤跨日旧提醒）
    if (els.tradeAlertBanner && els.tradeAlertText) {
      const todayStart = typeof utils.getBeijingTodayStart === 'function'
        ? utils.getBeijingTodayStart(appState?.nowMs)
        : 0;
      const alerts = Array.isArray(appState?.unreadTradeAlerts)
        ? appState.unreadTradeAlerts.filter(a => a && (!todayStart || (Number(a.tradeTime) || 0) >= todayStart))
        : [];
      if (alerts.length === 0) {
        els.tradeAlertBanner.classList.add('hidden');
        els.tradeAlertText.innerHTML = '';
      } else {
        const latest = alerts[0];
        const cat = latest.tradeCategory || 'other';
        const isConsensusAdd = cat === 'consensus_add';
        const isConsensusRemove = cat === 'consensus_remove';
        const isClose = cat === 'close';
        const isReduce = cat === 'reduce';
        els.tradeAlertBanner.classList.toggle('is-consensus-add', isConsensusAdd);
        els.tradeAlertBanner.classList.toggle('is-consensus-remove', isConsensusRemove);
        els.tradeAlertBanner.classList.toggle('is-close', isClose);
        els.tradeAlertBanner.classList.toggle('is-sell', isReduce);
        els.tradeAlertBanner.classList.toggle('is-buy', !isConsensusAdd && !isConsensusRemove && !isClose && !isReduce);

        const actionLabel = normalizeAlertActionLabel(latest);
        const clock = utils.formatShortTime ? utils.formatShortTime(latest.tradeTime) : '';
        const moreBadge = alerts.length > 1
          ? `<span class="ykt-trade-alert-more">+${alerts.length - 1}条</span>`
          : '';
        let bodyText;
        if (isConsensusAdd) {
          const countPart = Number(latest.authorCount) > 0 ? ` (${latest.authorCount}人持有)` : '';
          bodyText = `${latest.stockName || '未知'}${countPart}`;
        } else if (isConsensusRemove) {
          const remPart = Number.isFinite(Number(latest.authorCount)) ? ` (剩${latest.authorCount}人)` : '';
          bodyText = `${latest.stockName || '未知'}${remPart}`;
        } else {
          bodyText = `${latest.stockName || '未知'} ¥${latest.price || '--'}`;
        }
        els.tradeAlertText.innerHTML =
          `<span class="ykt-trade-alert-action">${utils.escapeHtml(actionLabel)}</span>` +
          `<span class="ykt-trade-alert-body">${utils.escapeHtml(bodyText)}</span>` +
          `<span class="ykt-trade-alert-meta">${clock ? utils.escapeHtml(clock) + ' · ' : ''}${utils.escapeHtml(latest.jinNangName || '')}</span>` +
          moreBadge;
        els.tradeAlertBanner.classList.remove('hidden');
      }
    }
  }

  YKT_UI.topbar = {
    mountTopbar,
    updateTopbar,
    showError,
    hideError,
    openAddDrawer,
    closeAddDrawer,
  };
})(typeof window !== 'undefined' ? window : globalThis);
