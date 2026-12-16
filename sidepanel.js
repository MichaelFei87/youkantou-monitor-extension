// ============================================
// 有看投锦囊监控 - Side Panel 逻辑
// ============================================

const DEFAULT_THEME = 'blue';

const elements = {
  globalToggle: document.getElementById('globalToggle'),
  pollIntervalSelect: document.getElementById('pollIntervalSelect'),
  statusBadge: document.getElementById('statusBadge'),
  statusText: document.getElementById('statusText'),
  refreshAllBtn: document.getElementById('refreshAllBtn'),
  refreshAllIcon: document.getElementById('refreshAllIcon'),
  jinNangInput: document.getElementById('jinNangInput'),
  addJinNangBtn: document.getElementById('addJinNangBtn'),
  errorMessage: document.getElementById('errorMessage'),
  jinNangList: document.getElementById('jinNangList'),
  emptyState: document.getElementById('emptyState'),
};

// 状态
let currentData = {
  settings: { enabled: true, pollInterval: 1 },
  jinNangList: [],
  positions: {},
  todayTrades: {},
  recentTrades: {},
  summaries: {},
  fetchedAtMap: {},
  serverHealth: null,
};

let refreshState = {
  isRefreshing: false,
  jinNangId: null,
  jinNangName: null,
  queueLength: 0,
};

const collapsedJinNang = new Set();
let collapsedStateHydrated = false;
const tradeViewMode = {};
let currentTheme = DEFAULT_THEME;
let previousData = null;

// 防抖合并与请求序号控制（防止悬空 Promise 与乱序响应覆盖新数据）
let loadDataTimeout = null;
let pendingForceFullRender = false;
let pendingResolvers = [];
let latestRequestSeq = 0;
let isAddingJinNang = false;

// ============================================
// 初始化
// ============================================

document.addEventListener('DOMContentLoaded', async () => {
  bindEvents();
  await loadTheme();
  await loadData(true);
});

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
        const response = await chrome.runtime.sendMessage({ type: 'GET_DATA' });
        if (seq !== latestRequestSeq) return;

        if (response && !response.error) {
          previousData = currentData;

          if (response.theme && response.theme !== currentTheme) {
            currentTheme = response.theme;
            applyTheme(currentTheme);
          }

          if (!collapsedStateHydrated && Array.isArray(response.collapsedJinNangIds)) {
            collapsedJinNang.clear();
            response.collapsedJinNangIds.forEach(id => collapsedJinNang.add(String(id)));
            collapsedStateHydrated = true;
          }

          currentData = {
            settings: response.settings || { enabled: true, pollInterval: 1 },
            jinNangList: response.jinNangList || [],
            positions: response.positions || {},
            todayTrades: response.todayTrades || {},
            recentTrades: response.recentTrades || {},
            summaries: response.summaries || {},
            fetchedAtMap: response.fetchedAtMap || {},
            serverHealth: response.serverHealth || null,
          };

          const activeRefreshId = response.refreshing ? String(response.refreshing) : null;
          const isBusy = Boolean(activeRefreshId || response.queueLength > 0);
          refreshState = {
            isRefreshing: isBusy,
            jinNangId: activeRefreshId,
            jinNangName: activeRefreshId
              ? (currentData.jinNangList.find(jn => String(jn.id) === activeRefreshId)?.name || null)
              : null,
            queueLength: response.queueLength || 0,
          };
        }

        if (elements.pollIntervalSelect) {
          elements.pollIntervalSelect.value = String(currentData.settings.pollInterval ?? 1);
        }
        if (elements.globalToggle) {
          elements.globalToggle.checked = currentData.settings.enabled !== false;
        }

        if (shouldFullRender || !previousData) {
          renderUI();
        } else {
          renderUIIncremental();
        }

        syncRefreshingCardHighlight();
      } catch (error) {
        console.error('加载数据失败:', error);
      } finally {
        resolvers.forEach(fn => fn());
      }
    }, 80);
  });
}

function renderUI() {
  renderTopStatus();
  renderJinNangList();
}

// 增量渲染 - 只更新有变化的部分，避免UI闪烁
function renderUIIncremental() {
  renderTopStatus();

  const prevList = previousData?.jinNangList || [];
  const newList = currentData.jinNangList || [];

  const listChanged = prevList.length !== newList.length ||
    prevList.some((jn, i) => String(jn.id) !== String(newList[i]?.id));

  if (listChanged) {
    renderJinNangList();
  } else {
    newList.forEach((jinNang, idx) => {
      const jnId = String(jinNang.id);
      const prevJinNang = prevList[idx];
      const prevPositions = previousData?.positions?.[jnId];
      const prevTrades = previousData?.todayTrades?.[jnId];
      const prevRecentTrades = previousData?.recentTrades?.[jnId];
      const prevSummary = previousData?.summaries?.[jnId];

      const newPositions = currentData.positions[jnId];
      const newTrades = currentData.todayTrades[jnId];
      const newRecentTrades = currentData.recentTrades?.[jnId];
      const newSummary = currentData.summaries?.[jnId];

      const dataChanged =
        prevJinNang?.name !== jinNang.name ||
        JSON.stringify(prevPositions) !== JSON.stringify(newPositions) ||
        JSON.stringify(prevTrades) !== JSON.stringify(newTrades) ||
        JSON.stringify(prevRecentTrades) !== JSON.stringify(newRecentTrades) ||
        JSON.stringify(prevSummary) !== JSON.stringify(newSummary);

      if (dataChanged) {
        updateSingleCard(jinNang);
      }
    });
  }
}

