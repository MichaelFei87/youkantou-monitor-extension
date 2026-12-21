// ============================================
// 有看投锦囊监控 - Side Panel 统一编排层
// 负责协同 topbar / consensusPanel / cardShell / summaryPanel / positionsPanel / tradesPanel
// ============================================

const DEFAULT_THEME = 'blue';

const elements = {
  topbarRoot: document.getElementById('topbarRoot'),
  mainScroll: document.getElementById('mainScroll'),
  emptyState: document.getElementById('emptyState'),
  consensusRoot: document.getElementById('consensusRoot'),
  jinNangList: document.getElementById('jinNangList'),
};

// 统一应用状态（供全部 UI 子模块共享读取与局部交互同步）
const appState = {
  dataHydrated: false,
  settings: { enabled: true, pollInterval: 1 },
  theme: DEFAULT_THEME,
  jinNangList: [],
  positions: {},
  todayTrades: {},
  recentTrades: {},
  summaries: {},
  fetchedAtMap: {},
  consensusStocks: [],
  consensusMinAuthors: 2,
  consensusCollapsed: false,
  unreadTradeAlerts: [],
  serverHealth: null,
  refreshState: {
    isRefreshing: false,
    jinNangId: null,
    jinNangName: null,
    queueLength: 0,
  },
  collapsedJinNang: new Set(),
  uiState: {
    addDrawerOpen: false,
    currentTabJinNangId: null,
    pendingDeleteId: null,
  },
};

let collapsedStateHydrated = false;
let consensusCollapsedHydrated = false;
let previousData = null; // 最近一次已提交至 DOM 的数据快照（用于无闪烁增量对比）
let dndController = null;
let initialized = false;

// 请求合并防抖、序号守卫与拖拽态渲染延迟标志
let loadDataTimeout = null;
let pendingForceFullRender = false;
let pendingResolvers = [];
let latestRequestSeq = 0;
let pendingRenderAfterDrag = false;
let pendingFullRenderAfterDrag = false;
let isAddingJinNang = false;
let topbarClockTimer = null;

// ============================================
// 生命周期初始化
// ============================================

async function initSidePanel() {
  if (initialized) return;
  initialized = true;

  try {
    // 重新获取一次节点引用，兼容动态测试环境
    elements.topbarRoot = document.getElementById('topbarRoot');
    elements.mainScroll = document.getElementById('mainScroll');
    elements.emptyState = document.getElementById('emptyState');
    elements.consensusRoot = document.getElementById('consensusRoot');
    elements.jinNangList = document.getElementById('jinNangList');

    mountTopbarModule();
    mountDragAndDropModule();
    bindEvents();
    initActiveTabDetection();

    await loadTheme();
    await loadData(true);
  } catch (err) {
    console.warn('[SidePanel] 初始化异常:', err);
  }
}

if (document.readyState === 'loading') {
  document.addEventListener('DOMContentLoaded', initSidePanel);
} else {
  initSidePanel();
}

// ============================================
// 模块挂载：Topbar 与 Drag-and-Drop
// ============================================

function mountTopbarModule() {
  const topbar = window.YKT_UI?.topbar;
  if (!topbar || !elements.topbarRoot) return;

  topbar.mountTopbar(elements.topbarRoot, {
    onToggleMonitoring: async (enabled) => {
      appState.settings.enabled = Boolean(enabled);
      topbar.updateTopbar(appState);
      await sendMessageSafe({
        type: 'UPDATE_SETTINGS',
        settings: { enabled: appState.settings.enabled },
      });
    },

    onChangePollInterval: async (pollInterval) => {
      appState.settings.pollInterval = pollInterval;
      topbar.updateTopbar(appState);
      await sendMessageSafe({
        type: 'UPDATE_SETTINGS',
        settings: { pollInterval },
      });
    },

    onChangeTheme: async (themeId) => {
      await handleThemeChange(themeId);
    },

    onRefreshAll: async () => {
      await sendMessageSafe({ type: 'FORCE_REFRESH' });
    },

    onAddJinNang: async (rawInput) => {
      return addJinNangByInput(rawInput);
    },

    onQuickAddTabJinNang: async (id) => {
      return addJinNangByInput(id);
    },

    onToggleAddDrawer: (isOpen) => {
      appState.uiState.addDrawerOpen = Boolean(isOpen);
    },

    onToggleCollapseAll: () => {
      handleToggleCollapseAll();
    },

    onClickTradeAlert: async (alert) => {
      if (!alert) return;
      appState.unreadTradeAlerts = appState.unreadTradeAlerts.filter(
        a => String(a.id) !== String(alert.id)
      );
      topbar.updateTopbar(appState);
      await sendMessageSafe({ type: 'CLEAR_UNREAD_ALERTS', alertId: alert.id });
      if (alert.stockCode) {
        openStockInXueqiu(alert.stockCode);
      }
    },

    onDismissTradeAlerts: async () => {
      appState.unreadTradeAlerts = [];
      topbar.updateTopbar(appState);
      await sendMessageSafe({ type: 'CLEAR_UNREAD_ALERTS' });
    },
  });

  topbar.updateTopbar(appState);
}

