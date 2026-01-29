// ============================================
// 有看投锦囊监控 - Side Panel 逻辑
// ============================================

// DOM 元素
const elements = {
  globalToggle: document.getElementById('globalToggle'),
  pollIntervalSelect: document.getElementById('pollIntervalSelect'),
  monitorStatus: document.getElementById('monitorStatus'),
  jinNangInput: document.getElementById('jinNangInput'),
  addJinNangBtn: document.getElementById('addJinNangBtn'),
  errorMessage: document.getElementById('errorMessage'),
  expandAllBtn: document.getElementById('expandAllBtn'),
  collapseAllBtn: document.getElementById('collapseAllBtn'),
  refreshBtn: document.getElementById('refreshBtn'),
  refreshIcon: document.getElementById('refreshIcon'),
  jinNangList: document.getElementById('jinNangList'),
  emptyState: document.getElementById('emptyState'),
  serverHealthLabel: document.getElementById('serverHealthLabel'),
  lastUpdateTime: document.getElementById('lastUpdateTime'),
  themePicker: document.getElementById('themePicker'),
};

// 状态
let currentData = {
  settings: { enabled: true, pollInterval: 1 },
  jinNangList: [],
  positions: {},    // { jinNangId: [positions] }
  todayTrades: {},  // { jinNangId: [trades] }
  recentTrades: {}, // { jinNangId: [trades] } - 最近30天
  serverHealth: null,
};

// 股票信息缓存
const stockInfoCache = {};

// 折叠状态
const collapsedJinNang = new Set();

// 交易显示模式: 'today' | 'recent'
const tradeViewMode = {};

// 当前主题
let currentTheme = 'blue';

// 上一次的数据，用于增量更新判断
let previousData = null;

// loadData 防抖定时器
let loadDataTimeout = null;

// ============================================
// 初始化
// ============================================

document.addEventListener('DOMContentLoaded', async () => {
  await loadTheme();
  await loadData(true);  // 首次加载强制全量渲染
  bindEvents();
  // startAutoRefresh 已移除 - 数据更新通过 DATA_UPDATED 消息机制处理
});

// 带防抖的数据加载函数
async function loadData(forceFullRender = false) {
  // 清除之前的防抖定时器
  if (loadDataTimeout) {
    clearTimeout(loadDataTimeout);
  }
  
  return new Promise((resolve) => {
    loadDataTimeout = setTimeout(async () => {
      try {
        const response = await chrome.runtime.sendMessage({ type: 'GET_DATA' });
        
        if (response) {
          // 保存之前的数据用于比较
          previousData = currentData;
          
          currentData = {
            settings: response.settings || { enabled: true, pollInterval: 1 },
            jinNangList: response.jinNangList || [],
            positions: response.positions || {},
            todayTrades: response.todayTrades || {},
            recentTrades: response.recentTrades || {},
            summaries: response.summaries || {},
            serverHealth: response.serverHealth || null,
          };
          
          // 更新刷新状态
          if (response.refreshing || response.queueLength > 0) {
            updateCardRefreshStatus(response.refreshing, null, true, response.queueLength);
          }
        }
        
        // 设置轮询间隔选择器
        if (elements.pollIntervalSelect) {
          elements.pollIntervalSelect.value = String(currentData.settings.pollInterval ?? 1);
        }
        
        // 设置全局开关
        if (elements.globalToggle) {
          elements.globalToggle.checked = currentData.settings.enabled !== false;
        }
        
        // 根据情况选择增量或全量渲染
        if (forceFullRender || !previousData) {
          renderUI();
        } else {
          renderUIIncremental();
        }
        
        resolve();
      } catch (error) {
        console.error('加载数据失败:', error);
        resolve();
      }
    }, 100);  // 100ms 防抖
  });
}

function renderUI() {
  renderServerHealth();
  renderJinNangList();
  updateMonitorStatus();
  updateLastUpdateTime();
}