function updateSingleCard(jinNang) {
  const jnId = String(jinNang.id);
  const card = document.querySelector(`.jinnang-section[data-id="${jnId}"]`);
  if (!card) return;

  const titleEl = card.querySelector('.jinnang-title-link');
  if (titleEl) {
    titleEl.textContent = jinNang.name || `锦囊 ${jinNang.id}`;
    titleEl.title = formatJinNangTooltip(jinNang);
  }

  const contentEl = card.querySelector('.ykt-jinnang-content');
  if (!contentEl) return;

  const summary = currentData.summaries?.[jnId];
  const positions = currentData.positions[jnId] || [];
  const trades = currentData.todayTrades[jnId] || [];
  const totalWeight = positions.reduce((sum, pos) => sum + (pos.weight || 0), 0);

  contentEl.innerHTML = `
    ${renderSummarySection(summary)}
    ${renderPositionsSection(positions, jnId, totalWeight)}
    ${renderTradesSection(trades, jnId)}
  `;
}

function getCollapseIconSvg(isCollapsed) {
  return isCollapsed
    ? '<svg class="w-4 h-4" fill="none" stroke="currentColor" viewBox="0 0 24 24"><path stroke-linecap="round" stroke-linejoin="round" stroke-width="2" d="M9 5l7 7-7 7"></path></svg>'
    : '<svg class="w-4 h-4" fill="none" stroke="currentColor" viewBox="0 0 24 24"><path stroke-linecap="round" stroke-linejoin="round" stroke-width="2" d="M19 9l-7 7-7-7"></path></svg>';
}

function toggleCardCollapse(card, id) {
  const jnId = String(id || '');
  if (!jnId) return;

  const nowCollapsed = !collapsedJinNang.has(jnId);
  if (nowCollapsed) {
    collapsedJinNang.add(jnId);
  } else {
    collapsedJinNang.delete(jnId);
  }

  chrome.runtime.sendMessage({
    type: 'UPDATE_COLLAPSED_IDS',
    collapsedIds: [...collapsedJinNang],
  }).catch(() => {});

  const contentEl = card?.querySelector('.ykt-jinnang-content');
  const collapseBtn = card?.querySelector('.collapse-btn');
  if (contentEl && collapseBtn) {
    contentEl.classList.toggle('expanded', !nowCollapsed);
    collapseBtn.title = nowCollapsed ? '展开' : '折叠';
    collapseBtn.innerHTML = getCollapseIconSvg(nowCollapsed);
  } else {
    renderJinNangList();
  }
}

// 统一事件委托：挂载在 #jinNangList 容器上，杜绝局部更新后重绑错乱或重复监听
async function handleJinNangListClick(e) {
  const target = e.target instanceof Element ? e.target : e.target?.parentElement;
  if (!target || typeof target.closest !== 'function') return;

  // 1. 交易记录“今日 / 最近”Tab 切换（点击已激活 Tab 则收起回摘要态）
  const tabBtn = target.closest('.ykt-tab-btn');
  if (tabBtn) {
    e.preventDefault();
    e.stopPropagation();
    const jnId = tabBtn.dataset.jinnang;
    const mode = tabBtn.dataset.mode;
    if (!jnId || !mode) return;

    const prevMode = tradeViewMode[jnId] || null;
    tradeViewMode[jnId] = prevMode === mode ? null : mode;
    const tradesSection = tabBtn.closest('.ykt-trades-section');
    if (tradesSection) {
      const trades = currentData.todayTrades[jnId] || [];
      tradesSection.outerHTML = renderTradesSection(trades, jnId);
    } else {
      renderJinNangList();
    }
    return;
  }

  // 1b. 点击折叠态的今日交易摘要条 -> 展开“今日”交易列表
  const summaryBar = target.closest('.ykt-trades-summary');
  if (summaryBar) {
    e.preventDefault();
    e.stopPropagation();
    const jnId = summaryBar.dataset.jinnang;
    if (!jnId) return;

    tradeViewMode[jnId] = 'today';
    const tradesSection = summaryBar.closest('.ykt-trades-section');
    if (tradesSection) {
      const trades = currentData.todayTrades[jnId] || [];
      tradesSection.outerHTML = renderTradesSection(trades, jnId);
    } else {
      renderJinNangList();
    }
    return;
  }

  // 2. 锦囊标题点击 -> 打开有看投锦囊页
  const titleLink = target.closest('.jinnang-title-link');
  if (titleLink) {
    e.stopPropagation();
    const id = titleLink.dataset.id;
    if (id) {
      chrome.tabs.create({ url: `https://youkantou.emoney.cn/jinNang/${id}`, active: true });
    }
    return;
  }

  // 3. 刷新单个锦囊
  const refreshBtn = target.closest('.refresh-btn');
  if (refreshBtn) {
    e.stopPropagation();
    const id = refreshBtn.dataset.id;
    if (id) {
      await chrome.runtime.sendMessage({ type: 'REFRESH_SINGLE', jinNangId: id });
    }
    return;
  }

  // 4. 折叠 / 展开按钮
  const collapseBtn = target.closest('.collapse-btn');
  if (collapseBtn) {
    e.stopPropagation();
    toggleCardCollapse(collapseBtn.closest('.jinnang-section'), collapseBtn.dataset.id);
    return;
  }

  // 5. 删除锦囊
  const deleteBtn = target.closest('.delete-btn');
  if (deleteBtn) {
    e.stopPropagation();
    const id = deleteBtn.dataset.id;
    if (id) {
      removeJinNang(id);
    }
    return;
  }

  // 6. 点击锦囊头部空白区域 -> 快捷展开/折叠
  const headerEl = target.closest('.ykt-jinnang-header');
  if (headerEl) {
    toggleCardCollapse(headerEl.closest('.jinnang-section'), headerEl.dataset.id);
    return;
  }

  // 7. 持仓卡片或交易卡片点击 -> 在雪球打开对应股票
  const stockCard = target.closest('.ykt-position-card, .ykt-trade-card');
  if (stockCard) {
    const stockCode = stockCard.dataset.stock;
    if (stockCode) {
      openStockInXueqiu(stockCode);
    }
  }
}

