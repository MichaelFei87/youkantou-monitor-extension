// ============================================
// 有看投锦囊监控 - Service Worker
// ============================================

const CONFIG = {
  TENCENT_QUOTE_API: 'https://qt.gtimg.cn/q=',
  EASTMONEY_SUGGEST_API: 'https://searchapi.eastmoney.com/api/suggest/get',
  XUEQIU_STOCK_URL: 'https://xueqiu.com/S/',
  YOUKANTOU_URL: 'https://youkantou.emoney.cn/',
  DEFAULT_JINNANG: [
    { id: '2011624355', name: '蔡玲玲 1' },
    { id: '2011840981', name: '蔡玲玲 2' },
    { id: '2011624328', name: '江琪 1' },
    { id: '2011624331', name: '江琪 2' },
  ],
  MIN_ALARM_INTERVAL: 0.5,
  DEFAULT_POLL_INTERVAL: 1,
  TAB_GROUP_NAME: '有看投锦囊刷新ing',
  TAB_GROUP_COLOR: 'orange',
  PAGE_LOAD_TIMEOUT: 15000,
  DATA_WAIT_TIMEOUT: 8000,
  QUOTE_TIMEOUT: 5000,
};

const ALARM_NAME = 'youkantou-poll';
const stockInfoCache = {};
let stockMetaLoaded = false;
let lastQuoteWarning = null;

// ============================================
// 防抖通知 - 聚合多次数据更新只发一次通知
// ============================================

let dataUpdatedTimeout = null;
function notifyDataUpdated() {
  if (dataUpdatedTimeout) clearTimeout(dataUpdatedTimeout);
  dataUpdatedTimeout = setTimeout(() => {
    chrome.runtime.sendMessage({ type: 'DATA_UPDATED' }).catch(() => {});
    dataUpdatedTimeout = null;
    console.log('[Notify] 发送 DATA_UPDATED 通知');
  }, 300);  // 300ms 内多次更新只发一次
}

// ============================================
// 刷新队列管理
// ============================================

const refreshQueue = {
  queue: [],
  isProcessing: false,
  currentJinNangId: null,
};

function addToRefreshQueue(jinNangIds) {
  const ids = Array.isArray(jinNangIds) ? jinNangIds : [jinNangIds];
  for (const id of ids) {
    if (!refreshQueue.queue.includes(id)) {
      refreshQueue.queue.push(id);
    }
  }
  console.log('[Queue] 队列更新:', refreshQueue.queue);
  processRefreshQueue();
}

async function processRefreshQueue() {
  if (refreshQueue.isProcessing) {
    console.log('[Queue] 队列正在处理中，跳过');
    return;
  }
  
  if (refreshQueue.queue.length === 0) {
    console.log('[Queue] 队列为空');
    refreshQueue.currentJinNangId = null;
    notifyRefreshStatus(null, false);
    return;
  }
  
  refreshQueue.isProcessing = true;
  
  // 获取锦囊列表以便查找名称
  const storageData = await chrome.storage.local.get(['jinNangList']);
  const jinNangList = storageData.jinNangList || [];
  
  while (refreshQueue.queue.length > 0) {
    const jinNangId = refreshQueue.queue.shift();
    refreshQueue.currentJinNangId = jinNangId;
    
    // 查找锦囊名称
    const jinNang = jinNangList.find(jn => String(jn.id) === String(jinNangId));
    const jinNangName = jinNang?.name || `锦囊 ${jinNangId}`;
    
    notifyRefreshStatus(jinNangId, true);
    
    try {
      await refreshSingleJinNang(jinNangId, jinNangName);
    } catch (error) {
      console.error('[Queue] 刷新锦囊失败:', jinNangId, error);
    }
    
    // 刷新完成后通知 - 在 tab 关闭后才通知
    notifyRefreshStatus(jinNangId, false);
    
    // 短暂延迟确保 UI 更新
    await new Promise(r => setTimeout(r, 100));
  }
  
  refreshQueue.isProcessing = false;
  refreshQueue.currentJinNangId = null;
  if (!lastQuoteWarning) {
    await updateServerHealth({ ok: true });
  }
  console.log('[Queue] 队列处理完成');
}

async function notifyRefreshStatus(jinNangId, isRefreshing) {
  // 获取锦囊名称
  let jinNangName = null;
  if (jinNangId) {
    const storageData = await chrome.storage.local.get(['jinNangList']);
    const jinNangList = storageData.jinNangList || [];
    const jinNang = jinNangList.find(jn => String(jn.id) === String(jinNangId));
    jinNangName = jinNang?.name || `锦囊 ${jinNangId}`;
  }
  
  const message = {
    type: 'REFRESH_STATUS',
    jinNangId: jinNangId ? String(jinNangId) : null,
    jinNangName: jinNangName,
    isRefreshing,
    queueLength: refreshQueue.queue.length
  };
  console.log('[Notify] 发送刷新状态:', message);
  
  // 发送到所有打开的 sidepanel
  try {
    const views = await chrome.runtime.getContexts({ contextTypes: ['SIDE_PANEL'] });
    for (const view of views) {
      chrome.runtime.sendMessage(message).catch(() => {});
    }
  } catch (e) {
    // fallback: 直接发送
    chrome.runtime.sendMessage(message).catch(() => {});
  }
}

async function refreshSingleJinNang(jinNangId, jinNangName) {
  console.log('[Refresh] 开始刷新锦囊:', jinNangId, jinNangName);
  
  const url = 'https://youkantou.emoney.cn/jinNang/' + jinNangId;
  let tab = null;
  
  try {
    tab = await chrome.tabs.create({ url, active: false });
    console.log('[Refresh] 创建Tab:', tab.id);
    
    await addTabToGroup(tab.id, jinNangName);
    await waitForTabLoad(tab.id);
    await waitForData(jinNangId);
    
    console.log('[Refresh] 锦囊刷新完成:', jinNangId);
    
  } finally {
    if (tab) {
      try {
        await chrome.tabs.remove(tab.id);
        console.log('[Refresh] 关闭Tab:', tab.id);
      } catch (e) {}
    }
  }
}