function mountDragAndDropModule() {
  const cardShell = window.YKT_UI?.cardShell;
  if (!cardShell || !elements.jinNangList) return;

  dndController = cardShell.initDragAndDrop(elements.jinNangList, {
    getScrollContainer: () => elements.mainScroll,
    onReorder: async (orderedIds) => {
      if (!Array.isArray(orderedIds) || orderedIds.length === 0) return;

      // 废弃拖拽结束前在途的旧 GET_DATA 响应，防止覆盖乐观排序
      latestRequestSeq += 1;

      appState.jinNangList = reorderJinNangArray(appState.jinNangList, orderedIds);
      if (previousData) {
        previousData = {
          ...previousData,
          jinNangList: reorderJinNangArray(previousData.jinNangList, orderedIds).map(jn => ({ ...jn })),
        };
      }

      window.YKT_UI?.topbar?.updateTopbar(appState);
      await sendMessageSafe({
        type: 'REORDER_JINNANG',
        orderedIds: orderedIds.map(String),
      });
    },
  });
}

function reorderJinNangArray(list, orderedIds) {
  if (!Array.isArray(list)) return [];
  if (!Array.isArray(orderedIds) || orderedIds.length === 0) return [...list];

  const byId = new Map(list.map(item => [String(item.id), item]));
  const seen = new Set();
  const reordered = [];

  for (const rawId of orderedIds) {
    if (rawId === null || rawId === undefined) continue;
    const id = String(rawId).trim();
    if (!id || seen.has(id) || !byId.has(id)) continue;
    seen.add(id);
    reordered.push(byId.get(id));
  }

  for (const item of list) {
    const id = String(item.id);
    if (!seen.has(id)) {
      seen.add(id);
      reordered.push(item);
    }
  }

  return reordered;
}

// ============================================
// 数据加载与拖拽安全增量渲染
// ============================================

function createDataSnapshot(state) {
  return {
    jinNangList: (state.jinNangList || []).map(jn => ({ ...jn })),
    positions: { ...(state.positions || {}) },
    todayTrades: { ...(state.todayTrades || {}) },
    recentTrades: { ...(state.recentTrades || {}) },
    summaries: { ...(state.summaries || {}) },
    fetchedAtMap: { ...(state.fetchedAtMap || {}) },
    consensusStocks: Array.isArray(state.consensusStocks) ? state.consensusStocks : [],
    consensusMinAuthors: state.consensusMinAuthors || 2,
    consensusCollapsed: Boolean(state.consensusCollapsed),
    refreshingId: state.refreshState?.jinNangId || null,
  };
}