// ============================================
// 事件绑定
// ============================================

function bindEvents() {
  elements.globalToggle?.addEventListener('change', async (e) => {
    const enabled = e.target.checked;
    currentData.settings.enabled = enabled;
    renderTopStatus();
    await chrome.runtime.sendMessage({
      type: 'UPDATE_SETTINGS',
      settings: { enabled },
    });
  });

  elements.pollIntervalSelect?.addEventListener('change', async (e) => {
    const pollInterval = parseFloat(e.target.value);
    currentData.settings.pollInterval = pollInterval;
    await chrome.runtime.sendMessage({
      type: 'UPDATE_SETTINGS',
      settings: { pollInterval },
    });
  });

  elements.addJinNangBtn?.addEventListener('click', addJinNang);
  elements.jinNangInput?.addEventListener('keydown', (e) => {
    if (e.key === 'Enter') {
      e.preventDefault();
      addJinNang();
    } else if (elements.errorMessage && !elements.errorMessage.classList.contains('hidden')) {
      hideError();
    }
  });

  elements.refreshAllBtn?.addEventListener('click', async () => {
    elements.refreshAllIcon?.classList.add('spin');
    try {
      await chrome.runtime.sendMessage({ type: 'FORCE_REFRESH' });
    } finally {
      setTimeout(() => {
        if (!refreshState.isRefreshing) {
          elements.refreshAllIcon?.classList.remove('spin');
        }
      }, 600);
    }
  });

  elements.jinNangList?.addEventListener('click', handleJinNangListClick);

  chrome.runtime.onMessage.addListener((message) => {
    if (!message || typeof message !== 'object') return;
    if (message.type === 'DATA_UPDATED') {
      loadData();
    } else if (message.type === 'SERVER_HEALTH_UPDATED') {
      currentData.serverHealth = message.serverHealth;
      renderTopStatus();
    } else if (message.type === 'REFRESH_STATUS') {
      updateCardRefreshStatus(message.jinNangId, message.jinNangName, message.isRefreshing, message.queueLength);
    }
  });
}

// ============================================
// 顶部状态与卡片刷新高亮
// ============================================

function getLocalTradingStatus(nowMs = Date.now()) {
  const beijingDate = new Date(nowMs + 8 * 3600 * 1000);
  const day = beijingDate.getUTCDay();
  const hours = beijingDate.getUTCHours();
  const minutes = beijingDate.getUTCMinutes();

  if (day === 0 || day === 6) {
    return { isTrading: false, label: '周末休市' };
  }
  const currentMinutes = hours * 60 + minutes;
  const inMorning = currentMinutes >= 9 * 60 + 15 && currentMinutes <= 11 * 60 + 32;
  const inAfternoon = currentMinutes >= 12 * 60 + 58 && currentMinutes <= 15 * 60 + 5;
  if (inMorning || inAfternoon) {
    return { isTrading: true, label: '交易时段' };
  }
  if (currentMinutes > 11 * 60 + 32 && currentMinutes < 12 * 60 + 58) {
    return { isTrading: false, label: '午间休市' };
  }
  return { isTrading: false, label: '休市待命' };
}