function waitForTabLoad(tabId) {
  return new Promise((resolve) => {
    const timeout = setTimeout(() => {
      chrome.tabs.onUpdated.removeListener(listener);
      resolve();
    }, CONFIG.PAGE_LOAD_TIMEOUT);
    
    const listener = (updatedTabId, changeInfo) => {
      if (updatedTabId === tabId && changeInfo.status === 'complete') {
        clearTimeout(timeout);
        chrome.tabs.onUpdated.removeListener(listener);
        setTimeout(resolve, 1000);
      }
    };
    
    chrome.tabs.onUpdated.addListener(listener);
  });
}

function waitForData(jinNangId) {
  return new Promise((resolve) => {
    const startTime = Date.now();
    const timeout = setTimeout(resolve, CONFIG.DATA_WAIT_TIMEOUT);
    
    const checkData = async () => {
      const data = await chrome.storage.local.get(['jinNangCache']);
      const cache = data.jinNangCache || {};
      if (cache[jinNangId] && cache[jinNangId].fetchedAt > startTime) {
        clearTimeout(timeout);
        resolve();
        return true;
      }
      return false;
    };
    
    const interval = setInterval(async () => {
      if (await checkData()) clearInterval(interval);
    }, 1000);
    
    setTimeout(() => clearInterval(interval), CONFIG.DATA_WAIT_TIMEOUT);
  });
}

// ============================================
// Tab Group 管理
// ============================================

let cachedTabGroupId = null;

async function addTabToGroup(tabId, jinNangName) {
  try {
    // 先尝试使用缓存的 groupId
    if (cachedTabGroupId) {
      try {
        await chrome.tabs.group({ tabIds: tabId, groupId: cachedTabGroupId });
        // 更新组标题和颜色
        if (jinNangName) {
          await chrome.tabGroups.update(cachedTabGroupId, { 
            title: jinNangName,
            color: CONFIG.TAB_GROUP_COLOR
          });
        }
        console.log('[TabGroup] 使用缓存的组ID:', cachedTabGroupId);
        return;
      } catch (e) {
        // 缓存的组可能已不存在
        cachedTabGroupId = null;
      }
    }
    
    // 查找现有的我们创建的组（按标题前缀查找）
    const tab = await chrome.tabs.get(tabId);
    const allGroups = await chrome.tabGroups.query({ windowId: tab.windowId });
    // 查找颜色匹配的组（可能是之前创建的）
    const existingGroup = allGroups.find(g => 
      g.color === CONFIG.TAB_GROUP_COLOR || 
      g.color === 'purple' || g.color === 'blue' || g.color === 'cyan'
    );
    
    if (existingGroup) {
      await chrome.tabs.group({ tabIds: tabId, groupId: existingGroup.id });
      // 更新组标题和颜色
      await chrome.tabGroups.update(existingGroup.id, { 
        title: jinNangName || CONFIG.TAB_GROUP_NAME,
        color: CONFIG.TAB_GROUP_COLOR
      });
      cachedTabGroupId = existingGroup.id;
      console.log('[TabGroup] 加入现有组:', existingGroup.id);
    } else {
      // 创建新组
      const newGroupId = await chrome.tabs.group({ tabIds: tabId });
      await chrome.tabGroups.update(newGroupId, {
        title: jinNangName || CONFIG.TAB_GROUP_NAME,
        color: CONFIG.TAB_GROUP_COLOR,
        collapsed: true
      });
      cachedTabGroupId = newGroupId;
      console.log('[TabGroup] 创建新组:', newGroupId);
    }
  } catch (e) {
    console.error('[TabGroup] 添加Tab到组失败:', e);
  }
}

// ============================================
// 初始化
// ============================================

chrome.runtime.onInstalled.addListener(async () => {
  console.log('有看投锦囊监控已安装');
  createContextMenus();
  await initializeStorage();
  await setupAlarm();
  await loadThemeColor();
  
  const data = await chrome.storage.local.get(['jinNangList']);
  const jinNangList = data.jinNangList || [];
  if (jinNangList.length > 0) {
    addToRefreshQueue(jinNangList.map(jn => jn.id));
  }
});

chrome.runtime.onStartup.addListener(async () => {
  console.log('有看投锦囊监控已启动');
  await setupAlarm();
  await loadThemeColor();
});

// 加载保存的主题颜色
async function loadThemeColor() {
  const data = await chrome.storage.local.get(['theme']);
  const theme = data.theme || 'orange';
  const tabGroupColorMap = {
    'purple': 'purple',
    'blue': 'blue',
    'teal': 'cyan',
    'orange': 'orange'
  };
  CONFIG.TAB_GROUP_COLOR = tabGroupColorMap[theme] || 'orange';
}

chrome.action.onClicked.addListener((tab) => {
  chrome.sidePanel.open({ windowId: tab.windowId });
});

function createContextMenus() {
  chrome.contextMenus.create({ id: 'openSidePanel', title: '打开锦囊监控', contexts: ['action'] });
  chrome.contextMenus.create({ id: 'forceRefresh', title: '立即刷新数据', contexts: ['action'] });
}

chrome.contextMenus.onClicked.addListener(async (info, tab) => {
  if (info.menuItemId === 'openSidePanel') {
    chrome.sidePanel.open({ windowId: tab.windowId });
  } else if (info.menuItemId === 'forceRefresh') {
    await triggerFullRefresh({ force: true });
  }
});

async function initializeStorage() {
  const data = await chrome.storage.local.get(['settings', 'jinNangList', 'jinNangCache', 'lastCheckTime']);
  if (!data.settings) {
    await chrome.storage.local.set({ settings: { enabled: true, pollInterval: CONFIG.DEFAULT_POLL_INTERVAL } });
  }
  if (!data.jinNangList || data.jinNangList.length === 0) {
    await chrome.storage.local.set({ jinNangList: CONFIG.DEFAULT_JINNANG });
  }
  if (!data.jinNangCache) {
    await chrome.storage.local.set({ jinNangCache: {} });
  }
  // 清理旧的全局 lastCheckTime（已迁移到每个锦囊独立存储）
  if (data.lastCheckTime) {
    await chrome.storage.local.remove('lastCheckTime');
    console.log('[初始化] 已清理旧的全局 lastCheckTime');
  }
}

async function setupAlarm() {
  const data = await chrome.storage.local.get(['settings']);
  const interval = data.settings?.pollInterval || CONFIG.DEFAULT_POLL_INTERVAL;
  await chrome.alarms.clear(ALARM_NAME);
  chrome.alarms.create(ALARM_NAME, { periodInMinutes: Math.max(interval, CONFIG.MIN_ALARM_INTERVAL) });
  console.log('已设置轮询间隔: ' + interval + ' 分钟');
}