// 增量渲染 - 只更新有变化的部分，避免UI闪烁
function renderUIIncremental() {
  // 状态相关更新（这些不会闪烁）
  renderServerHealth();
  updateMonitorStatus();
  updateLastUpdateTime();
  
  const prevList = previousData?.jinNangList || [];
  const newList = currentData.jinNangList || [];
  
  // 检查列表结构是否变化（锦囊数量或顺序变化）
  const listChanged = prevList.length !== newList.length || 
    prevList.some((jn, i) => String(jn.id) !== String(newList[i]?.id));
  
  if (listChanged) {
    // 列表结构变化，需要全量渲染
    console.log('[UI] 列表结构变化，全量渲染');
    renderJinNangList();
  } else {
    // 只更新有变化的卡片内容
    newList.forEach(jinNang => {
      const jnId = String(jinNang.id);
      const prevPositions = previousData?.positions?.[jnId];
      const prevTrades = previousData?.todayTrades?.[jnId];
      const prevSummary = previousData?.summaries?.[jnId];
      
      const newPositions = currentData.positions[jnId];
      const newTrades = currentData.todayTrades[jnId];
      const newSummary = currentData.summaries?.[jnId];
      
      // 只在数据变化时更新对应卡片
      const dataChanged = 
        JSON.stringify(prevPositions) !== JSON.stringify(newPositions) ||
        JSON.stringify(prevTrades) !== JSON.stringify(newTrades) ||
        JSON.stringify(prevSummary) !== JSON.stringify(newSummary);
      
      if (dataChanged) {
        console.log('[UI] 卡片数据变化，增量更新:', jnId);
        updateSingleCard(jinNang);
      }
    });
  }
}

// 更新单个卡片的内容（不销毁DOM，避免闪烁）
function updateSingleCard(jinNang) {
  const jnId = String(jinNang.id);
  const card = document.querySelector(`.jinnang-section[data-id="${jnId}"]`);
  if (!card) return;
  
  const contentEl = card.querySelector('.ykt-jinnang-content');
  if (!contentEl) return;
  
  // 只更新内容区域，保留 header
  const summary = currentData.summaries?.[jnId];
  const positions = currentData.positions[jnId] || [];
  const trades = currentData.todayTrades[jnId] || [];
  const totalWeight = positions.reduce((sum, pos) => sum + (pos.weight || 0), 0);
  
  contentEl.innerHTML = `
    ${renderSummarySection(summary)}
    ${renderPositionsSection(positions, jnId, totalWeight)}
    ${renderTradesSection(trades, jnId)}
  `;
  
  // 重新绑定此卡片内的事件
  bindSingleCardEvents(card);
}

// 为单个卡片绑定事件
function bindSingleCardEvents(card) {
  // 交易 tab 切换
  card.querySelectorAll('.ykt-tab-btn').forEach(btn => {
    btn.addEventListener('click', (e) => {
      e.stopPropagation();
      const jnId = btn.dataset.jinnang;
      const mode = btn.dataset.mode;
      tradeViewMode[jnId] = mode;
      
      // 只更新这个卡片的交易区域
      const tradesContainer = card.querySelector('.ykt-trades-header')?.parentElement;
      if (tradesContainer) {
        const trades = currentData.todayTrades[jnId] || [];
        tradesContainer.outerHTML = renderTradesSection(trades, jnId);
        // 重新绑定交易tab事件
        card.querySelectorAll('.ykt-tab-btn').forEach(newBtn => {
          newBtn.addEventListener('click', arguments.callee);
        });
      }
    });
  });
  
  // 持仓卡片点击
  card.querySelectorAll('.ykt-position-card').forEach(posCard => {
    posCard.addEventListener('click', () => {
      const stockCode = posCard.dataset.stock;
      if (stockCode) {
        const url = `https://xueqiu.com/S/${stockCode}`;
        chrome.tabs.create({ url, active: true });
      }
    });
  });
  
  // 交易卡片点击
  card.querySelectorAll('.ykt-trade-card').forEach(tradeCard => {
    tradeCard.addEventListener('click', () => {
      const stockCode = tradeCard.dataset.stock;
      if (stockCode) {
        const url = `https://xueqiu.com/S/${stockCode}`;
        chrome.tabs.create({ url, active: true });
      }
    });
  });
}