function loadData(forceFullRender = false) {
  if (forceFullRender) {
    pendingForceFullRender = true;
  }
  if (loadDataTimeout) {
    clearTimeout(loadDataTimeout);
  }

  return new Promise((resolve) => {
    pendingResolvers.push(resolve);
    loadDataTimeout = setTimeout(async () => {
      loadDataTimeout = null;
      const shouldFullRender = pendingForceFullRender;
      pendingForceFullRender = false;
      const resolvers = pendingResolvers;
      pendingResolvers = [];
      const seq = ++latestRequestSeq;

      try {
        const response = await sendMessageSafe({ type: 'GET_DATA' });
        if (seq !== latestRequestSeq) return;

        if (response && !response.error) {
          if (response.theme && response.theme !== appState.theme) {
            applyTheme(response.theme);
          }

          const nextList = Array.isArray(response.jinNangList) ? response.jinNangList : [];
          if (!collapsedStateHydrated && Array.isArray(response.collapsedJinNangIds)) {
            appState.collapsedJinNang.clear();
            response.collapsedJinNangIds.forEach(id => appState.collapsedJinNang.add(String(id)));
            collapsedStateHydrated = true;
          }
          if (collapsedStateHydrated) {
            const validIds = new Set(nextList.map(jn => String(jn.id)));
            for (const id of [...appState.collapsedJinNang]) {
              if (!validIds.has(id)) {
                appState.collapsedJinNang.delete(id);
              }
            }
          }

          appState.dataHydrated = true;
          appState.settings = response.settings || { enabled: true, pollInterval: 1 };
          appState.jinNangList = nextList;
          appState.positions = response.positions || {};
          appState.todayTrades = response.todayTrades || {};
          appState.recentTrades = response.recentTrades || {};
          appState.summaries = response.summaries || {};
          appState.fetchedAtMap = response.fetchedAtMap || {};
          appState.consensusStocks = Array.isArray(response.consensusStocks)
            ? response.consensusStocks
            : [];
          appState.consensusMinAuthors = Number(response.consensusMinAuthors) >= 2
            ? Number(response.consensusMinAuthors)
            : 2;
          if (!consensusCollapsedHydrated && typeof response.consensusCollapsed === 'boolean') {
            appState.consensusCollapsed = response.consensusCollapsed;
            consensusCollapsedHydrated = true;
          }
          appState.unreadTradeAlerts = Array.isArray(response.unreadTradeAlerts)
            ? response.unreadTradeAlerts
            : [];
          appState.serverHealth = response.serverHealth || null;

          const activeRefreshId = response.refreshing ? String(response.refreshing) : null;
          const queueLength = Number(response.queueLength) || 0;
          const isBusy = Boolean(activeRefreshId || queueLength > 0);
          appState.refreshState = {
            isRefreshing: isBusy,
            jinNangId: activeRefreshId,
            jinNangName: activeRefreshId
              ? (nextList.find(jn => String(jn.id) === activeRefreshId)?.name || null)
              : (queueLength > 0 ? '准备下一个' : null),
            queueLength,
          };
        }

        // 若用户正在拖拽卡片，绝不改动列表 DOM，待拖拽释放后立即补齐增量渲染
        if (dndController?.isDragging()) {
          window.YKT_UI?.topbar?.updateTopbar(appState);
          pendingRenderAfterDrag = true;
          if (shouldFullRender || !previousData) {
            pendingFullRenderAfterDrag = true;
          }
          return;
        }

        commitRender(shouldFullRender || !previousData);
      } catch (error) {
        console.warn('[SidePanel] 加载数据失败:', error);
      } finally {
        resolvers.forEach(fn => fn());
      }
    }, 80);
  });
}

function renderConsensusPanel() {
  if (!elements.consensusRoot) return;
  const consensusPanel = window.YKT_UI?.consensusPanel;
  const stocks = Array.isArray(appState.consensusStocks) ? appState.consensusStocks : [];

  if (!consensusPanel || stocks.length === 0) {
    elements.consensusRoot.classList.add('hidden');
    if (elements.consensusRoot.innerHTML !== '') {
      elements.consensusRoot.innerHTML = '';
    }
    return;
  }

  const nextHtml = consensusPanel.renderConsensusSection(stocks, {
    collapsed: appState.consensusCollapsed,
    minAuthors: appState.consensusMinAuthors,
  });

  if (elements.consensusRoot.innerHTML !== nextHtml) {
    elements.consensusRoot.innerHTML = nextHtml;
  }
  elements.consensusRoot.classList.remove('hidden');
}

function commitRender(forceFull = false) {
  window.YKT_UI?.topbar?.updateTopbar(appState);

  if (forceFull || !previousData) {
    renderConsensusPanel();
    renderJinNangList();
  } else {
    renderConsensusPanel();
    renderUIIncremental();
  }

  previousData = createDataSnapshot(appState);
}