chrome.alarms.onAlarm.addListener(async (alarm) => {
  if (alarm.name === ALARM_NAME) {
    if (refreshQueue.isProcessing || refreshQueue.queue.length > 0) {
      console.log('[Alarm] 队列未清空，跳过本次刷新周期');
      return;
    }
    await triggerFullRefresh();
  }
});

// ============================================
// 交易时间检查 (北京时间 9:15 - 15:05)
// ============================================

function isWithinTradingHours() {
  // 获取当前北京时间 (UTC+8)
  const now = new Date();
  const utcTime = now.getTime() + now.getTimezoneOffset() * 60000;
  const beijingTime = new Date(utcTime + 8 * 3600000);
  
  const hours = beijingTime.getHours();
  const minutes = beijingTime.getMinutes();
  const currentMinutes = hours * 60 + minutes;
  
  // 交易时间: 9:15 (555分钟) 到 15:05 (905分钟)
  const tradingStart = 9 * 60 + 15;  // 9:15 = 555
  const tradingEnd = 15 * 60 + 5;    // 15:05 = 905
  
  const isWithin = currentMinutes >= tradingStart && currentMinutes <= tradingEnd;
  
  console.log(`[时间检查] 北京时间 ${hours}:${minutes.toString().padStart(2, '0')}, 交易时段: ${isWithin ? '是' : '否'}`);
  
  return isWithin;
}

async function triggerFullRefresh({ force = false } = {}) {
  const data = await chrome.storage.local.get(['settings', 'jinNangList']);
  if (!force && !data.settings?.enabled) {
    console.log('监控已禁用，跳过刷新');
    return;
  }
  const jinNangList = data.jinNangList || [];
  if (jinNangList.length === 0) {
    console.log('没有监控的锦囊');
    return;
  }
  
  // 非强制刷新时检查是否在交易时间内
  if (!force && !isWithinTradingHours()) {
    console.log('[刷新] 当前不在交易时段(北京时间9:15-15:05)，跳过自动刷新');
    return;
  }
  
  addToRefreshQueue(jinNangList.map(jn => jn.id));
}

// ============================================
// 解析 API 响应
// ============================================

function parseSummary(data) {
  // API返回结构可能是 { result: {...}, detail: {...} } 或直接 { detail: {...} }
  const detail = data?.detail;
  if (!detail) {
    return null;
  }
  
  const d = detail;
  const result = {
    // 基本信息
    name: d.jinNangName || '',
    intro: d.jinNangIntro || '',
    
    // 资产信息（API返回单位是分，需要除以10000转为万元显示）
    totalAsset: (d.totalAmount || 0) / 10000,           // 总资产（元）
    marketValue: (d.marketValueAmount || 0) / 10000,    // 市值（元）
    available: (d.avaliableAmount || 0) / 10000,        // 可用（元）
    positionRatio: d.totalPosition || '0%',             // 仓位比例
    
    // 收益率
    dayYield: d.dayYield || '0%',           // 今日收益
    weekYield: d.weekYeild || '0%',         // 本周收益（API拼写是Yeild）
    monthYield: d.monthYeild || '0%',       // 本月收益
    yearYield: d.yearYeild || '0%',         // 今年收益
    totalYield: d.totalYeild || '0%',       // 总收益
    
    // 其他指标
    tradeCount30d: d.tradeTimesIn30Days || 0,  // 30天交易次数
    maxDrawdown: d.maxdrawidx || '0%',         // 最大回撤
    winRate: d.selwinidx || '0%',              // 选股胜率
    riskLevel: d.riskLevel || 0,               // 风险等级
    
    // 行业分布
    sectorPositions: d.positions || [],
    
    // 标签
    tags: (d.tags || []).map(t => t.text),
  };
  return result;
}

function isUnmaskedValue(val) {
  return typeof val === 'string' && val.trim() !== '' && !val.includes('*');
}

async function parseRepoList(data, jinNangId) {
  if (!data || !data.detail || !data.detail.items) return [];
  await ensureStockMetaLoaded();

  const positions = [];
  const jnId = String(jinNangId);
  const items = data.detail.items;

  // 先缓存有看投返回的明文行业/名称，并批量拉取实时行情
  const symbolsToFetch = [];
  for (const item of items) {
    const shortCode = normalizeStockCode(item.stockId);
    if (!shortCode) continue;
    const fullCode = formatFullStockCode(shortCode, item.stockId, item.market);
    symbolsToFetch.push(fullCode);

    const industryName = isUnmaskedValue(item.industryName) ? item.industryName.trim() : '';
    const unmaskedName = isUnmaskedValue(item.securitiesName) ? item.securitiesName.trim() : '';
    if (industryName || unmaskedName) {
      const prev = stockInfoCache[shortCode] || { code: fullCode };
      stockInfoCache[shortCode] = {
        ...prev,
        code: prev.code || fullCode,
        name: unmaskedName || prev.name || '',
        ind_name: industryName || prev.ind_name || '',
      };
    }
  }

  const batchResult = await fetchTencentQuotesBatch(symbolsToFetch);
  let hadQuoteFailure = false;

  for (const item of items) {
    const shortCode = normalizeStockCode(item.stockId);
    const inferredFullCode = formatFullStockCode(shortCode, item.stockId, item.market);
    let quote = batchResult.quotes[inferredFullCode] || null;

    if (!quote && shortCode) {
      quote = await resolveStockFallback(shortCode, inferredFullCode);
    }

    const cachedInfo = stockInfoCache[shortCode];
    const finalStockCode = quote?.code || cachedInfo?.code || inferredFullCode || shortCode;
    const unmaskedName = isUnmaskedValue(item.securitiesName) ? item.securitiesName.trim() : '';
    const stockName = unmaskedName || quote?.name || cachedInfo?.name || '未知';
    const industry = (isUnmaskedValue(item.industryName) ? item.industryName.trim() : '') || cachedInfo?.ind_name || '';

    if (stockName === '未知') {
      hadQuoteFailure = true;
    }

    const totalGainLossYuan = (item.totalGailLoss || 0) / 10000;
    const isCleared = item.secuScale === 0;
    const gainLossScale = item.gainLossScale || '0%';

    let costBasis = null;
    let currentPrice = null;

    if (!isCleared && gainLossScale !== '0' && gainLossScale !== '0%') {
      // 优先使用有看投明文现价，否则使用刚获取的实时行情价
      if (isUnmaskedValue(item.newPriceStr) && parseFloat(item.newPriceStr) > 0) {
        currentPrice = parseFloat(item.newPriceStr);
      } else if (quote?.currentPrice > 0) {
        currentPrice = quote.currentPrice;
      } else {
        currentPrice = await fetchStockPrice(finalStockCode);
      }

      if (isUnmaskedValue(item.dilucostPriceStr) && parseFloat(item.dilucostPriceStr) > 0) {
        costBasis = parseFloat(item.dilucostPriceStr);
      } else if (currentPrice) {
        costBasis = calculateCostBasis(currentPrice, gainLossScale);
      }

      if (costBasis) {
        await updateCostBasis(jnId, finalStockCode, costBasis);
        console.log(`[CostBasis] ${finalStockCode}: 现价${currentPrice}, 收益率${gainLossScale}, 成本价${costBasis}`);
      } else if (!currentPrice) {
        hadQuoteFailure = true;
      }
    } else if (isCleared) {
      // 已清仓：从缓存获取成本价（兼容旧版无前缀key）
      costBasis = (await getCostBasis(jnId, finalStockCode)) || (await getCostBasis(jnId, shortCode));
      console.log(`[CostBasis] ${finalStockCode} 已清仓, 缓存成本价: ${costBasis}`);
    }

    positions.push({
      stockId: item.stockId,
      stockCode: finalStockCode,
      stockName: stockName,
      industry: industry,
      weight: (item.secuScale || 0) / 100,
      gainLoss: gainLossScale,
      totalGainLoss: totalGainLossYuan,
      currentPrice: currentPrice,
      costBasis: costBasis,
      isCleared: isCleared,
    });
  }

  await persistStockMetaCache();
  lastQuoteWarning = hadQuoteFailure ? '部分股票行情获取失败，请检查网络连接' : null;

  return positions;
}