// ============================================
// 事件绑定
// ============================================

function bindEvents() {
  // 全局开关
  elements.globalToggle?.addEventListener('change', async (e) => {
    const enabled = e.target.checked;
    await chrome.runtime.sendMessage({
      type: 'UPDATE_SETTINGS',
      settings: { enabled }
    });
    currentData.settings.enabled = enabled;
    updateMonitorStatus();
  });
  
  // 轮询间隔
  elements.pollIntervalSelect?.addEventListener('change', async (e) => {
    const pollInterval = parseFloat(e.target.value);
    await chrome.runtime.sendMessage({
      type: 'UPDATE_SETTINGS',
      settings: { pollInterval }
    });
    currentData.settings.pollInterval = pollInterval;
  });
  
  // 添加锦囊
  elements.addJinNangBtn?.addEventListener('click', addJinNang);
  elements.jinNangInput?.addEventListener('keypress', (e) => {
    if (e.key === 'Enter') addJinNang();
  });
  
  // 展开/折叠全部
  elements.expandAllBtn?.addEventListener('click', () => {
    collapsedJinNang.clear();
    renderJinNangList();
  });
  
  elements.collapseAllBtn?.addEventListener('click', () => {
    currentData.jinNangList.forEach(jn => collapsedJinNang.add(jn.id));
    renderJinNangList();
  });
  
  // 手动刷新
  elements.refreshBtn?.addEventListener('click', async () => {
    elements.refreshIcon.classList.add('spin');
    await chrome.runtime.sendMessage({ type: 'FORCE_REFRESH' });
    await loadData();
    setTimeout(() => {
      elements.refreshIcon.classList.remove('spin');
    }, 500);
  });
  
  // 监听来自 background 的消息
  chrome.runtime.onMessage.addListener((message) => {
    console.log('[SidePanel] 收到消息:', message);
    if (message.type === 'DATA_UPDATED') {
      // 重新加载数据并渲染UI
      loadData();
    } else if (message.type === 'SERVER_HEALTH_UPDATED') {
      currentData.serverHealth = message.serverHealth;
      renderServerHealth();
    } else if (message.type === 'REFRESH_STATUS') {
      console.log('[SidePanel] 处理 REFRESH_STATUS:', message);
      updateCardRefreshStatus(message.jinNangId, message.jinNangName, message.isRefreshing, message.queueLength);
    }
  });
}

// ============================================
// 刷新状态更新
// ============================================

function updateCardRefreshStatus(jinNangId, jinNangName, isRefreshing, queueLength) {
  console.log('[UI] 更新刷新状态:', { jinNangId, jinNangName, isRefreshing, queueLength });
  
  // 更新底部状态栏
  if (elements.serverHealthLabel) {
    if (isRefreshing && jinNangName) {
      elements.serverHealthLabel.textContent = `🔄 刷新中: ${jinNangName}`;
      elements.serverHealthLabel.className = 'text-orange-600';
    } else if (!isRefreshing && !jinNangId) {
      // 队列处理完成，恢复正常状态
      renderServerHealth();
    }
  }
  
  // 更新指定卡片的刷新状态样式（只保留边框高亮，不显示文字）
  if (jinNangId) {
    const jnId = String(jinNangId);
    const card = document.querySelector(`.jinnang-section[data-id="${jnId}"]`);
    
    if (card) {
      if (isRefreshing) {
        card.classList.add('refreshing');
      } else {
        card.classList.remove('refreshing');
      }
    }
  }
  
  // 如果 jinNangId 为 null 且 isRefreshing 为 false，表示队列处理完成
  if (!jinNangId && !isRefreshing) {
    document.querySelectorAll('.jinnang-section.refreshing').forEach(card => {
      card.classList.remove('refreshing');
    });
  }
}