function flushDeferredRenderIfIdle() {
  if (!pendingRenderAfterDrag) return;
  if (dndController?.isDragging()) return;

  const shouldFull = pendingFullRenderAfterDrag;
  pendingRenderAfterDrag = false;
  pendingFullRenderAfterDrag = false;
  commitRender(shouldFull);
}

function renderUI() {
  commitRender(true);
}

function renderUIIncremental() {
  const prevList = previousData?.jinNangList || [];
  const newList = appState.jinNangList || [];
  const domCardsCount = elements.jinNangList
    ? elements.jinNangList.querySelectorAll('.jinnang-section').length
    : 0;

  const listChanged =
    domCardsCount !== newList.length ||
    prevList.length !== newList.length ||
    prevList.some((jn, i) => String(jn.id) !== String(newList[i]?.id));

  if (listChanged) {
    renderJinNangList();
    return;
  }

  newList.forEach((jinNang, idx) => {
    const jnId = String(jinNang.id);
    const prevJinNang = prevList[idx];
    const prevPositions = previousData?.positions?.[jnId];
    const prevTrades = previousData?.todayTrades?.[jnId];
    const prevRecentTrades = previousData?.recentTrades?.[jnId];
    const prevSummary = previousData?.summaries?.[jnId];

    const newPositions = appState.positions[jnId];
    const newTrades = appState.todayTrades[jnId];
    const newRecentTrades = appState.recentTrades?.[jnId];
    const newSummary = appState.summaries?.[jnId];

    const contentChanged =
      prevJinNang?.name !== jinNang.name ||
      JSON.stringify(prevPositions) !== JSON.stringify(newPositions) ||
      JSON.stringify(prevTrades) !== JSON.stringify(newTrades) ||
      JSON.stringify(prevRecentTrades) !== JSON.stringify(newRecentTrades) ||
      JSON.stringify(prevSummary) !== JSON.stringify(newSummary);

    const shellChanged =
      previousData?.fetchedAtMap?.[jnId] !== appState.fetchedAtMap?.[jnId] ||
      previousData?.refreshingId === jnId ||
      appState.refreshState?.jinNangId === jnId;

    if (contentChanged) {
      updateSingleCard(jinNang);
    } else if (shellChanged) {
      const card = findCardElementById(jnId);
      if (card) {
        window.YKT_UI?.cardShell?.syncCardShellState(card, jinNang, appState);
      }
    }
  });

  syncFilterAndEmptyStates();
}

function renderCardInnerSections(jinNang) {
  const jnId = String(jinNang.id);
  const positions = appState.positions?.[jnId] || [];

  return window.YKT_UI?.positionsPanel
    ? window.YKT_UI.positionsPanel.renderPositionsSection(positions, jnId, appState)
    : '';
}

function renderJinNangList() {
  if (!elements.jinNangList) return;

  const list = appState.jinNangList || [];
  if (list.length === 0) {
    elements.jinNangList.innerHTML = '';
    syncFilterAndEmptyStates();
    return;
  }

  const cardShell = window.YKT_UI?.cardShell;
  if (!cardShell) return;

  elements.jinNangList.innerHTML = list
    .map(jinNang => cardShell.renderJinNangCard(jinNang, appState, renderCardInnerSections(jinNang)))
    .join('');

  syncFilterAndEmptyStates();
}

function updateSingleCard(jinNang) {
  const jnId = String(jinNang.id);
  const card = findCardElementById(jnId);
  if (!card) return;

  window.YKT_UI?.cardShell?.syncCardShellState(card, jinNang, appState);

  const contentEl = card.querySelector('.ykt-jinnang-content');
  if (contentEl) {
    contentEl.innerHTML = renderCardInnerSections(jinNang);
  }
}

function findCardElementById(jnId) {
  if (!elements.jinNangList || !jnId) return null;
  const targetId = String(jnId);
  const cards = elements.jinNangList.querySelectorAll('.jinnang-section');
  for (const card of cards) {
    if (String(card.dataset?.id ?? card.getAttribute('data-id') ?? '') === targetId) {
      return card;
    }
  }
  return null;
}

// ============================================
// 空状态与批量展开/折叠
// ============================================

function syncFilterAndEmptyStates() {
  const list = appState.jinNangList || [];
  if (list.length === 0) {
    elements.emptyState?.classList.remove('hidden');
    elements.jinNangList?.classList.add('hidden');
  } else {
    elements.emptyState?.classList.add('hidden');
    elements.jinNangList?.classList.remove('hidden');
  }
}