async function parseTradePage(data, jinNangId) {
  if (!data || !data.detail || !data.detail.list) return { trades: [], recentTrades: [], name: null };
  await ensureStockMetaLoaded();

  let name = null;
  if (data.detail.list.length > 0) {
    const firstTrade = data.detail.list[0];
    if (firstTrade.authorName && firstTrade.title) name = firstTrade.authorName + '的' + firstTrade.title;
  }

  // 收集尚未缓存名称的股票代码并批量查询
  const missingSymbols = [];
  for (const item of data.detail.list) {
    const shortCode = normalizeStockCode(item.stockId);
    if (!shortCode) continue;
    const fullCode = formatFullStockCode(shortCode, item.stockId, item.market);
    if (isUnmaskedValue(item.secuName)) {
      const prev = stockInfoCache[shortCode] || {};
      stockInfoCache[shortCode] = {
        ...prev,
        code: prev.code || fullCode,
        name: item.secuName.trim(),
        ind_name: prev.ind_name || '',
      };
    } else if (!stockInfoCache[shortCode]?.name) {
      missingSymbols.push(fullCode);
    }
  }

  if (missingSymbols.length > 0) {
    await fetchTencentQuotesBatch(missingSymbols);
  }

  const todayStart = getTodayStartTimestamp();
  const todayTrades = [];
  const recentTrades = [];

  for (const item of data.detail.list) {
    const shortCode = normalizeStockCode(item.stockId);
    const inferredFullCode = formatFullStockCode(shortCode, item.stockId, item.market);
    let stockInfo = stockInfoCache[shortCode];
    if (!stockInfo?.name && shortCode) {
      stockInfo = await fetchStockInfo(shortCode, item.stockId, item.market);
    }

    // 解析交易类型: 建仓/加仓/减仓/清仓
    const tradeTypeName = item.tradeTypeName || '';
    const beforeScale = item.beforeScale || 0;
    const afterScale = item.afterScale || 0;

    let tradeCategory = 'other';
    let displayType = tradeTypeName;

    if (tradeTypeName.includes('买') || tradeTypeName === '建仓' || tradeTypeName === '加仓') {
      if (beforeScale === 0) {
        tradeCategory = 'open';
        displayType = '买入';
      } else {
        tradeCategory = 'add';
        displayType = '加仓';
      }
    } else if (tradeTypeName.includes('卖') || tradeTypeName === '减仓' || tradeTypeName === '清仓') {
      if (afterScale <= 1) {
        tradeCategory = 'close';
        displayType = '清仓';
      } else {
        tradeCategory = 'reduce';
        displayType = '减仓';
      }
    }

    const rawEntrust = item.entrustPrice || 0;
    const priceDecimals = rawEntrust % 100 !== 0 ? 3 : 2;
    const unmaskedName = isUnmaskedValue(item.secuName) ? item.secuName.trim() : '';

    const trade = {
      id: jinNangId + '-' + item.stockId + '-' + item.tradeTime,
      stockId: item.stockId,
      stockCode: stockInfo?.code || inferredFullCode || shortCode,
      stockName: unmaskedName || stockInfo?.name || '未知',
      industry: stockInfo?.ind_name || '',
      tradeType: displayType,
      tradeCategory: tradeCategory,
      tradeTime: item.tradeTime,
      price: (rawEntrust / 10000).toFixed(priceDecimals),
      tradeScale: item.tradeScale || null,
      beforeScale: beforeScale,
      afterScale: afterScale,
      pl: item.plScale || null,
      authorName: item.authorName,
      title: item.title,
    };

    recentTrades.push(trade);
    if (item.tradeTime >= todayStart) {
      todayTrades.push(trade);
    }
  }

  await persistStockMetaCache();
  return { trades: todayTrades, recentTrades: recentTrades, name };
}

// ============================================
// 股票信息与实时行情查询（腾讯行情主用 + 东财兜底）
// ============================================

async function ensureStockMetaLoaded() {
  if (stockMetaLoaded) return;
  try {
    const data = await chrome.storage.local.get(['stockMetaCache']);
    const saved = data.stockMetaCache || {};
    for (const [key, val] of Object.entries(saved)) {
      if (val && val.name) {
        stockInfoCache[key] = { ...val, ...stockInfoCache[key] };
      }
    }
    stockMetaLoaded = true;
  } catch (e) {
    console.error('[StockMeta] 加载缓存失败:', e);
  }
}