// ============================================
// 添加/删除锦囊
// ============================================

async function addJinNang() {
  const input = elements.jinNangInput?.value.trim();
  if (!input) {
    showError('请输入锦囊ID或URL');
    return;
  }
  
  // 解析输入：支持完整URL或纯ID
  const jinNangId = parseJinNangInput(input);
  if (!jinNangId) {
    showError('无效的锦囊ID或URL格式');
    return;
  }
  
  // 检查是否已存在
  if (currentData.jinNangList.some(jn => jn.id === jinNangId)) {
    showError('该锦囊已在监控列表中');
    return;
  }
  
  hideError();
  
  try {
    const response = await chrome.runtime.sendMessage({
      type: 'ADD_JINNANG',
      jinNangId: jinNangId
    });
    
    if (response.success) {
      elements.jinNangInput.value = '';
      // 等待 DATA_UPDATED 消息触发刷新，避免双重刷新
    } else {
      showError(response.error || '添加失败');
    }
  } catch (error) {
    showError('添加失败: ' + error.message);
  }
}

async function removeJinNang(jinNangId) {
  if (!confirm('确定要移除这个锦囊吗？')) return;
  
  try {
    await chrome.runtime.sendMessage({
      type: 'REMOVE_JINNANG',
      jinNangId: jinNangId
    });
    // 等待 DATA_UPDATED 消息触发刷新
  } catch (error) {
    console.error('删除锦囊失败:', error);
  }
}