function handleToggleCollapseAll() {
  const list = appState.jinNangList || [];
  if (list.length === 0) return;

  const allCollapsed = list.every(jn =>
    appState.collapsedJinNang.has(String(jn.id))
  );

  for (const jn of list) {
    const jnId = String(jn.id);
    if (allCollapsed) {
      appState.collapsedJinNang.delete(jnId);
    } else {
      appState.collapsedJinNang.add(jnId);
    }
    const cardEl = findCardElementById(jnId);
    if (cardEl) {
      window.YKT_UI?.cardShell?.syncCardShellState(cardEl, jn, appState);
    }
  }

  window.YKT_UI?.topbar?.updateTopbar(appState);
  sendMessageSafe({
    type: 'UPDATE_COLLAPSED_IDS',
    collapsedIds: [...appState.collapsedJinNang],
  });
}

function handleToggleSingleCollapse(cardEl, jnId) {
  const idStr = String(jnId ?? '');
  if (!idStr) return;

  if (appState.collapsedJinNang.has(idStr)) {
    appState.collapsedJinNang.delete(idStr);
  } else {
    appState.collapsedJinNang.add(idStr);
  }

  const jinNang = appState.jinNangList.find(jn => String(jn.id) === idStr) || { id: idStr };
  const targetCard = cardEl || findCardElementById(idStr);
  if (targetCard) {
    window.YKT_UI?.cardShell?.syncCardShellState(targetCard, jinNang, appState);
  } else {
    renderJinNangList();
  }

  window.YKT_UI?.topbar?.updateTopbar(appState);
  sendMessageSafe({
    type: 'UPDATE_COLLAPSED_IDS',
    collapsedIds: [...appState.collapsedJinNang],
  });
}

// ============================================
// 统一事件委托与后台消息订阅
// ============================================

function handleJinNangListClick(e) {
  const target = e.target instanceof Element ? e.target : e.target?.parentElement;
  if (!target || typeof target.closest !== 'function') return;

  // 1. 持仓面板交互（代码复制、仓位/盈亏排序、已清仓折叠、雪球跳转）
  if (
    window.YKT_UI?.positionsPanel?.handlePositionsClick(target, e, appState, {
      onOpenStock: openStockInXueqiu,
    })
  ) {
    return;
  }

  // 2. 交易面板交互（今日/最近切换、空态跳转最近、折叠摘要展开、雪球跳转）
  if (
    window.YKT_UI?.tradesPanel?.handleTradesClick(target, e, appState, {
      onOpenStock: openStockInXueqiu,
    })
  ) {
    return;
  }

  // 3. 卡片外壳交互（打开原网页、单卡刷新、行内两步确认移除、折叠与雷达条展开）
  window.YKT_UI?.cardShell?.handleCardShellClick(target, e, appState, {
    onOpenJinNangPage: (jnId) => {
      openJinNangPage(jnId);
    },
    onRefreshSingle: async (jnId) => {
      await sendMessageSafe({ type: 'REFRESH_SINGLE', jinNangId: String(jnId) });
    },
    onRemoveJinNang: async (jnId) => {
      await removeJinNangConfirmed(jnId);
    },
    onToggleCollapse: (cardEl, jnId) => {
      handleToggleSingleCollapse(cardEl, jnId);
    },
  });
}

function playTradeAlertChime() {
  try {
    const AudioCtx = window.AudioContext || window.webkitAudioContext;
    if (!AudioCtx) return;
    const ctx = new AudioCtx();
    if (ctx.state === 'suspended' && typeof ctx.resume === 'function') {
      ctx.resume().catch(() => {});
    }
    const now = ctx.currentTime;
    const notes = [880, 1174.66]; // A5 -> D6 清脆双音提示
    notes.forEach((freq, idx) => {
      const osc = ctx.createOscillator();
      const gain = ctx.createGain();
      osc.type = 'sine';
      osc.frequency.setValueAtTime(freq, now + idx * 0.11);
      gain.gain.setValueAtTime(0.0001, now + idx * 0.11);
      gain.gain.exponentialRampToValueAtTime(0.08, now + idx * 0.11 + 0.02);
      gain.gain.exponentialRampToValueAtTime(0.0001, now + idx * 0.11 + 0.16);
      osc.connect(gain);
      gain.connect(ctx.destination);
      osc.start(now + idx * 0.11);
      osc.stop(now + idx * 0.11 + 0.18);
    });
    setTimeout(() => ctx.close().catch(() => {}), 500);
  } catch (_) {}
}