async function persistStockMetaCache() {
  try {
    const toSave = {};
    for (const [key, val] of Object.entries(stockInfoCache)) {
      if (val && val.name) {
        toSave[key] = {
          code: val.code,
          name: val.name,
          ind_name: val.ind_name || '',
        };
      }
    }
    await chrome.storage.local.set({ stockMetaCache: toSave });
  } catch (e) {
    console.error('[StockMeta] 保存缓存失败:', e);
  }
}

function parseTencentQuoteText(text) {
  const quotes = {};
  const lineRegex = /v_(sh|sz|bj)(\d{6})="([^"]*)"/gi;
  let match;
  while ((match = lineRegex.exec(text)) !== null) {
    const prefix = match[1].toUpperCase();
    const shortCode = match[2];
    const fields = match[3].split('~');
    if (fields.length < 5 || !fields[1]) continue;

    const secType = (fields[61] || '').trim();
    if (secType === 'ZS') continue; // 排除指数（如 sh000001 上证指数）

    const name = fields[1].trim();
    if (!name) continue;

    const rawCurrent = parseFloat(fields[3]);
    const prevClose = parseFloat(fields[4]);
    const currentPrice = rawCurrent > 0 ? rawCurrent : (prevClose > 0 ? prevClose : null);
    const fullCode = prefix + shortCode;

    quotes[fullCode] = {
      code: fullCode,
      shortCode,
      name,
      currentPrice,
      secType,
    };

    const prev = stockInfoCache[shortCode] || {};
    stockInfoCache[shortCode] = {
      ...prev,
      code: fullCode,
      name,
      ind_name: prev.ind_name || '',
    };
  }
  return quotes;
}

async function fetchTencentQuotesBatch(fullCodes) {
  const uniqueSymbols = [...new Set(
    (fullCodes || [])
      .filter(Boolean)
      .map(s => String(s).trim().toLowerCase())
      .filter(s => /^(sh|sz|bj)\d{6}$/.test(s))
  )];

  const allQuotes = {};
  if (uniqueSymbols.length === 0) {
    return { ok: true, quotes: allQuotes };
  }

  let ok = true;
  const chunkSize = 40;

  for (let i = 0; i < uniqueSymbols.length; i += chunkSize) {
    const chunk = uniqueSymbols.slice(i, i + chunkSize);
    const url = CONFIG.TENCENT_QUOTE_API + chunk.join(',');
    try {
      const controller = new AbortController();
      const timeoutId = setTimeout(() => controller.abort(), CONFIG.QUOTE_TIMEOUT);
      const response = await fetch(url, { signal: controller.signal });
      clearTimeout(timeoutId);

      if (!response.ok) {
        ok = false;
        continue;
      }

      const buffer = await response.arrayBuffer();
      const text = new TextDecoder('gb18030').decode(buffer);
      Object.assign(allQuotes, parseTencentQuoteText(text));
    } catch (error) {
      ok = false;
      console.error('[TencentQuote] 请求失败:', error);
    }
  }

  return { ok, quotes: allQuotes };
}

async function fetchStockInfoFromEastmoney(shortCode) {
  try {
    const controller = new AbortController();
    const timeoutId = setTimeout(() => controller.abort(), CONFIG.QUOTE_TIMEOUT);
    const url = `${CONFIG.EASTMONEY_SUGGEST_API}?input=${encodeURIComponent(shortCode)}&type=14&count=5`;
    const response = await fetch(url, { signal: controller.signal });
    clearTimeout(timeoutId);

    if (!response.ok) return null;
    const data = await response.json();
    const list = data?.QuotationCodeTable?.Data || [];
    const hit = list.find(item => item.Code === shortCode && item.Classify !== 'Index');
    if (!hit || !hit.Name) return null;

    let prefix = inferMarketPrefix(shortCode);
    if (typeof hit.QuoteID === 'string') {
      if (hit.QuoteID.startsWith('1.')) prefix = 'SH';
      else if (hit.QuoteID.startsWith('0.')) {
        prefix = /^(43|83|87|88|92)/.test(shortCode) ? 'BJ' : 'SZ';
      }
    }

    const fullCode = prefix + shortCode;
    const prev = stockInfoCache[shortCode] || {};
    const info = {
      ...prev,
      code: fullCode,
      name: hit.Name.trim(),
      ind_name: prev.ind_name || '',
    };
    stockInfoCache[shortCode] = info;
    return info;
  } catch (error) {
    console.error('[EastmoneySuggest] 请求失败:', shortCode, error);
    return null;
  }
}

async function resolveStockFallback(shortCode, preferredFullCode) {
  // 1. 尝试全市场前缀探测（处理极少数跨市场特殊代码）
  const probeSymbols = ['SH' + shortCode, 'SZ' + shortCode, 'BJ' + shortCode];
  const probeRes = await fetchTencentQuotesBatch(probeSymbols);
  if (preferredFullCode && probeRes.quotes[preferredFullCode]) {
    return probeRes.quotes[preferredFullCode];
  }
  const anyQuote = Object.values(probeRes.quotes)[0];
  if (anyQuote) return anyQuote;

  // 2. 东财搜索接口兜底获取名称和市场
  const emInfo = await fetchStockInfoFromEastmoney(shortCode);
  if (emInfo) {
    const retryRes = await fetchTencentQuotesBatch([emInfo.code]);
    return retryRes.quotes[emInfo.code] || {
      code: emInfo.code,
      shortCode,
      name: emInfo.name,
      currentPrice: null,
    };
  }

  return null;
}

async function fetchStockInfo(stockCode, stockId = null, market = null) {
  await ensureStockMetaLoaded();
  const shortCode = normalizeStockCode(stockCode || stockId);
  if (!shortCode) return null;

  if (stockInfoCache[shortCode]?.name) {
    return stockInfoCache[shortCode];
  }

  const fullCode = formatFullStockCode(shortCode, stockId ?? stockCode, market);
  const res = await fetchTencentQuotesBatch([fullCode]);
  if (res.quotes[fullCode]) {
    return stockInfoCache[shortCode];
  }

  await resolveStockFallback(shortCode, fullCode);
  return stockInfoCache[shortCode] || null;
}