function renderTopStatus() {
  if (!elements.statusBadge || !elements.statusText) return;

  const count = currentData.jinNangList?.length || 0;
  const enabled = currentData.settings.enabled !== false;
  const health = currentData.serverHealth;
  const trading = getLocalTradingStatus();

  if (refreshState.isRefreshing) {
    const targetLabel = refreshState.jinNangName || '同步数据';
    elements.statusBadge.className = 'ykt-status-pill refreshing';
    elements.statusText.textContent = `刷新中 · ${targetLabel}`;
    elements.statusBadge.title = refreshState.queueLength > 0
      ? `正在刷新 ${targetLabel}（队列剩余 ${refreshState.queueLength} 个）`
      : `正在刷新 ${targetLabel}`;
    elements.refreshAllIcon?.classList.add('spin');
    return;
  }

  elements.refreshAllIcon?.classList.remove('spin');

  if (!enabled) {
    elements.statusBadge.className = 'ykt-status-pill paused';
    elements.statusText.textContent = '监控已暂停';
    elements.statusBadge.title = '自动定时刷新已关闭，仍可点击右侧按钮手动刷新';
    return;
  }

  if (health && !health.ok) {
    const msg = health.message || '行情连接异常';
    elements.statusBadge.className = 'ykt-status-pill warning';
    elements.statusText.textContent = msg;
    elements.statusBadge.title = msg;
    return;
  }

  if (!trading.isTrading) {
    elements.statusBadge.className = 'ykt-status-pill standby';
    elements.statusText.textContent = count > 0 ? `${trading.label} · 不自动刷新` : trading.label;
    elements.statusBadge.title = '周末及非交易时段不自动刷新（交易日 09:15-11:32、12:58-15:05 自动监控）';
    return;
  }

  elements.statusBadge.className = 'ykt-status-pill active';
  elements.statusText.textContent = count > 0 ? `${count} 个监控中` : '等待添加';
  elements.statusBadge.title = '交易时段自动监控中';
}

function syncRefreshingCardHighlight() {
  document.querySelectorAll('.jinnang-section').forEach((card) => {
    const shouldHighlight = refreshState.isRefreshing &&
      refreshState.jinNangId &&
      card.dataset.id === String(refreshState.jinNangId);
    card.classList.toggle('refreshing', Boolean(shouldHighlight));
  });
}

function updateCardRefreshStatus(jinNangId, jinNangName, isRefreshing, queueLength) {
  if (!jinNangId && !isRefreshing) {
    refreshState = { isRefreshing: false, jinNangId: null, jinNangName: null, queueLength: 0 };
  } else if (isRefreshing) {
    refreshState = {
      isRefreshing: true,
      jinNangId: jinNangId ? String(jinNangId) : null,
      jinNangName: jinNangName || null,
      queueLength: queueLength || 0,
    };
  } else if (queueLength > 0) {
    refreshState = {
      isRefreshing: true,
      jinNangId: null,
      jinNangName: '准备下一个',
      queueLength,
    };
  } else {
    refreshState = { isRefreshing: false, jinNangId: null, jinNangName: null, queueLength: 0 };
  }

  renderTopStatus();
  syncRefreshingCardHighlight();
}

// ============================================
// 添加/删除锦囊
// ============================================

async function addJinNang() {
  if (isAddingJinNang) return;
  const input = elements.jinNangInput?.value.trim();
  if (!input) {
    showError('请输入锦囊 ID 或页面链接');
    return;
  }

  const jinNangId = parseJinNangInput(input);
  if (!jinNangId) {
    showError('无效的锦囊 ID 或链接格式');
    return;
  }

  if (currentData.jinNangList.some(jn => String(jn.id) === String(jinNangId))) {
    showError('该锦囊已在监控列表中');
    return;
  }

  hideError();
  isAddingJinNang = true;
  if (elements.addJinNangBtn) elements.addJinNangBtn.disabled = true;

  try {
    const response = await chrome.runtime.sendMessage({
      type: 'ADD_JINNANG',
      jinNangId,
    });

    if (response?.success) {
      elements.jinNangInput.value = '';
    } else {
      showError(response?.error || '添加失败');
    }
  } catch (error) {
    showError('添加失败: ' + error.message);
  } finally {
    isAddingJinNang = false;
    if (elements.addJinNangBtn) elements.addJinNangBtn.disabled = false;
  }
}

async function removeJinNang(jinNangId) {
  if (!confirm('确定要移除这个锦囊吗？')) return;

  try {
    const idStr = String(jinNangId);
    collapsedJinNang.delete(idStr);
    delete tradeViewMode[idStr];
    await chrome.runtime.sendMessage({
      type: 'REMOVE_JINNANG',
      jinNangId: idStr,
    });
  } catch (error) {
    console.error('删除锦囊失败:', error);
  }
}

function parseJinNangInput(input) {
  const urlMatch = input.match(/jinNang\/(\d+)/);
  if (urlMatch) return urlMatch[1];
  if (/^\d+$/.test(input)) return input;
  return null;
}

function showError(message) {
  if (elements.errorMessage) {
    elements.errorMessage.textContent = message;
    elements.errorMessage.classList.remove('hidden');
  }
}

function hideError() {
  if (elements.errorMessage) {
    elements.errorMessage.classList.add('hidden');
  }
}

// ============================================
// 渲染函数
// ============================================

function formatJinNangTooltip(jinNang) {
  const jnId = String(jinNang.id);
  const fetchedAt = currentData.fetchedAtMap?.[jnId];
  const syncPart = fetchedAt ? ` · 最近同步 ${formatShortTime(new Date(fetchedAt))}` : '';
  return `点击打开有看投页面 (ID: ${jnId}${syncPart})`;
}