function handleConsensusToggleCollapse() {
  appState.consensusCollapsed = !appState.consensusCollapsed;
  renderConsensusPanel();
  if (previousData) {
    previousData.consensusCollapsed = appState.consensusCollapsed;
  }
  sendMessageSafe({
    type: 'UPDATE_CONSENSUS_COLLAPSED',
    collapsed: appState.consensusCollapsed,
  });
}

function handleConsensusRootClick(e) {
  const target = e.target instanceof Element ? e.target : e.target?.parentElement;
  if (!target || typeof target.closest !== 'function') return;
  window.YKT_UI?.consensusPanel?.handleConsensusClick(target, e, {
    onOpenStock: openStockInXueqiu,
    onToggleCollapse: handleConsensusToggleCollapse,
  });
}

function handleConsensusRootKeyDown(e) {
  if (e.key !== 'Enter' && e.key !== ' ') return;
  const target = e.target instanceof Element ? e.target : e.target?.parentElement;
  if (target?.closest?.('.ykt-consensus-header')) {
    e.preventDefault();
    handleConsensusToggleCollapse();
  }
}

function bindEvents() {
  elements.consensusRoot?.addEventListener('click', handleConsensusRootClick);
  elements.consensusRoot?.addEventListener('keydown', handleConsensusRootKeyDown);
  elements.jinNangList?.addEventListener('click', handleJinNangListClick);

  // 拖拽结束检测：一旦拖拽释放且存在挂起更新，立即无损补齐 DOM 渲染
  const scheduleFlushCheck = () => {
    if (!pendingRenderAfterDrag) return;
    setTimeout(flushDeferredRenderIfIdle, 0);
  };
  document.addEventListener('pointerup', scheduleFlushCheck);
  document.addEventListener('pointercancel', scheduleFlushCheck);
  document.addEventListener('keyup', scheduleFlushCheck);
  document.addEventListener('focusout', scheduleFlushCheck);
  window.addEventListener('blur', scheduleFlushCheck);

  // 每分钟刷新顶栏交易时段/午休/跨日状态，避免侧边栏常开时状态胶囊滞后
  if (!topbarClockTimer) {
    topbarClockTimer = setInterval(() => {
      window.YKT_UI?.topbar?.updateTopbar(appState);
    }, 60000);
  }

  chrome.runtime?.onMessage?.addListener?.((message) => {
    if (!message || typeof message !== 'object') return;
    if (message.type === 'DATA_UPDATED') {
      loadData();
    } else if (message.type === 'NEW_TRADE_ALERTS') {
      const incoming = Array.isArray(message.alerts) ? message.alerts : [];
      if (incoming.length > 0) {
        const byId = new Map();
        for (const a of [...incoming, ...appState.unreadTradeAlerts]) {
          if (a && a.id && !byId.has(a.id)) byId.set(a.id, a);
        }
        appState.unreadTradeAlerts = [...byId.values()].sort(
          (a, b) => (b.tradeTime || 0) - (a.tradeTime || 0)
        );
        window.YKT_UI?.topbar?.updateTopbar(appState);
        playTradeAlertChime();
      }
    } else if (message.type === 'SERVER_HEALTH_UPDATED') {
      appState.serverHealth = message.serverHealth || null;
      window.YKT_UI?.topbar?.updateTopbar(appState);
    } else if (message.type === 'REFRESH_STATUS') {
      updateCardRefreshStatus(
        message.jinNangId,
        message.jinNangName,
        message.isRefreshing,
        message.queueLength
      );
    }
  });
}