async function fetchStockPrice(stockCode) {
  const shortCode = normalizeStockCode(stockCode);
  if (!shortCode) return null;
  const fullCode = /^(SH|SZ|BJ)\d{6}$/i.test(stockCode)
    ? stockCode.toUpperCase()
    : formatFullStockCode(shortCode, stockCode);

  const res = await fetchTencentQuotesBatch([fullCode]);
  if (res.quotes[fullCode]?.currentPrice > 0) {
    return res.quotes[fullCode].currentPrice;
  }

  const fallback = await resolveStockFallback(shortCode, fullCode);
  return fallback?.currentPrice || null;
}

// ============================================
// 成本价管理
// ============================================

// 根据当前价格和收益率反算成本价
function calculateCostBasis(currentPrice, gainLossPercent) {
  if (!currentPrice || !gainLossPercent) return null;
  const percentStr = String(gainLossPercent).replace('%', '');
  const percent = parseFloat(percentStr);
  if (isNaN(percent)) return null;
  // 成本价 = 当前价格 / (1 + 收益率)，ETF等3位小数标的自适配精度
  const costBasis = currentPrice / (1 + percent / 100);
  const decimalPart = String(currentPrice).split('.')[1] || '';
  const factor = decimalPart.length >= 3 || currentPrice < 5 ? 1000 : 100;
  return Math.round(costBasis * factor) / factor;
}

// 根据成本价和卖出价格计算收益率
function calculateReturnRate(costBasis, sellPrice) {
  if (!costBasis || costBasis === 0 || !sellPrice) return null;
  const returnRate = ((sellPrice - costBasis) / costBasis) * 100;
  return Math.round(returnRate * 100) / 100;
}

// 更新成本价缓存
async function updateCostBasis(jinNangId, stockCode, costBasis) {
  const data = await chrome.storage.local.get(['costBasisCache']);
  const cache = data.costBasisCache || {};
  if (!cache[jinNangId]) cache[jinNangId] = {};
  cache[jinNangId][stockCode] = { costBasis, updatedAt: Date.now() };
  await chrome.storage.local.set({ costBasisCache: cache });
}

// 获取成本价
async function getCostBasis(jinNangId, stockCode) {
  const data = await chrome.storage.local.get(['costBasisCache']);
  const cache = data.costBasisCache || {};
  return cache[jinNangId]?.[stockCode]?.costBasis || null;
}

// ============================================
// 缓存管理
// ============================================

async function updateJinNangCache(jinNangId, positions, trades) {
  const data = await chrome.storage.local.get(['jinNangCache']);
  const cache = data.jinNangCache || {};
  cache[jinNangId] = { positions, trades, fetchedAt: Date.now() };
  await chrome.storage.local.set({ jinNangCache: cache });
}

// ============================================
// 通知
// ============================================

async function sendTradeNotification(trade, jinNang) {
  // 检查是否在交易时间内
  if (!isWithinTradingHours()) {
    console.log('[通知] 当前不在交易时段(北京时间9:15-15:05)，跳过通知发送');
    return;
  }
  
  // 标题: 作者名 - 锦囊名
  const title = (trade.authorName || '未知') + ' - ' + (jinNang.name || '锦囊');
  // 内容: 交易类型 股票名 ¥价格
  const message = trade.tradeType + ' ' + trade.stockName + ' ¥' + trade.price;
  const notificationId = 'ykt-' + trade.id + '-' + Date.now();
  
  console.log('[通知] ========== 发送通知 ==========');
  console.log('[通知] 锦囊ID:', jinNang.id, '锦囊名:', jinNang.name);
  console.log('[通知] 交易ID:', trade.id);
  console.log('[通知] 交易时间:', new Date(trade.tradeTime).toLocaleString());
  console.log('[通知] 标题:', title);
  console.log('[通知] 内容:', message);
  console.log('[通知] 通知ID:', notificationId);
  
  try {
    await chrome.notifications.create(notificationId, {
      type: 'basic',
      iconUrl: 'images/icon-256.png',
      title,
      message,
      priority: 2,
      requireInteraction: true  // 强制弹出，需要用户手动关闭
    });
    console.log('[通知] ✅ 发送成功!');
  } catch (error) {
    console.error('[通知] ❌ 发送失败:', error);
  }
  console.log('[通知] ================================');
}

chrome.notifications.onClicked.addListener(async (notificationId) => {
  chrome.notifications.clear(notificationId);
});

// ============================================
// 服务器健康状态
// ============================================

async function updateServerHealth({ ok, message }) {
  const serverHealth = { ok: Boolean(ok), message: message || '', updatedAt: Date.now() };
  await chrome.storage.local.set({ serverHealth });
  chrome.runtime.sendMessage({ type: 'SERVER_HEALTH_UPDATED', serverHealth }).catch(() => {});
}

// ============================================
// 消息处理
// ============================================

chrome.runtime.onMessage.addListener((message, sender, sendResponse) => {
  handleMessage(message, sender, sendResponse);
  return true;
});

async function handleMessage(message, sender, sendResponse) {
  try {
    switch (message.type) {
      case 'GET_DATA':
        sendResponse(await getAllData());
        break;
      case 'UPDATE_SETTINGS':
        await updateSettings(message.settings);
        sendResponse({ success: true });
        break;
      case 'ADD_JINNANG':
        sendResponse(await addJinNang(message.jinNangId));
        break;
      case 'REMOVE_JINNANG':
        await removeJinNang(message.jinNangId);
        sendResponse({ success: true });
        break;
      case 'FORCE_REFRESH':
        await triggerFullRefresh({ force: true });
        sendResponse({ success: true });
        break;
      case 'REFRESH_SINGLE':
        addToRefreshQueue(message.jinNangId);
        sendResponse({ success: true });
        break;
      case 'OPEN_STOCK_PAGE':
        await openStockPage(message.stockCode);
        sendResponse({ success: true });
        break;
      case 'CONTENT_SCRIPT_READY':
        console.log('Content Script 就绪');
        break;
      case 'API_DATA_INTERCEPTED':
        await handleInterceptedData(message.dataType, message.jinNangId, message.data);
        break;
      case 'UPDATE_TAB_GROUP_COLOR':
        CONFIG.TAB_GROUP_COLOR = message.color || 'purple';
        sendResponse({ success: true });
        break;
      default:
        sendResponse({ error: 'Unknown message type' });
    }
  } catch (error) {
    console.error('处理消息失败:', error);
    sendResponse({ error: error.message });
  }
}