function renderJinNangList() {
  if (!elements.jinNangList) return;

  const list = currentData.jinNangList || [];

  if (list.length === 0) {
    elements.jinNangList.classList.add('hidden');
    elements.emptyState?.classList.remove('hidden');
    return;
  }

  elements.jinNangList.classList.remove('hidden');
  elements.emptyState?.classList.add('hidden');

  elements.jinNangList.innerHTML = list.map(jinNang => renderJinNangCard(jinNang)).join('');
  syncRefreshingCardHighlight();
}

function renderJinNangCard(jinNang) {
  const jnId = String(jinNang.id);
  const isCollapsed = collapsedJinNang.has(jnId);
  const positions = currentData.positions[jnId] || [];
  const trades = currentData.todayTrades[jnId] || [];
  const summary = currentData.summaries?.[jnId] || null;

  const totalWeight = positions.reduce((sum, pos) => sum + (pos.weight || 0), 0);
  const collapseIconSvg = getCollapseIconSvg(isCollapsed);
  const safeId = escapeHtml(jnId);
  const displayName = escapeHtml(jinNang.name || `锦囊 ${jnId}`);
  const tooltip = escapeHtml(formatJinNangTooltip(jinNang));

  return `
    <div class="jinnang-section animate-fade-in" data-id="${safeId}">
      <div class="ykt-jinnang-header" data-id="${safeId}">
        <div class="ykt-jinnang-title-row">
          <h3 class="jinnang-title-link" data-id="${safeId}" title="${tooltip}">${displayName}</h3>
        </div>
        <div class="ykt-jinnang-actions">
          <button type="button" class="ykt-icon-btn refresh-btn" data-id="${safeId}" title="刷新此锦囊">
            <svg class="w-4 h-4" fill="none" stroke="currentColor" viewBox="0 0 24 24"><path stroke-linecap="round" stroke-linejoin="round" stroke-width="1.9" d="M4 4v5h.582m15.356 2A8.001 8.001 0 004.582 9m0 0H9m11 11v-5h-.581m0 0a8.003 8.003 0 01-15.357-2m15.357 2H15"></path></svg>
          </button>
          <button type="button" class="ykt-icon-btn collapse-btn" data-id="${safeId}" title="${isCollapsed ? '展开' : '折叠'}">
            ${collapseIconSvg}
          </button>
          <button type="button" class="ykt-icon-btn delete-btn" data-id="${safeId}" title="移除监控">
            <svg class="w-4 h-4" fill="none" stroke="currentColor" viewBox="0 0 24 24"><path stroke-linecap="round" stroke-linejoin="round" stroke-width="1.9" d="M6 18L18 6M6 6l12 12"></path></svg>
          </button>
        </div>
      </div>
      <div class="ykt-jinnang-content ${isCollapsed ? '' : 'expanded'}">
        ${renderSummarySection(summary)}
        ${renderPositionsSection(positions, jnId, totalWeight)}
        ${renderTradesSection(trades, jnId)}
      </div>
    </div>
  `;
}

function renderSummarySection(summary) {
  const formatMoney = (amount) => {
    if (typeof amount !== 'number' || !Number.isFinite(amount) || amount <= 0) return '--';
    if (amount >= 10000) {
      return (amount / 10000).toFixed(2) + '万';
    }
    return amount.toFixed(2);
  };

  const getYieldClass = (yieldVal) => {
    if (!yieldVal) return '';
    return String(yieldVal).startsWith('-') ? 'negative' : 'positive';
  };

  const s = summary || {};

  return `
    <div class="ykt-block">
      <div class="ykt-section-title">锦囊信息</div>
      <div class="ykt-summary-section">
        <div class="ykt-summary-row">
          <div class="ykt-summary-item">
            <span class="ykt-summary-label">总资产</span>
            <span class="ykt-summary-value">¥${escapeHtml(formatMoney(s.totalAsset))}</span>
          </div>
          <div class="ykt-summary-divider"></div>
          <div class="ykt-summary-item">
            <span class="ykt-summary-label">总收益</span>
            <span class="ykt-summary-value ${getYieldClass(s.totalYield)}">${escapeHtml(s.totalYield || '--')}</span>
          </div>
        </div>
        <div class="ykt-summary-yields">
          <div class="ykt-yield-item">
            <span class="ykt-yield-label">今日</span>
            <span class="ykt-yield-value ${getYieldClass(s.dayYield)}">${escapeHtml(s.dayYield || '--')}</span>
          </div>
          <div class="ykt-yield-item">
            <span class="ykt-yield-label">近一周</span>
            <span class="ykt-yield-value ${getYieldClass(s.weekYield)}">${escapeHtml(s.weekYield || '--')}</span>
          </div>
          <div class="ykt-yield-item">
            <span class="ykt-yield-label">近一月</span>
            <span class="ykt-yield-value ${getYieldClass(s.monthYield)}">${escapeHtml(s.monthYield || '--')}</span>
          </div>
          <div class="ykt-yield-item">
            <span class="ykt-yield-label">近一年</span>
            <span class="ykt-yield-value ${getYieldClass(s.yearYield)}">${escapeHtml(s.yearYield || '--')}</span>
          </div>
        </div>
      </div>
    </div>
  `;
}