function parseJinNangInput(input) {
  // 尝试从URL中提取ID
  // https://youkantou.emoney.cn/jinNang/2011624355
  const urlMatch = input.match(/jinNang\/(\d+)/);
  if (urlMatch) {
    return urlMatch[1];
  }
  
  // 纯数字ID
  if (/^\d+$/.test(input)) {
    return input;
  }
  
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

function renderServerHealth() {
  if (!elements.serverHealthLabel) return;
  
  const health = currentData.serverHealth;
  if (!health) {
    elements.serverHealthLabel.textContent = '⏳ 等待连接...';
    elements.serverHealthLabel.className = 'text-slate-500';
    return;
  }
  
  if (health.ok) {
    elements.serverHealthLabel.textContent = '✅ 有看投连接正常';
    elements.serverHealthLabel.className = 'text-green-600';
  } else {
    const msg = health.message || '连接失败';
    elements.serverHealthLabel.textContent = `⚠️ ${msg}`;
    elements.serverHealthLabel.className = 'text-red-600';
  }
}

function updateMonitorStatus() {
  if (!elements.monitorStatus) return;
  
  const count = currentData.jinNangList?.length || 0;
  if (currentData.settings.enabled) {
    elements.monitorStatus.textContent = `${count}个锦囊监控中`;
    elements.monitorStatus.classList.remove('opacity-50');
  } else {
    elements.monitorStatus.textContent = '已暂停';
    elements.monitorStatus.classList.add('opacity-50');
  }
}

function updateLastUpdateTime() {
  if (!elements.lastUpdateTime) return;
  
  const now = new Date();
  elements.lastUpdateTime.textContent = `更新: ${formatTime(now)}`;
}

function renderJinNangList() {
  if (!elements.jinNangList) return;
  
  const list = currentData.jinNangList || [];
  
  // 显示/隐藏空状态
  if (list.length === 0) {
    elements.jinNangList.classList.add('hidden');
    elements.emptyState?.classList.remove('hidden');
    elements.emptyState?.classList.add('flex');
    return;
  }
  
  elements.jinNangList.classList.remove('hidden');
  elements.emptyState?.classList.add('hidden');
  elements.emptyState?.classList.remove('flex');
  
  elements.jinNangList.innerHTML = list.map(jinNang => renderJinNangCard(jinNang)).join('');
  
  // 绑定卡片事件
  bindCardEvents();
}

function renderJinNangCard(jinNang) {
  const isCollapsed = collapsedJinNang.has(jinNang.id);
  const positions = currentData.positions[jinNang.id] || [];
  const trades = currentData.todayTrades[jinNang.id] || [];
  const summary = currentData.summaries?.[jinNang.id] || null;
  
  // 计算总仓位
  const totalWeight = positions.reduce((sum, pos) => sum + (pos.weight || 0), 0);
  // 非清仓的持仓数量
  const activePositions = positions.filter(pos => !pos.isCleared);
  
  const collapseIconSvg = isCollapsed 
    ? '<svg class="w-4 h-4" fill="none" stroke="currentColor" viewBox="0 0 24 24"><path stroke-linecap="round" stroke-linejoin="round" stroke-width="2" d="M9 5l7 7-7 7"></path></svg>'
    : '<svg class="w-4 h-4" fill="none" stroke="currentColor" viewBox="0 0 24 24"><path stroke-linecap="round" stroke-linejoin="round" stroke-width="2" d="M19 9l-7 7-7-7"></path></svg>';
  
  return `
    <div class="jinnang-section animate-fade-in" data-id="${jinNang.id}">
      <div class="ykt-jinnang-header" data-id="${jinNang.id}">
        <div class="ykt-jinnang-title-row">
          <h3 class="jinnang-title-link" data-id="${jinNang.id}">${jinNang.name || `锦囊 ${jinNang.id}`}</h3>
          <span class="ykt-jinnang-code">${jinNang.id}</span>
        </div>
        <div class="ykt-jinnang-actions">
          <button class="ykt-icon-btn refresh-btn" data-id="${jinNang.id}" title="刷新">
            <svg class="w-4 h-4" fill="none" stroke="currentColor" viewBox="0 0 24 24"><path stroke-linecap="round" stroke-linejoin="round" stroke-width="2" d="M4 4v5h.582m15.356 2A8.001 8.001 0 004.582 9m0 0H9m11 11v-5h-.581m0 0a8.003 8.003 0 01-15.357-2m15.357 2H15"></path></svg>
          </button>
          <button class="ykt-icon-btn collapse-btn" data-id="${jinNang.id}" title="${isCollapsed ? '展开' : '折叠'}">
            ${collapseIconSvg}
          </button>
          <button class="ykt-icon-btn delete-btn" data-id="${jinNang.id}" title="删除">
            <svg class="w-4 h-4" fill="none" stroke="currentColor" viewBox="0 0 24 24"><path stroke-linecap="round" stroke-linejoin="round" stroke-width="2" d="M6 18L18 6M6 6l12 12"></path></svg>
          </button>
        </div>
      </div>
      <div class="ykt-jinnang-content ${isCollapsed ? '' : 'expanded'}">
        ${renderSummarySection(summary)}
        ${renderPositionsSection(positions, jinNang.id, totalWeight)}
        ${renderTradesSection(trades, jinNang.id)}
      </div>
    </div>
  `;
}

function renderSummarySection(summary) {
  // 格式化金额显示
  const formatMoney = (amount) => {
    if (!amount) return '--';
    if (amount >= 10000) {
      return (amount / 10000).toFixed(2) + '万';
    }
    return amount.toFixed(2);
  };
  
  // 收益颜色
  const getYieldClass = (yieldVal) => {
    if (!yieldVal) return '';
    return yieldVal.startsWith('-') ? 'negative' : 'positive';
  };
  
  // 如果没有数据，显示占位符
  const s = summary || {};
  
  return `
    <div class="mb-4">
      <div class="ykt-section-title">📊 锦囊信息</div>
      <div class="ykt-summary-section">
        <div class="ykt-summary-row">
          <div class="ykt-summary-item">
            <span class="ykt-summary-label">总资产</span>
            <span class="ykt-summary-value">¥${formatMoney(s.totalAsset)}</span>
          </div>
          <div class="ykt-summary-item">
            <span class="ykt-summary-label">总收益</span>
            <span class="ykt-summary-value ${getYieldClass(s.totalYield)}">${s.totalYield || '--'}</span>
          </div>
        </div>
        <div class="ykt-summary-yields">
          <div class="ykt-yield-item">
            <span class="ykt-yield-label">今日</span>
            <span class="ykt-yield-value ${getYieldClass(s.dayYield)}">${s.dayYield || '--'}</span>
          </div>
          <div class="ykt-yield-item">
            <span class="ykt-yield-label">近一周</span>
            <span class="ykt-yield-value ${getYieldClass(s.weekYield)}">${s.weekYield || '--'}</span>
          </div>
          <div class="ykt-yield-item">
            <span class="ykt-yield-label">近一月</span>
            <span class="ykt-yield-value ${getYieldClass(s.monthYield)}">${s.monthYield || '--'}</span>
          </div>
          <div class="ykt-yield-item">
            <span class="ykt-yield-label">近一年</span>
            <span class="ykt-yield-value ${getYieldClass(s.yearYield)}">${s.yearYield || '--'}</span>
          </div>
        </div>
      </div>
    </div>
  `;
}

function renderPositionsSection(positions, jinNangId, totalWeight) {
  if (!positions || positions.length === 0) {
    return `
      <div class="mb-4">
        <div class="ykt-section-title">💼 当前持仓</div>
        <div class="ykt-empty-state">暂无持仓数据</div>
      </div>
    `;
  }
  
  // 按仓位排序（由大到小）
  const sortedPositions = [...positions].sort((a, b) => (b.weight || 0) - (a.weight || 0));
  const activeCount = positions.filter(p => !p.isCleared).length;
  
  return `
    <div class="mb-4">
      <div class="ykt-section-title">💼 当前持仓 <span class="ykt-section-stats">(${activeCount}只，仓位${totalWeight.toFixed(1)}%)</span></div>
      <div class="ykt-positions-grid">
        ${sortedPositions.map(pos => renderPositionCard(pos)).join('')}
      </div>
    </div>
  `;
}

function renderPositionCard(position) {
  const weight = position.weight || 0;
  const gainLoss = position.gainLoss || '0%';
  const isCleared = position.isCleared || weight === 0;
  
  let displayValue;
  let isPositive;
  
  if (isCleared) {
    // 已清仓：显示累计盈亏金额
    const totalGainLoss = position.totalGainLoss || 0;
    isPositive = totalGainLoss >= 0;
    
    if (Math.abs(totalGainLoss) >= 10000) {
      displayValue = (isPositive ? '+' : '') + (totalGainLoss / 10000).toFixed(1) + '万';
    } else {
      displayValue = (isPositive ? '+' : '') + totalGainLoss.toFixed(0) + '元';
    }
  } else {
    // 持仓中：显示浮动盈亏率
    isPositive = !gainLoss.startsWith('-');
    displayValue = (isPositive && !gainLoss.startsWith('+') ? '+' : '') + gainLoss;
  }
  
  // 现价和成本显示（右上角2x2表格）- 只有持仓中的股票显示
  let priceDisplay = '';
  if (!isCleared && (position.currentPrice || position.costBasis)) {
    // 判断盈亏状态
    const currentPrice = parseFloat(position.currentPrice) || 0;
    const costBasis = parseFloat(position.costBasis) || 0;
    const isProfitable = costBasis > 0 ? currentPrice >= costBasis : true;
    const profitClass = isProfitable ? 'profit' : 'loss';
    
    priceDisplay = `
      <div class="cost-badge ${profitClass}">
        <div class="price-grid">
          <span class="label">现价</span>
          <span class="value">¥${position.currentPrice || '-'}</span>
          <span class="label">成本</span>
          <span class="value">¥${position.costBasis || '-'}</span>
        </div>
      </div>
    `;
  }
  
  // 已清仓标签显示在右上角
  const clearedTag = isCleared ? '<div class="cleared-tag">已清仓</div>' : '';
  
  return `
    <div class="ykt-position-card ${isCleared ? 'cleared' : ''}" data-stock="${position.stockCode || ''}">
      <div class="card-top-right">
        ${clearedTag}
        ${priceDisplay}
      </div>
      <div class="stock-name">${position.stockName || '未知'}</div>
      <div class="stock-code">${position.stockCode || ''}</div>
      <div class="weight-bar">
        <div class="weight-fill" style="width: ${Math.min(weight, 100)}%"></div>
      </div>
      <div class="stats-row">
        <span class="weight-text">${weight.toFixed(1)}%</span>
        <span class="gain-loss ${isPositive ? 'positive' : 'negative'}">${displayValue}</span>
      </div>
    </div>
  `;
}

function renderTradesSection(trades, jinNangId) {
  const recentTrades = currentData.recentTrades[jinNangId] || [];
  const viewMode = tradeViewMode[jinNangId] || 'today';
  const displayTrades = viewMode === 'today' ? trades : recentTrades;
  
  const todayActive = viewMode === 'today' ? 'active' : '';
  const recentActive = viewMode === 'recent' ? 'active' : '';
  
  return `
    <div>
      <div class="ykt-trades-header">
        <div class="ykt-section-title">📈 交易记录</div>
        <div class="ykt-trades-tabs" data-jinnang="${jinNangId}">
          <button class="ykt-tab-btn ${todayActive}" data-mode="today" data-jinnang="${jinNangId}">今日</button>
          <button class="ykt-tab-btn ${recentActive}" data-mode="recent" data-jinnang="${jinNangId}">最近</button>
        </div>
      </div>
      ${displayTrades.length === 0 
        ? `<div class="ykt-empty-state">${viewMode === 'today' ? '今日暂无交易' : '暂无交易记录'}</div>`
        : `<div class="ykt-trades-list">
            ${[...displayTrades].sort((a, b) => (b.tradeTime || 0) - (a.tradeTime || 0)).map(trade => renderTradeCard(trade, viewMode === 'recent')).join('')}
          </div>`
      }
    </div>
  `;
}

function renderTradeCard(trade, isRecent = false) {
  // 根据交易类型决定颜色：建仓/加仓=红色, 减仓=绿色, 清仓=灰色
  const category = trade.tradeCategory || 'other';
  const isBuyType = category === 'open' || category === 'add';
  const isClose = category === 'close';
  const colorClass = isClose ? 'close' : (isBuyType ? 'buy' : 'sell');
  
  // 交易类型显示名称
  const typeLabel = trade.tradeType || (isBuyType ? '买入' : '卖出');
  
  // 时间显示：今日只显示时间，最近显示日期+时间
  const tradeDate = new Date(trade.tradeTime);
  let timeDisplay;
  if (isRecent) {
    timeDisplay = `${tradeDate.getMonth() + 1}/${tradeDate.getDate()} ${formatTime(tradeDate)}`;
  } else {
    timeDisplay = formatTime(tradeDate);
  }
  
  return `
    <div class="ykt-trade-card ${colorClass}" data-stock="${trade.stockCode || ''}">
      <div class="ykt-trade-row">
        <span class="ykt-trade-left">
          <span class="ykt-trade-type">${typeLabel}</span>
          ${trade.industry ? `<span class="ykt-trade-industry">${trade.industry}</span>` : ''}
        </span>
        <span class="ykt-trade-time">${timeDisplay}</span>
      </div>
      <div class="ykt-trade-row">
        <span class="ykt-trade-stock">${trade.stockName || '未知'} <span class="ykt-trade-stock-code">${trade.stockCode || ''}</span></span>
        <span class="ykt-trade-price">¥${trade.price || '--'}</span>
      </div>
    </div>
  `;
}

function bindCardEvents() {
  // 锦囊标题点击 -> 打开锦囊链接
  document.querySelectorAll('.jinnang-title-link').forEach(title => {
    title.addEventListener('click', (e) => {
      e.stopPropagation();
      const id = title.dataset.id;
      const url = `https://youkantou.emoney.cn/jinNang/${id}`;
      chrome.tabs.create({ url, active: true });
    });
  });
  
  // 折叠/展开按钮
  document.querySelectorAll('.collapse-btn').forEach(btn => {
    btn.addEventListener('click', (e) => {
      e.stopPropagation();
      const id = btn.dataset.id;
      if (collapsedJinNang.has(id)) {
        collapsedJinNang.delete(id);
      } else {
        collapsedJinNang.add(id);
      }
      renderJinNangList();
    });
  });
  
  // 刷新单个锦囊
  document.querySelectorAll('.refresh-btn').forEach(btn => {
    btn.addEventListener('click', async (e) => {
      e.stopPropagation();
      const id = btn.dataset.id;
      await chrome.runtime.sendMessage({ type: 'REFRESH_SINGLE', jinNangId: id });
    });
  });
  
  // 删除按钮
  document.querySelectorAll('.delete-btn').forEach(btn => {
    btn.addEventListener('click', (e) => {
      e.stopPropagation();
      const id = btn.dataset.id;
      removeJinNang(id);
    });
  });
  
  // 持仓卡片点击 -> 打开雪球
  document.querySelectorAll('.ykt-position-card').forEach(card => {
    card.addEventListener('click', () => {
      const stockCode = card.dataset.stock;
      if (stockCode) {
        openStockInXueqiu(stockCode);
      }
    });
  });
  
  // 交易卡片点击 -> 打开雪球
  document.querySelectorAll('.ykt-trade-card').forEach(card => {
    card.addEventListener('click', () => {
      const stockCode = card.dataset.stock;
      if (stockCode) {
        openStockInXueqiu(stockCode);
      }
    });
  });
  
  // 交易记录 Tab 切换
  document.querySelectorAll('.ykt-tab-btn').forEach(btn => {
    btn.addEventListener('click', (e) => {
      e.stopPropagation();
      e.preventDefault();
      const mode = btn.dataset.mode;
      const jinNangId = btn.dataset.jinnang;
      console.log('[Tab] 点击切换:', { mode, jinNangId });
      tradeViewMode[jinNangId] = mode;
      renderJinNangList();
    });
  });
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

function formatTime(date) {
  if (!(date instanceof Date) || isNaN(date)) {
    return '--:--';
  }
  return date.toLocaleTimeString('zh-CN', {
    hour: '2-digit',
    minute: '2-digit',
    second: '2-digit'
  });
}

// ============================================
// 主题管理
// ============================================

async function loadTheme() {
  const data = await chrome.storage.local.get(['theme']);
  currentTheme = data.theme || 'blue';  // 默认蓝色
  applyTheme(currentTheme);
}

function applyTheme(theme) {
  // 设置 data-theme 属性
  document.documentElement.setAttribute('data-theme', theme);
  
  // 更新主题选择器的 active 状态
  document.querySelectorAll('.ykt-theme-dot').forEach(dot => {
    if (dot.dataset.theme === theme) {
      dot.classList.add('active');
    } else {
      dot.classList.remove('active');
    }
  });
}

async function setTheme(theme) {
  currentTheme = theme;
  applyTheme(theme);
  await chrome.storage.local.set({ theme });
  
  // 同步更新 Tab Group 颜色
  const tabGroupColorMap = {
    'purple': 'purple',
    'blue': 'blue',
    'teal': 'cyan',
    'orange': 'orange'
  };
  const tabGroupColor = tabGroupColorMap[theme] || 'orange';
  chrome.runtime.sendMessage({ type: 'UPDATE_TAB_GROUP_COLOR', color: tabGroupColor });
}

// startAutoRefresh 已移除 - 数据更新通过 DATA_UPDATED 消息机制处理