async function handleInterceptedData(dataType, jinNangId, data) {
  if (!jinNangId || !data) return;
  
  const jnId = String(jinNangId);
  console.log('收到拦截数据:', dataType, jnId);
  
  const storageData = await chrome.storage.local.get(['jinNangList', 'jinNangCache']);
  const jinNangList = storageData.jinNangList || [];
  const cache = storageData.jinNangCache || {};
  
  const jinNang = jinNangList.find(jn => String(jn.id) === jnId);
  if (!jinNang) {
    console.log('锦囊不在监控列表中:', jnId);
    return;
  }
  
  if (!cache[jnId]) {
    cache[jnId] = { positions: [], trades: [], recentTrades: [], fetchedAt: Date.now(), lastCheckTime: Date.now() };
    console.log('[通知] 新锦囊初始化 lastCheckTime:', jnId, new Date().toLocaleString());
  }
  
  if (dataType === 'RepoList') {
    const positions = await parseRepoList(data, jnId);
    cache[jnId].positions = positions;
    cache[jnId].fetchedAt = Date.now();
    console.log('更新持仓数据:', jnId, positions.length, '只');
  } else if (dataType === 'TradePage') {
    const tradesData = await parseTradePage(data, jnId);
    cache[jnId].trades = tradesData.trades;
    cache[jnId].recentTrades = tradesData.recentTrades || [];
    cache[jnId].fetchedAt = Date.now();
    console.log('更新交易数据:', jnId, tradesData.trades.length, '笔今日,', tradesData.recentTrades?.length || 0, '笔近30天');
    
    if (tradesData.name && tradesData.name !== jinNang.name) {
      jinNang.name = tradesData.name;
      await chrome.storage.local.set({ jinNangList });
    }
    
    // 使用该锦囊独立的 lastCheckTime
    const jnLastCheckTime = cache[jnId].lastCheckTime || 0;
    console.log('[通知] 锦囊', jnId, '(' + jinNang.name + ') 检查新交易');
    console.log('[通知] lastCheckTime:', jnLastCheckTime, '(' + new Date(jnLastCheckTime).toLocaleString() + ')');
    console.log('[通知] 今日交易数:', tradesData.trades.length);
    
    if (tradesData.trades.length > 0) {
      console.log('[通知] 今日交易详情:');
      tradesData.trades.forEach((t, i) => {
        console.log(`  [${i + 1}] ${t.tradeType} ${t.stockName} ¥${t.price} @ ${new Date(t.tradeTime).toLocaleString()} (tradeTime: ${t.tradeTime})`);
      });
    }
    
    const newTrades = tradesData.trades.filter(t => t.tradeTime > jnLastCheckTime);
    console.log('[通知] 新交易数（tradeTime > lastCheckTime）:', newTrades.length);
    
    for (const trade of newTrades) {
      console.log('[通知] 准备发送通知:', trade.id, trade.tradeType, trade.stockName);
      await sendTradeNotification(trade, jinNang);
    }
    
    // 更新该锦囊的 lastCheckTime
    cache[jnId].lastCheckTime = Date.now();
    console.log('[通知] 更新锦囊', jnId, 'lastCheckTime:', new Date().toLocaleString());
  } else if (dataType === 'Summary') {
    const summary = parseSummary(data);
    cache[jnId].summary = summary;
    cache[jnId].fetchedAt = Date.now();
    console.log('更新账户概览:', jnId, summary);
  }
  
  await chrome.storage.local.set({ jinNangCache: cache });
  if (lastQuoteWarning) {
    await updateServerHealth({ ok: false, message: lastQuoteWarning });
  } else {
    await updateServerHealth({ ok: true });
  }
  
  notifyDataUpdated();  // 使用防抖通知
}

async function healCachedDataIfNeeded(cache, jinNangList) {
  await ensureStockMetaLoaded();

  const symbolsToHeal = new Set();
  for (const jinNang of jinNangList) {
    const jnCache = cache[String(jinNang.id)];
    if (!jnCache) continue;

    for (const pos of (jnCache.positions || [])) {
      const shortCode = normalizeStockCode(pos.stockId || pos.stockCode);
      if (!shortCode) continue;
      const needsName = !pos.stockName || pos.stockName === '未知';
      const needsPrefix = !/^(SH|SZ|BJ)\d{6}$/i.test(pos.stockCode || '');
      const needsPrice = !pos.isCleared && !pos.currentPrice && pos.gainLoss && pos.gainLoss !== '0' && pos.gainLoss !== '0%';
      if (needsName || needsPrefix || needsPrice) {
        symbolsToHeal.add(formatFullStockCode(shortCode, pos.stockId || pos.stockCode));
      }
    }

    const allTradeLists = [jnCache.trades || [], jnCache.recentTrades || []];
    for (const list of allTradeLists) {
      for (const t of list) {
        const shortCode = normalizeStockCode(t.stockId || t.stockCode);
        if (!shortCode) continue;
        if (!t.stockName || t.stockName === '未知' || !/^(SH|SZ|BJ)\d{6}$/i.test(t.stockCode || '')) {
          symbolsToHeal.add(formatFullStockCode(shortCode, t.stockId || t.stockCode));
        }
      }
    }
  }

  if (symbolsToHeal.size === 0) return false;

  const batchRes = await fetchTencentQuotesBatch([...symbolsToHeal]);
  let mutated = false;

  for (const jinNang of jinNangList) {
    const jnId = String(jinNang.id);
    const jnCache = cache[jnId];
    if (!jnCache) continue;

    for (const pos of (jnCache.positions || [])) {
      const shortCode = normalizeStockCode(pos.stockId || pos.stockCode);
      if (!shortCode) continue;
      const fullCode = formatFullStockCode(shortCode, pos.stockId || pos.stockCode);
      let quote = batchRes.quotes[fullCode];
      if (!quote && (!pos.stockName || pos.stockName === '未知')) {
        quote = await resolveStockFallback(shortCode, fullCode);
      }
      const meta = stockInfoCache[shortCode];
      const nextCode = quote?.code || meta?.code || fullCode;
      const nextName = (pos.stockName && pos.stockName !== '未知') ? pos.stockName : (quote?.name || meta?.name || '未知');

      if (pos.stockCode !== nextCode) {
        pos.stockCode = nextCode;
        mutated = true;
      }
      if (pos.stockName !== nextName) {
        pos.stockName = nextName;
        mutated = true;
      }
      if (!pos.industry && meta?.ind_name) {
        pos.industry = meta.ind_name;
        mutated = true;
      }
      if (!pos.isCleared && !pos.currentPrice && quote?.currentPrice > 0 && pos.gainLoss && pos.gainLoss !== '0' && pos.gainLoss !== '0%') {
        pos.currentPrice = quote.currentPrice;
        pos.costBasis = calculateCostBasis(quote.currentPrice, pos.gainLoss);
        if (pos.costBasis) {
          await updateCostBasis(jnId, nextCode, pos.costBasis);
        }
        mutated = true;
      }
    }

    for (const list of [jnCache.trades || [], jnCache.recentTrades || []]) {
      for (const t of list) {
        const shortCode = normalizeStockCode(t.stockId || t.stockCode);
        if (!shortCode) continue;
        const fullCode = formatFullStockCode(shortCode, t.stockId || t.stockCode);
        if (!stockInfoCache[shortCode]?.name) {
          await resolveStockFallback(shortCode, fullCode);
        }
        const meta = stockInfoCache[shortCode];
        const nextCode = meta?.code || fullCode;
        const nextName = (t.stockName && t.stockName !== '未知') ? t.stockName : (meta?.name || '未知');

        if (t.stockCode !== nextCode) {
          t.stockCode = nextCode;
          mutated = true;
        }
        if (t.stockName !== nextName) {
          t.stockName = nextName;
          mutated = true;
        }
        if (!t.industry && meta?.ind_name) {
          t.industry = meta.ind_name;
          mutated = true;
        }
      }
    }
  }

  if (mutated) {
    await persistStockMetaCache();
    await chrome.storage.local.set({ jinNangCache: cache });
  }
  return mutated;
}