function renderPositionsSection(positions, jinNangId, totalWeight) {
  if (!positions || positions.length === 0) {
    return `
      <div class="ykt-block">
        <div class="ykt-section-title">当前持仓</div>
        <div class="ykt-empty-state">暂无持仓数据</div>
      </div>
    `;
  }

  const activePositions = positions
    .filter(p => !p.isCleared && (p.weight || 0) > 0)
    .sort((a, b) => (b.weight || 0) - (a.weight || 0));
  const clearedPositions = positions.filter(p => p.isCleared || (p.weight || 0) === 0);

  const activeHtml = activePositions.length > 0
    ? `<div class="ykt-positions-grid">
        ${activePositions.map(pos => renderPositionCard(pos, jinNangId)).join('')}
      </div>`
    : `<div class="ykt-empty-state">当前空仓</div>`;

  const clearedHtml = clearedPositions.length > 0
    ? `<div class="ykt-cleared-section">
        <div class="ykt-cleared-divider"><span>已清仓 (${clearedPositions.length})</span></div>
        <div class="ykt-cleared-list">
          ${clearedPositions.map(pos => renderPositionCard(pos, jinNangId)).join('')}
        </div>
      </div>`
    : '';

  return `
    <div class="ykt-block">
      <div class="ykt-section-title">当前持仓 <span class="ykt-section-stats">${activePositions.length}只 · 仓位 ${totalWeight.toFixed(1)}%</span></div>
      ${activeHtml}
      ${clearedHtml}
    </div>
  `;
}

function normalizeShortStockCode(code) {
  if (code === null || code === undefined) return '';
  const digits = String(code).trim().replace(/^[A-Za-z]+/, '');
  if (!digits) return '';
  return digits.length > 6 ? digits.slice(-6) : digits.padStart(6, '0');
}

function getBeijingTodayStart(nowMs = Date.now()) {
  const beijingOffsetMs = 8 * 3600 * 1000;
  const beijingDayStart = Math.floor((nowMs + beijingOffsetMs) / 86400000) * 86400000;
  return beijingDayStart - beijingOffsetMs;
}

function isPositionOpenedToday(position, jinNangId) {
  if (!position || position.isCleared || (position.weight || 0) === 0) return false;
  const todayStart = getBeijingTodayStart();

  if (typeof position.openedAt === 'number' && position.openedAt > 0) {
    return position.openedAt >= todayStart;
  }
  if (position.isOpenedToday === true) {
    return true;
  }

  const jnKey = String(jinNangId ?? '');
  const allTrades = currentData.recentTrades?.[jnKey]?.length
    ? currentData.recentTrades[jnKey]
    : (currentData.todayTrades?.[jnKey] || []);
  const shortCode = normalizeShortStockCode(position.stockCode || position.stockId);
  if (!shortCode || allTrades.length === 0) return false;

  const matched = allTrades
    .filter(t => normalizeShortStockCode(t.stockCode || t.stockId) === shortCode)
    .sort((a, b) => (b.tradeTime || 0) - (a.tradeTime || 0));

  for (const trade of matched) {
    if (trade.tradeCategory === 'close') return false;
    if (trade.tradeCategory === 'open') return (trade.tradeTime || 0) >= todayStart;
  }
  return false;
}

function formatStockPrice(price, stockCode = '') {
  if (price === null || price === undefined || price === '') return '-';
  const num = typeof price === 'number' ? price : parseFloat(price);
  if (!Number.isFinite(num) || num <= 0) return String(price);

  const upperCode = String(stockCode || '').trim().toUpperCase();
  const shortCode = normalizeShortStockCode(upperCode);
  const isFund =
    (upperCode.startsWith('SH') && /^(50|51|52|56|58)/.test(shortCode)) ||
    (upperCode.startsWith('SZ') && /^(15|16|18)/.test(shortCode)) ||
    (!/^(SH|SZ|BJ)/.test(upperCode) && /^(50|51|52|56|58|15|16|18)/.test(shortCode));
  const rawDecimals = (String(price).trim().split('.')[1] || '').replace(/0+$/, '');
  const decimals = isFund || rawDecimals.length >= 3 ? 3 : 2;
  return num.toFixed(decimals);
}