function updateCardRefreshStatus(jinNangId, jinNangName, isRefreshing, queueLength) {
  const prevRefreshingId = appState.refreshState.jinNangId;
  const nextQueueLen = Number(queueLength) || 0;

  if (!jinNangId && !isRefreshing && nextQueueLen <= 0) {
    appState.refreshState = {
      isRefreshing: false,
      jinNangId: null,
      jinNangName: null,
      queueLength: 0,
    };
  } else if (isRefreshing) {
    const idStr = jinNangId ? String(jinNangId) : null;
    const resolvedName =
      jinNangName ||
      (idStr ? appState.jinNangList.find(jn => String(jn.id) === idStr)?.name || null : null);
    appState.refreshState = {
      isRefreshing: true,
      jinNangId: idStr,
      jinNangName: resolvedName,
      queueLength: nextQueueLen,
    };
  } else if (nextQueueLen > 0) {
    appState.refreshState = {
      isRefreshing: true,
      jinNangId: null,
      jinNangName: '准备下一个',
      queueLength: nextQueueLen,
    };
  } else {
    appState.refreshState = {
      isRefreshing: false,
      jinNangId: null,
      jinNangName: null,
      queueLength: 0,
    };
  }

  window.YKT_UI?.topbar?.updateTopbar(appState);

  if (dndController?.isDragging()) {
    pendingRenderAfterDrag = true;
    return;
  }

  const affectedIds = new Set(
    [prevRefreshingId, appState.refreshState.jinNangId].filter(Boolean).map(String)
  );
  if (elements.jinNangList) {
    elements.jinNangList.querySelectorAll('.jinnang-section.refreshing').forEach((el) => {
      if (el.dataset?.id) affectedIds.add(String(el.dataset.id));
    });
  }

  for (const idStr of affectedIds) {
    const cardEl = findCardElementById(idStr);
    const jinNang = appState.jinNangList.find(jn => String(jn.id) === idStr) || { id: idStr };
    if (cardEl) {
      window.YKT_UI?.cardShell?.syncCardShellState(cardEl, jinNang, appState);
    }
  }
}

// ============================================
// 锦囊添加、无阻塞移除与页面跳转
// ============================================

function parseJinNangInput(input) {
  if (input === null || input === undefined) return null;
  const trimmed = String(input).trim();
  if (!trimmed) return null;
  const urlMatch = trimmed.match(/jinNang\/(\d+)/i);
  if (urlMatch) return urlMatch[1];
  if (/^\d+$/.test(trimmed)) return trimmed;
  return null;
}

async function addJinNangByInput(rawInput) {
  if (isAddingJinNang) {
    return { success: false, error: '正在添加中，请稍候' };
  }

  const text = String(rawInput ?? '').trim();
  if (!text) {
    return { success: false, error: '请输入锦囊 ID 或有看投页面链接' };
  }

  const jinNangId = parseJinNangInput(text);
  if (!jinNangId) {
    return { success: false, error: '无效的锦囊 ID 或链接格式' };
  }

  if (appState.jinNangList.some(jn => String(jn.id) === String(jinNangId))) {
    return { success: false, error: '该锦囊已在监控列表中' };
  }

  isAddingJinNang = true;
  try {
    const response = await sendMessageSafe({
      type: 'ADD_JINNANG',
      jinNangId,
    });

    if (response?.success) {
      await loadData();
      return { success: true };
    }
    return { success: false, error: response?.error || '添加失败' };
  } catch (error) {
    return { success: false, error: '添加失败: ' + (error?.message || '未知错误') };
  } finally {
    isAddingJinNang = false;
  }
}

async function removeJinNangConfirmed(jinNangId) {
  const idStr = String(jinNangId ?? '').trim();
  if (!idStr) return;

  // 已在 cardShell 完成行内两步确认，此处严禁再次调用 window.confirm！
  latestRequestSeq += 1;

  appState.collapsedJinNang.delete(idStr);
  if (String(appState.uiState.pendingDeleteId ?? '') === idStr) {
    appState.uiState.pendingDeleteId = null;
  }

  appState.jinNangList = appState.jinNangList.filter(jn => String(jn.id) !== idStr);
  delete appState.positions[idStr];
  delete appState.todayTrades[idStr];
  delete appState.recentTrades[idStr];
  delete appState.summaries[idStr];
  delete appState.fetchedAtMap[idStr];

  const cardEl = findCardElementById(idStr);
  if (cardEl && cardEl.parentNode) {
    cardEl.parentNode.removeChild(cardEl);
  }

  if (appState.jinNangList.length < (appState.consensusMinAuthors || 2)) {
    appState.consensusStocks = [];
    renderConsensusPanel();
  }

  syncFilterAndEmptyStates();
  window.YKT_UI?.topbar?.updateTopbar(appState);
  previousData = createDataSnapshot(appState);

  try {
    await sendMessageSafe({
      type: 'REMOVE_JINNANG',
      jinNangId: idStr,
    });
  } catch (error) {
    console.warn('[SidePanel] 删除锦囊失败:', error);
  }
}