async function getAllData() {
  const data = await chrome.storage.local.get(['settings', 'jinNangList', 'jinNangCache', 'serverHealth']);
  const jinNangList = data.jinNangList || [];
  const cache = data.jinNangCache || {};
  await healCachedDataIfNeeded(cache, jinNangList);

  const positions = {};
  const todayTrades = {};
  const recentTrades = {};
  const summaries = {};
  
  for (const jinNang of jinNangList) {
    const jnId = String(jinNang.id);
    const jinNangCache = cache[jnId];
    if (jinNangCache) {
      positions[jnId] = jinNangCache.positions || [];
      todayTrades[jnId] = jinNangCache.trades || [];
      recentTrades[jnId] = jinNangCache.recentTrades || [];
      summaries[jnId] = jinNangCache.summary || null;
    }
  }
  
  return {
    settings: data.settings || { enabled: true, pollInterval: 1 },
    jinNangList,
    positions,
    todayTrades,
    recentTrades,
    summaries,
    serverHealth: data.serverHealth || null,
    refreshing: refreshQueue.currentJinNangId,
    queueLength: refreshQueue.queue.length,
  };
}

async function updateSettings(newSettings) {
  const data = await chrome.storage.local.get(['settings']);
  const settings = { ...data.settings, ...newSettings };
  await chrome.storage.local.set({ settings });
  if (newSettings.pollInterval !== undefined) await setupAlarm();
}

async function addJinNang(jinNangId) {
  const data = await chrome.storage.local.get(['jinNangList']);
  const list = data.jinNangList || [];
  if (list.some(jn => jn.id === jinNangId)) return { success: false, error: '该锦囊已在监控列表中' };
  list.push({ id: jinNangId, name: '锦囊 ' + jinNangId });
  await chrome.storage.local.set({ jinNangList: list });
  
  // 立即通知UI更新（显示新卡片）
  notifyDataUpdated();
  
  // 自动刷新新添加的锦囊
  addToRefreshQueue(jinNangId);
  
  return { success: true };
}

async function removeJinNang(jinNangId) {
  const data = await chrome.storage.local.get(['jinNangList', 'jinNangCache']);
  const list = (data.jinNangList || []).filter(jn => jn.id !== jinNangId);
  const cache = data.jinNangCache || {};
  delete cache[jinNangId];
  await chrome.storage.local.set({ jinNangList: list, jinNangCache: cache });
  
  // 通知UI更新
  notifyDataUpdated();
}

async function openStockPage(stockCode) {
  if (!stockCode) return;
  const fullCode = /^(SH|SZ|BJ)\d{6}$/i.test(stockCode)
    ? stockCode.toUpperCase()
    : formatFullStockCode(stockCode, stockCode);
  if (!fullCode) return;
  await chrome.tabs.create({ url: CONFIG.XUEQIU_STOCK_URL + fullCode, active: true });
}

// ============================================
// 工具函数
// ============================================

function normalizeStockCode(stockId) {
  if (stockId === null || stockId === undefined) return '';
  const digits = String(stockId).trim().replace(/^[A-Za-z]+/, '');
  if (!digits) return '';
  return digits.length > 6 ? digits.slice(-6) : digits.padStart(6, '0');
}

function inferMarketPrefix(stockCode, stockId = null, market = null) {
  if (stockId !== null && stockId !== undefined) {
    const prefixMatch = String(stockId).trim().match(/^(SH|SZ|BJ)/i);
    if (prefixMatch) return prefixMatch[1].toUpperCase();
  }

  if (market === 2 || market === '2') return 'SH';
  if (market === 1 || market === '1') return 'SZ';
  if (market === 3 || market === '3') return 'BJ';

  if (stockId !== null && stockId !== undefined) {
    const rawDigits = String(stockId).trim();
    if (/^1\d{6}$/.test(rawDigits)) return 'SZ';
  }

  const code = normalizeStockCode(stockCode || stockId);
  if (/^(60|68|50|51|52|56|58|110|111|113|118|900)/.test(code)) return 'SH';
  if (/^(00|30|12|15|16|18|200)/.test(code)) return 'SZ';
  if (/^(43|83|87|88|92)/.test(code)) return 'BJ';

  return 'SH';
}

function formatFullStockCode(stockCode, stockId = null, market = null) {
  const code = normalizeStockCode(stockCode || stockId);
  if (!code) return '';
  return inferMarketPrefix(code, stockId, market) + code;
}

function getTodayStartTimestamp() {
  const today = new Date();
  today.setHours(0, 0, 0, 0);
  return today.getTime();
}

function formatTime(date) {
  if (!(date instanceof Date) || isNaN(date)) return '--:--';
  return date.toLocaleTimeString('zh-CN', { month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit' });
}