function renderPositionCard(position, jinNangId) {
  const weight = position.weight || 0;
  const gainLoss = String(position.gainLoss ?? '0%').trim();
  const isCleared = position.isCleared || weight === 0;
  const isNewToday = isPositionOpenedToday(position, jinNangId);
  const stockName = position.stockName || '未知';
  const stockCode = position.stockCode || '';

  let displayValue;
  let pnlState = 'flat'; // 'profit' | 'loss' | 'flat'
  const numericGainLoss = gainLoss.includes('*') ? NaN : parseFloat(gainLoss.replace('%', ''));
  const hasValidGainLoss = Number.isFinite(numericGainLoss);

  if (isCleared) {
    const totalGainLoss = position.totalGainLoss || 0;
    const isPositive = totalGainLoss >= 0;
    pnlState = totalGainLoss > 0 ? 'profit' : (totalGainLoss < 0 ? 'loss' : 'flat');

    if (Math.abs(totalGainLoss) >= 10000) {
      displayValue = (isPositive ? '+' : '') + (totalGainLoss / 10000).toFixed(1) + '万';
    } else {
      displayValue = (isPositive ? '+' : '') + totalGainLoss.toFixed(0) + '元';
    }

    const clearedGainClass = pnlState === 'loss' ? 'negative' : (pnlState === 'profit' ? 'positive' : 'flat');
    return `
      <div class="ykt-position-card cleared" data-stock="${escapeHtml(stockCode)}">
        <div class="cleared-left">
          <div class="cleared-tag">已清仓</div>
          <span class="stock-name" title="${escapeHtml(stockName)}">${escapeHtml(stockName)}</span>
          <span class="stock-code">${escapeHtml(stockCode)}</span>
        </div>
        <div class="cleared-right">
          <span class="cleared-pnl-label">累计</span>
          <span class="gain-loss ${clearedGainClass}">${escapeHtml(displayValue)}</span>
        </div>
      </div>
    `;
  }

  const currentPriceNum = parseFloat(position.currentPrice) || 0;
  const costBasisNum = parseFloat(position.costBasis) || 0;

  if (hasValidGainLoss) {
    if (numericGainLoss > 0) pnlState = 'profit';
    else if (numericGainLoss < 0) pnlState = 'loss';
    else pnlState = 'flat';

    displayValue = (numericGainLoss > 0 && !gainLoss.startsWith('+') ? '+' : '') + gainLoss;
  } else {
    if (costBasisNum > 0 && currentPriceNum > 0) {
      if (currentPriceNum > costBasisNum) pnlState = 'profit';
      else if (currentPriceNum < costBasisNum) pnlState = 'loss';
    }
    displayValue = gainLoss || '--';
  }

  let priceDisplay = '';
  if (position.currentPrice || position.costBasis) {
    const formattedCurrent = formatStockPrice(position.currentPrice, stockCode);
    const formattedCost = formatStockPrice(position.costBasis, stockCode);
    priceDisplay = `
      <div class="cost-badge ${pnlState}">
        <div class="price-grid">
          <span class="label">现价</span>
          <span class="value">¥${escapeHtml(formattedCurrent)}</span>
          <span class="label">成本</span>
          <span class="value">¥${escapeHtml(formattedCost)}</span>
        </div>
      </div>
    `;
  }

  const newPositionTag = isNewToday ? '<span class="new-position-tag">新建仓</span>' : '';
  const gainClass = pnlState === 'profit' ? 'positive' : (pnlState === 'loss' ? 'negative' : 'flat');

  return `
    <div class="ykt-position-card active-holding is-${pnlState}" data-stock="${escapeHtml(stockCode)}">
      <div class="position-card-header">
        <div class="stock-meta">
          <div class="stock-name-row">
            <span class="stock-name" title="${escapeHtml(stockName)}">${escapeHtml(stockName)}</span>
            ${newPositionTag}
          </div>
          <div class="stock-code">${escapeHtml(stockCode)}</div>
        </div>
        <div class="card-top-right">
          ${priceDisplay}
        </div>
      </div>
      <div class="weight-bar">
        <div class="weight-fill" style="width: ${Math.min(weight, 100)}%"></div>
      </div>
      <div class="stats-row">
        <span class="weight-text">${weight.toFixed(1)}%</span>
        <span class="gain-loss ${gainClass}">${escapeHtml(displayValue)}</span>
      </div>
    </div>
  `;
}

function summarizeTodayTrades(trades) {
  if (!Array.isArray(trades) || trades.length === 0) {
    return {
      hasTrades: false,
      html: '<span class="trades-summary-empty">今日无交易</span>',
    };
  }

  const buyStocks = new Set();
  const sellStocks = new Set();

  for (const t of trades) {
    if (!t) continue;
    const key = normalizeShortStockCode(t.stockCode || t.stockId) || t.stockName || t.id;
    const cat = t.tradeCategory || '';
    const typeText = String(t.tradeType || '');

    if (cat === 'open' || cat === 'add' || /买|建仓|加仓/.test(typeText)) {
      buyStocks.add(key);
    } else if (cat === 'reduce' || cat === 'close' || /卖|减仓|清仓/.test(typeText)) {
      sellStocks.add(key);
    }
  }

  const parts = [];
  if (buyStocks.size > 0) {
    parts.push(`<span class="trades-summary-buy">${buyStocks.size}只买入</span>`);
  }
  if (sellStocks.size > 0) {
    parts.push(`<span class="trades-summary-sell">${sellStocks.size}只卖出</span>`);
  }

  if (parts.length === 0) {
    return {
      hasTrades: true,
      html: `<span class="trades-summary-prefix">今日</span><span class="trades-summary-neutral">${trades.length}笔调仓</span>`,
    };
  }

  return {
    hasTrades: true,
    html: `<span class="trades-summary-prefix">今日</span>${parts.join('<span class="trades-summary-sep">·</span>')}`,
  };
}