function openJinNangPage(jnId) {
  const idStr = String(jnId ?? '').trim();
  if (!idStr) return;
  try {
    const res = chrome.tabs?.create?.({
      url: `https://youkantou.emoney.cn/jinNang/${encodeURIComponent(idStr)}`,
      active: true,
    });
    if (res && typeof res.catch === 'function') {
      res.catch(() => {});
    }
  } catch (_) {}
}

function openStockInXueqiu(stockCode) {
  if (!stockCode) return;
  sendMessageSafe({
    type: 'OPEN_STOCK_PAGE',
    stockCode: String(stockCode).trim(),
  });
}

// ============================================
// 当前活动标签页锦囊智能识别
// ============================================

function extractJinNangIdFromTabUrl(url) {
  if (typeof url !== 'string' || !url) return null;
  const match = url.match(/jinNang\/(\d+)/i);
  return match ? match[1] : null;
}

async function syncActiveTabJinNang() {
  if (!chrome?.tabs?.query) return;
  try {
    const tabs = await chrome.tabs.query({ active: true, currentWindow: true });
    const activeUrl = Array.isArray(tabs) && tabs[0] ? tabs[0].url : '';
    const detectedId = extractJinNangIdFromTabUrl(activeUrl);
    if (appState.uiState.currentTabJinNangId !== detectedId) {
      appState.uiState.currentTabJinNangId = detectedId;
      window.YKT_UI?.topbar?.updateTopbar(appState);
    }
  } catch (_) {
    // 忽略受限页面或窗口销毁时的查询异常
  }
}

function initActiveTabDetection() {
  if (!chrome?.tabs) return;
  syncActiveTabJinNang();

  chrome.tabs.onActivated?.addListener?.(() => {
    syncActiveTabJinNang();
  });

  chrome.tabs.onUpdated?.addListener?.((_tabId, changeInfo, tab) => {
    if (!tab?.active) return;
    if (changeInfo?.url || changeInfo?.status === 'complete') {
      syncActiveTabJinNang();
    }
  });
}

// ============================================
// 主题管理与跨进程安全通信
// ============================================

function normalizeSupportedTheme(themeId) {
  const validIds = new Set((window.YKT_UI?.utils?.THEME_OPTIONS || []).map(o => o.id));
  if (themeId && validIds.has(themeId)) return themeId;
  return DEFAULT_THEME;
}

function applyTheme(themeId) {
  const nextTheme = normalizeSupportedTheme(themeId);
  appState.theme = nextTheme;
  document.documentElement.setAttribute('data-theme', nextTheme);
}

async function loadTheme() {
  try {
    const data = await chrome.storage?.local?.get?.(['theme']);
    const savedTheme = data?.theme || DEFAULT_THEME;
    applyTheme(savedTheme);
    window.YKT_UI?.topbar?.updateTopbar(appState);
  } catch (_) {
    applyTheme(DEFAULT_THEME);
  }
}

async function handleThemeChange(themeId) {
  const nextTheme = themeId || DEFAULT_THEME;
  applyTheme(nextTheme);
  window.YKT_UI?.topbar?.updateTopbar(appState);

  // 统一交由 background.js 在全局存储互斥锁内持久化主题
  await sendMessageSafe({
    type: 'UPDATE_THEME',
    theme: nextTheme,
  });
}

async function sendMessageSafe(payload) {
  if (!chrome?.runtime?.id || !chrome?.runtime?.sendMessage) return null;
  try {
    return await chrome.runtime.sendMessage(payload);
  } catch (err) {
    console.warn('[SidePanel] sendMessage 异常:', payload?.type, err?.message || err);
    return null;
  }
}

// 导出调试与自动化测试句柄
window.YKT_APP = {
  appState,
  loadData,
  renderUI,
  syncActiveTabJinNang,
  flushDeferredRenderIfIdle,
};