function renderTradesSection(trades, jinNangId) {
  const recentTrades = currentData.recentTrades[jinNangId] || [];
  const viewMode = tradeViewMode[jinNangId] || null; // 默认折叠 (null)
  const safeId = escapeHtml(jinNangId);

  const todayActive = viewMode === 'today' ? 'active' : '';
  const recentActive = viewMode === 'recent' ? 'active' : '';

  let bodyHtml;
  if (!viewMode) {
    const summary = summarizeTodayTrades(trades);
    bodyHtml = `
      <div class="ykt-trades-summary ${summary.hasTrades ? 'has-trades' : 'is-empty'}" data-jinnang="${safeId}" title="点击展开查看今日交易">
        <div class="ykt-trades-summary-content">${summary.html}</div>
        <svg class="ykt-trades-summary-chevron" fill="none" stroke="currentColor" viewBox="0 0 24 24">
          <path stroke-linecap="round" stroke-linejoin="round" stroke-width="2" d="M19 9l-7 7-7-7"></path>
        </svg>
      </div>
    `;
  } else {
    const displayTrades = viewMode === 'today' ? trades : recentTrades;
    bodyHtml = displayTrades.length === 0
      ? `<div class="ykt-empty-state">${viewMode === 'today' ? '今日无交易' : '暂无调仓记录'}</div>`
      : `<div class="ykt-trades-list">
          ${[...displayTrades].sort((a, b) => (b.tradeTime || 0) - (a.tradeTime || 0)).map(trade => renderTradeCard(trade, viewMode === 'recent')).join('')}
        </div>`;
  }

  return `
    <div class="ykt-trades-section" data-jinnang="${safeId}">
      <div class="ykt-trades-header">
        <div class="ykt-section-title">交易记录</div>
        <div class="ykt-trades-tabs" data-jinnang="${safeId}">
          <button type="button" class="ykt-tab-btn ${todayActive}" data-mode="today" data-jinnang="${safeId}" title="${viewMode === 'today' ? '点击收起' : '展开今日交易'}">今日</button>
          <button type="button" class="ykt-tab-btn ${recentActive}" data-mode="recent" data-jinnang="${safeId}" title="${viewMode === 'recent' ? '点击收起' : '展开最近交易'}">最近</button>
        </div>
      </div>
      ${bodyHtml}
    </div>
  `;
}

function renderTradeCard(trade, isRecent = false) {
  const category = trade.tradeCategory || 'other';
  const isBuyType = category === 'open' || category === 'add';
  const isClose = category === 'close';
  const colorClass = isClose ? 'close' : (isBuyType ? 'buy' : 'sell');
  const typeLabel = trade.tradeType || (isBuyType ? '买入' : '卖出');

  const tradeDate = new Date(trade.tradeTime);
  const shortClock = formatShortTime(tradeDate);
  const timeDisplay = isRecent && !isNaN(tradeDate)
    ? `${tradeDate.getMonth() + 1}/${tradeDate.getDate()} ${shortClock}`
    : shortClock;

  return `
    <div class="ykt-trade-card ${colorClass}" data-stock="${escapeHtml(trade.stockCode || '')}">
      <div class="ykt-trade-row">
        <span class="ykt-trade-left">
          <span class="ykt-trade-type">${escapeHtml(typeLabel)}</span>
          ${trade.industry ? `<span class="ykt-trade-industry">${escapeHtml(trade.industry)}</span>` : ''}
        </span>
        <span class="ykt-trade-time">${escapeHtml(timeDisplay)}</span>
      </div>
      <div class="ykt-trade-row ykt-trade-bottom">
        <span class="ykt-trade-stock">${escapeHtml(trade.stockName || '未知')}<span class="ykt-trade-stock-code">${escapeHtml(trade.stockCode || '')}</span></span>
        <span class="ykt-trade-price">¥${escapeHtml(trade.price || '--')}</span>
      </div>
    </div>
  `;
}

function openStockInXueqiu(stockCode) {
  if (!stockCode) return;
  
  // 转换为雪球URL格式
  // SH600000 -> https://xueqiu.com/S/SH600000
  chrome.runtime.sendMessage({
    type: 'OPEN_STOCK_PAGE',
    stockCode: stockCode
  });
}

// ============================================
// 工具函数
// ============================================

function escapeHtml(val) {
  if (val === null || val === undefined) return '';
  return String(val)
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}

function formatShortTime(date) {
  if (!(date instanceof Date) || isNaN(date)) {
    return '--:--';
  }
  return date.toLocaleTimeString('zh-CN', {
    hour: '2-digit',
    minute: '2-digit',
  });
}

// ============================================
// 主题管理
// ============================================

async function loadTheme() {
  const data = await chrome.storage.local.get(['theme']);
  currentTheme = data.theme || DEFAULT_THEME;
  applyTheme(currentTheme);
}

function applyTheme(theme) {
  document.documentElement.setAttribute('data-theme', theme || DEFAULT_THEME);
}
