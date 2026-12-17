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
  DEFAULT_THEME: 'blue',
  TAB_GROUP_NAME: '有看投锦囊刷新ing',
  TAB_GROUP_PREFIX: '有看投·',
  TAB_GROUP_COLOR: 'blue',
  PAGE_LOAD_TIMEOUT: 15000,
  DATA_WAIT_TIMEOUT: 8000,
  QUOTE_TIMEOUT: 5000,
  MAX_STOCK_META_ENTRIES: 500,
  MAX_RECENT_TRADES: 100,
  MAX_NOTIFIED_TRADE_IDS: 120,
  MAX_COST_BASIS_PER_JINNANG: 100,
  HEAL_RETRY_COOLDOWN_MS: 60000,
};

const ALARM_NAME = 'youkantou-poll';
const stockInfoCache = {};
let stockMetaLoaded = false;
let stockMetaLoadPromise = null;
let stockMetaDirty = false;
let initPromise = null;
let lastQuoteWarning = null;
const healAttemptAt = new Map();
let isHealingInFlight = false;

// ============================================
// 全局存储互斥锁 - 杜绝并发 Read-Modify-Write 覆盖与脏写
// ============================================

let storageLockChain = Promise.resolve();
function withStorageLock(task) {
  const next = storageLockChain.then(() => task());
  storageLockChain = next.catch((err) => {
    console.error('[StorageLock] 事务执行异常:', err);
  });
  return next;
}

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
  forcedIds: new Set(),
  isProcessing: false,
  currentJinNangId: null,
};

function addToRefreshQueue(jinNangIds, { force = false } = {}) {
  if (!force && !isWithinTradingHours()) {
    console.log('[Queue] 当前处于周末或非交易时段，跳过自动入队刷新');
    return;
  }

  const ids = (Array.isArray(jinNangIds) ? jinNangIds : [jinNangIds])
    .filter(id => id !== null && id !== undefined && String(id).trim() !== '')
    .map(id => String(id).trim());
  const inQueueSet = new Set(refreshQueue.queue.map(String));
  const currentId = refreshQueue.currentJinNangId ? String(refreshQueue.currentJinNangId) : null;

  for (const id of ids) {
    if (force) {
      refreshQueue.forcedIds.add(id);
    }
    if (!inQueueSet.has(id) && id !== currentId) {
      refreshQueue.queue.push(id);
      inQueueSet.add(id);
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
  try {
    while (refreshQueue.queue.length > 0) {
      const jinNangId = String(refreshQueue.queue.shift());
      const isForced = refreshQueue.forcedIds.has(jinNangId);
      refreshQueue.forcedIds.delete(jinNangId);

      if (!isForced && !isWithinTradingHours()) {
        console.log('[Queue] 已进入非交易时段，终止剩余自动刷新任务:', jinNangId);
        continue;
      }

      // 每次迭代实时读取最新 jinNangList，防止排队期间锦囊被删除或改名
      const storageData = await chrome.storage.local.get(['jinNangList']);
      const jinNangList = storageData.jinNangList || [];
      const jinNang = jinNangList.find(jn => String(jn.id) === jinNangId);
      if (!jinNang) {
        console.log('[Queue] 锦囊已被移除，跳过刷新:', jinNangId);
        continue;
      }

      refreshQueue.currentJinNangId = jinNangId;
      const jinNangName = jinNang.name || `锦囊 ${jinNangId}`;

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
  } finally {
    refreshQueue.isProcessing = false;
    refreshQueue.currentJinNangId = null;
    notifyRefreshStatus(null, false);
  }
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
    await waitForData(jinNangId, tab.id);
    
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
    let settled = false;
    let settleTimer = null;

    const cleanup = () => {
      if (settled) return;
      settled = true;
      clearTimeout(timeout);
      if (settleTimer) clearTimeout(settleTimer);
      chrome.tabs.onUpdated.removeListener(onUpdated);
      if (chrome.tabs.onRemoved) {
        chrome.tabs.onRemoved.removeListener(onRemoved);
      }
      resolve();
    };

    const timeout = setTimeout(cleanup, CONFIG.PAGE_LOAD_TIMEOUT);

    const onUpdated = (updatedTabId, changeInfo) => {
      if (updatedTabId === tabId && changeInfo.status === 'complete') {
        if (!settleTimer) {
          settleTimer = setTimeout(cleanup, 800);
        }
      }
    };

    const onRemoved = (removedTabId) => {
      if (removedTabId === tabId) {
        cleanup();
      }
    };

    chrome.tabs.onUpdated.addListener(onUpdated);
    if (chrome.tabs.onRemoved) {
      chrome.tabs.onRemoved.addListener(onRemoved);
    }

    // 检查是否已在注册监听前完成加载
    chrome.tabs.get(tabId).then((tabInfo) => {
      if (tabInfo?.status === 'complete' && !settleTimer) {
        settleTimer = setTimeout(cleanup, 800);
      }
    }).catch(() => cleanup());
  });
}

function waitForData(jinNangId, tabId = null) {
  return new Promise((resolve) => {
    const startTime = Date.now();
    const jnKey = String(jinNangId);
    let finished = false;

    const finish = () => {
      if (finished) return;
      finished = true;
      clearTimeout(timeout);
      clearInterval(interval);
      if (tabId !== null && chrome.tabs.onRemoved) {
        chrome.tabs.onRemoved.removeListener(onRemoved);
      }
      resolve();
    };

    const onRemoved = (removedTabId) => {
      if (removedTabId === tabId) finish();
    };

    if (tabId !== null && chrome.tabs.onRemoved) {
      chrome.tabs.onRemoved.addListener(onRemoved);
    }

    const timeout = setTimeout(finish, CONFIG.DATA_WAIT_TIMEOUT);

    const checkData = async () => {
      const data = await chrome.storage.local.get(['jinNangCache']);
      const entry = data.jinNangCache?.[jnKey];
      if (!entry || !(entry.fetchedAt > startTime)) return false;

      const arrivedTimes = [
        entry.positionsFetchedAt,
        entry.tradesFetchedAt,
        entry.summaryFetchedAt,
      ].filter(ts => ts > startTime);

      const hasAllThree = arrivedTimes.length === 3;
      const firstArrivedAt = arrivedTimes.length > 0 ? Math.min(...arrivedTimes) : Infinity;

      if (hasAllThree || Date.now() - firstArrivedAt >= 2500) {
        finish();
        return true;
      }
      return false;
    };

    const interval = setInterval(() => {
      checkData().catch(() => {});
    }, 400);
  });
}

// ============================================
// Tab Group 管理
// ============================================

let cachedTabGroupId = null;

function formatTabGroupTitle(jinNangName) {
  return jinNangName ? `${CONFIG.TAB_GROUP_PREFIX}${jinNangName}` : CONFIG.TAB_GROUP_NAME;
}

function hasExtensionGroupTitle(title) {
  if (typeof title !== 'string') return false;
  return title === CONFIG.TAB_GROUP_NAME || title.startsWith(CONFIG.TAB_GROUP_PREFIX);
}

async function getSavedTabGroupId() {
  if (cachedTabGroupId !== null) return cachedTabGroupId;
  try {
    if (chrome.storage.session) {
      const data = await chrome.storage.session.get(['managedTabGroupId']);
      if (typeof data.managedTabGroupId === 'number') {
        cachedTabGroupId = data.managedTabGroupId;
      }
    }
  } catch (e) {}
  return cachedTabGroupId;
}

async function saveTabGroupId(groupId) {
  cachedTabGroupId = groupId;
  try {
    if (chrome.storage.session) {
      if (groupId === null) {
        await chrome.storage.session.remove('managedTabGroupId');
      } else {
        await chrome.storage.session.set({ managedTabGroupId: groupId });
      }
    }
  } catch (e) {}
}

async function isSafeExtensionTabGroup(group, currentTabId) {
  if (!group || typeof group.id !== 'number') return false;
  try {
    const tabsInGroup = await chrome.tabs.query({ groupId: group.id });
    return tabsInGroup.every(t =>
      t.id === currentTabId ||
      !t.url ||
      t.url === 'about:blank' ||
      t.url.startsWith(CONFIG.YOUKANTOU_URL)
    );
  } catch (e) {
    return false;
  }
}

async function addTabToGroup(tabId, jinNangName) {
  try {
    const tab = await chrome.tabs.get(tabId);
    const groupTitle = formatTabGroupTitle(jinNangName);
    const savedGroupId = await getSavedTabGroupId();

    // 1. 优先尝试复用已记录且归属本扩展的 groupId
    if (savedGroupId !== null) {
      try {
        const groupInfo = await chrome.tabGroups.get(savedGroupId);
        if (groupInfo.windowId === tab.windowId && await isSafeExtensionTabGroup(groupInfo, tabId)) {
          await chrome.tabs.group({ tabIds: tabId, groupId: savedGroupId });
          await chrome.tabGroups.update(savedGroupId, {
            title: groupTitle,
            color: CONFIG.TAB_GROUP_COLOR,
          });
          console.log('[TabGroup] 复用已记录的专属组ID:', savedGroupId);
          return;
        }
      } catch (e) {
        // 已记录的组已关闭或不存在
      }
      await saveTabGroupId(null);
    }

    // 2. 按专属标题前缀 + 组内Tab域名双重校验查找扩展自建组，绝不误用用户自建同色标签组
    const allGroups = await chrome.tabGroups.query({ windowId: tab.windowId });
    let matchedGroup = null;
    for (const candidate of allGroups) {
      if (hasExtensionGroupTitle(candidate.title) && await isSafeExtensionTabGroup(candidate, tabId)) {
        matchedGroup = candidate;
        break;
      }
    }

    if (matchedGroup) {
      await chrome.tabs.group({ tabIds: tabId, groupId: matchedGroup.id });
      await chrome.tabGroups.update(matchedGroup.id, {
        title: groupTitle,
        color: CONFIG.TAB_GROUP_COLOR,
      });
      await saveTabGroupId(matchedGroup.id);
      console.log('[TabGroup] 加入现有专属组:', matchedGroup.id);
    } else {
      const newGroupId = await chrome.tabs.group({ tabIds: tabId });
      await chrome.tabGroups.update(newGroupId, {
        title: groupTitle,
        color: CONFIG.TAB_GROUP_COLOR,
        collapsed: true,
      });
      await saveTabGroupId(newGroupId);
      console.log('[TabGroup] 创建新专属组:', newGroupId);
    }
  } catch (e) {
    console.error('[TabGroup] 添加Tab到组失败:', e);
  }
}

// ============================================
// 初始化与 MV3 Service Worker 唤醒自检
// ============================================

async function ensureInitialized({ resetAlarm = false } = {}) {
  if (!initPromise) {
    initPromise = (async () => {
      await initializeStorage();
      await loadThemeColor();
      await ensureStockMetaLoaded();
      if (chrome.alarms?.get) {
        const existingAlarm = await chrome.alarms.get(ALARM_NAME);
        if (!existingAlarm) {
          await setupAlarm();
        }
      }
    })().catch((e) => {
      initPromise = null;
      console.error('[Init] Service Worker 初始化失败:', e);
    });
  }
  await initPromise;
  if (resetAlarm) {
    await setupAlarm();
  }
}

chrome.runtime.onInstalled.addListener(async () => {
  console.log('有看投锦囊监控已安装');
  createContextMenus();
  await ensureInitialized({ resetAlarm: true });
  // 遵循周末及非交易时段不自动刷新的规则
  await triggerFullRefresh({ force: false });
});

chrome.runtime.onStartup.addListener(async () => {
  console.log('有看投锦囊监控已启动');
  await ensureInitialized({ resetAlarm: true });
});

// 加载保存的主题颜色
async function loadThemeColor() {
  const data = await chrome.storage.local.get(['theme']);
  const theme = data.theme || CONFIG.DEFAULT_THEME;
  const tabGroupColorMap = {
    'purple': 'purple',
    'blue': 'blue',
    'teal': 'cyan',
    'green': 'green',
    'orange': 'orange',
  };
  CONFIG.TAB_GROUP_COLOR = tabGroupColorMap[theme] || 'blue';
}

chrome.action.onClicked.addListener((tab) => {
  chrome.sidePanel.open({ windowId: tab.windowId });
});

function createContextMenus() {
  const registerItems = () => {
    chrome.contextMenus.create({ id: 'openSidePanel', title: '打开锦囊监控', contexts: ['action'] });
    chrome.contextMenus.create({ id: 'forceRefresh', title: '立即刷新数据', contexts: ['action'] });
  };
  if (chrome.contextMenus.removeAll) {
    chrome.contextMenus.removeAll(() => registerItems());
  } else {
    registerItems();
  }
}

chrome.contextMenus.onClicked.addListener(async (info, tab) => {
  if (info.menuItemId === 'openSidePanel') {
    chrome.sidePanel.open({ windowId: tab.windowId });
  } else if (info.menuItemId === 'forceRefresh') {
    await triggerFullRefresh({ force: true });
  }
});

async function initializeStorage() {
  return withStorageLock(async () => {
    const data = await chrome.storage.local.get([
      'settings',
      'jinNangList',
      'jinNangCache',
      'costBasisCache',
      'lastCheckTime',
    ]);
    const patch = {};

    if (!data.settings || typeof data.settings !== 'object') {
      patch.settings = { enabled: true, pollInterval: CONFIG.DEFAULT_POLL_INTERVAL };
    }
    const rawList = Array.isArray(data.jinNangList) ? data.jinNangList : null;
    // 区分“首次未初始化 (undefined/null)”与“用户主动删空 ([])”
    const normalizedList = rawList === null
      ? CONFIG.DEFAULT_JINNANG.map(jn => ({ id: String(jn.id), name: jn.name }))
      : deduplicateJinNangList(rawList);

    if (!rawList || JSON.stringify(rawList) !== JSON.stringify(normalizedList)) {
      patch.jinNangList = normalizedList;
    }

    const validIds = new Set(normalizedList.map(jn => String(jn.id)));
    const rawCache = (data.jinNangCache && typeof data.jinNangCache === 'object') ? data.jinNangCache : null;
    if (!rawCache) {
      patch.jinNangCache = {};
    } else {
      let cachePruned = false;
      const cleanedCache = { ...rawCache };
      for (const key of Object.keys(cleanedCache)) {
        if (!validIds.has(String(key))) {
          delete cleanedCache[key];
          cachePruned = true;
        }
      }
      if (cachePruned) patch.jinNangCache = cleanedCache;
    }

    if (data.costBasisCache && typeof data.costBasisCache === 'object') {
      const cleanedCost = pruneCostBasisCache(data.costBasisCache, validIds);
      if (cleanedCost.mutated) {
        patch.costBasisCache = cleanedCost.cache;
      }
    }

    if (Object.keys(patch).length > 0) {
      await chrome.storage.local.set(patch);
    }
    if (data.lastCheckTime) {
      await chrome.storage.local.remove('lastCheckTime');
      console.log('[初始化] 已清理旧的全局 lastCheckTime');
    }
  });
}

function deduplicateJinNangList(list) {
  const seen = new Set();
  const out = [];
  for (const item of list) {
    if (!item || item.id === undefined || item.id === null) continue;
    const id = String(item.id).trim();
    if (!id || seen.has(id)) continue;
    seen.add(id);
    out.push({ id, name: item.name || `锦囊 ${id}` });
  }
  return out;
}

function pruneCostBasisCache(rawCostCache, validJinNangIds = null) {
  const nextCache = {};
  let mutated = false;

  for (const [jnId, stocks] of Object.entries(rawCostCache || {})) {
    if (validJinNangIds && !validJinNangIds.has(String(jnId))) {
      mutated = true;
      continue;
    }
    if (!stocks || typeof stocks !== 'object') {
      mutated = true;
      continue;
    }
    const entries = Object.entries(stocks).filter(([, v]) => v && Number.isFinite(v.costBasis) && v.costBasis > 0);
    if (entries.length !== Object.keys(stocks).length) {
      mutated = true;
    }
    if (entries.length > CONFIG.MAX_COST_BASIS_PER_JINNANG) {
      entries.sort((a, b) => (b[1].updatedAt || 0) - (a[1].updatedAt || 0));
      entries.length = CONFIG.MAX_COST_BASIS_PER_JINNANG;
      mutated = true;
    }
    nextCache[jnId] = Object.fromEntries(entries);
  }

  return { cache: nextCache, mutated };
}

async function setupAlarm() {
  const data = await chrome.storage.local.get(['settings']);
  const rawInterval = Number(data.settings?.pollInterval);
  const interval = Number.isFinite(rawInterval) && rawInterval > 0 ? rawInterval : CONFIG.DEFAULT_POLL_INTERVAL;
  await chrome.alarms.clear(ALARM_NAME);
  chrome.alarms.create(ALARM_NAME, { periodInMinutes: Math.max(interval, CONFIG.MIN_ALARM_INTERVAL) });
  console.log('已设置轮询间隔: ' + interval + ' 分钟');
}

chrome.alarms.onAlarm.addListener(async (alarm) => {
  if (alarm.name === ALARM_NAME) {
    await ensureInitialized();
    if (refreshQueue.isProcessing || refreshQueue.queue.length > 0) {
      console.log('[Alarm] 队列未清空，跳过本次刷新周期');
      return;
    }
    await triggerFullRefresh();
  }
});

// ============================================
// 交易时间检查 (北京时间 周一至周五 09:15-11:32, 12:58-15:05)
// ============================================

function getTradingSessionStatus(nowMs = Date.now()) {
  // 按北京时间 (UTC+8) 计算星期与时分，不受运行环境本地时区/夏令时影响
  const beijingDate = new Date(nowMs + 8 * 3600 * 1000);
  const day = beijingDate.getUTCDay(); // 0 = 周日, 6 = 周六
  const hours = beijingDate.getUTCHours();
  const minutes = beijingDate.getUTCMinutes();
  const timeStr = `${hours}:${minutes.toString().padStart(2, '0')}`;

  if (day === 0 || day === 6) {
    const dayLabel = day === 0 ? '周日' : '周六';
    return { isTrading: false, reason: 'weekend', label: '周末休市', detail: `${dayLabel} ${timeStr}` };
  }

  const currentMinutes = hours * 60 + minutes;
  const morningStart = 9 * 60 + 15;   // 09:15 (含集合竞价)
  const morningEnd = 11 * 60 + 32;    // 11:32 (含收盘缓冲)
  const afternoonStart = 12 * 60 + 58; // 12:58 (午盘开盘前预热)
  const afternoonEnd = 15 * 60 + 5;   // 15:05 (含收盘结算缓冲)

  const inMorning = currentMinutes >= morningStart && currentMinutes <= morningEnd;
  const inAfternoon = currentMinutes >= afternoonStart && currentMinutes <= afternoonEnd;

  if (inMorning || inAfternoon) {
    return { isTrading: true, reason: 'trading', label: '交易时段', detail: timeStr };
  }

  if (currentMinutes > morningEnd && currentMinutes < afternoonStart) {
    return { isTrading: false, reason: 'lunch', label: '午间休市', detail: timeStr };
  }

  return { isTrading: false, reason: 'off_hours', label: '休市待命', detail: timeStr };
}

function isWithinTradingHours(nowMs = Date.now()) {
  const status = getTradingSessionStatus(nowMs);
  console.log(`[时间检查] 北京时间 ${status.detail} (${status.label}), 允许自动刷新: ${status.isTrading ? '是' : '否'}`);
  return status.isTrading;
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

  // 非手动强制刷新时，严格拦截周末与非交易时段
  if (!force && !isWithinTradingHours()) {
    console.log('[刷新] 当前处于周末或非交易时段，跳过自动刷新');
    return;
  }

  addToRefreshQueue(jinNangList.map(jn => jn.id), { force });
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
  if (typeof val !== 'string') return false;
  const trimmed = val.trim();
  if (!trimmed || trimmed === '未知') return false;
  // 拦截 "***"、"60****" 等脱敏占位符，同时保留合法的 "*STxxx" 股票简称
  if (/^\*+$/.test(trimmed) || /\*{2,}/.test(trimmed)) return false;
  return true;
}

function parsePercentValue(val) {
  if (val === null || val === undefined) return null;
  const raw = String(val).trim();
  if (!raw || /^\*+$/.test(raw) || /\*{2,}/.test(raw)) return null;
  const cleaned = raw.replace('%', '').trim();
  if (!cleaned) return null;
  const num = Number(cleaned);
  return Number.isFinite(num) ? num : null;
}

function isThreeDecimalSecurity(stockCode, secType = '', priceHint = null) {
  const upperType = String(secType || '').toUpperCase();
  if (upperType === 'ETF' || upperType === 'JJ' || upperType === 'LOF' || upperType === 'REITS') {
    return true;
  }
  const shortCode = normalizeStockCode(stockCode);
  const prefix = inferMarketPrefix(shortCode, stockCode);
  if (prefix === 'SH' && /^(50|51|52|56|58)/.test(shortCode)) return true;
  if (prefix === 'SZ' && /^(15|16|18)/.test(shortCode)) return true;
  if (priceHint !== null && priceHint !== undefined) {
    const dec = (String(priceHint).trim().split('.')[1] || '').replace(/0+$/, '');
    if (dec.length >= 3) return true;
  }
  return false;
}

function findCurrentHoldingCycle(shortCode, allTrades) {
  if (!shortCode || !Array.isArray(allTrades) || allTrades.length === 0) {
    return { openTrade: null, hasSubsequentAdjustments: false };
  }

  const matched = allTrades
    .filter(t => normalizeStockCode(t.stockCode || t.stockId) === shortCode)
    .sort((a, b) => (b.tradeTime || 0) - (a.tradeTime || 0));

  let hasSubsequentAdjustments = false;
  for (const trade of matched) {
    if (trade.tradeCategory === 'close') {
      break;
    }
    if (trade.tradeCategory === 'open') {
      return { openTrade: trade, hasSubsequentAdjustments };
    }
    if (trade.tradeCategory === 'add' || trade.tradeCategory === 'reduce') {
      hasSubsequentAdjustments = true;
    }
  }

  return { openTrade: null, hasSubsequentAdjustments };
}

function reconcilePositionsWithTrades(positions, allTrades, jnCostCache = {}) {
  if (!Array.isArray(positions) || positions.length === 0) return false;
  const todayStart = getTodayStartTimestamp();
  let costCacheMutated = false;

  for (const pos of positions) {
    const shortCode = normalizeStockCode(pos.stockCode || pos.stockId);
    if (!shortCode || pos.isCleared) {
      pos.openedAt = null;
      pos.isOpenedToday = false;
      continue;
    }

    const { openTrade, hasSubsequentAdjustments } = findCurrentHoldingCycle(shortCode, allTrades);
    pos.openedAt = openTrade?.tradeTime || null;
    pos.isOpenedToday = Boolean(openTrade && openTrade.tradeTime >= todayStart);

    // 仅当未获取到明文成本、且涨跌幅为 0%（刚建仓尚未跳点）或缺失反推成本时，才使用建仓委托价兜底；
    // 避免委托价与实际成交均价/跨快照现价存在偏差时，出现“现价 > 成本 但收益率为负”的矛盾
    const parsedGain = parsePercentValue(pos.gainLoss);
    const shouldUseOpenPrice = !pos.hasExactCostBasis &&
      pos.isOpenedToday &&
      !hasSubsequentAdjustments &&
      (!pos.costBasis || parsedGain === null || parsedGain === 0);

    if (shouldUseOpenPrice) {
      const openPrice = parseFloat(openTrade?.price);
      if (Number.isFinite(openPrice) && openPrice > 0) {
        pos.costBasis = openPrice;
        if (pos.stockCode) {
          jnCostCache[pos.stockCode] = { costBasis: openPrice, updatedAt: Date.now() };
          costCacheMutated = true;
        }
      }
    }
  }

  return costCacheMutated;
}

function upsertStockMeta(shortCode, fields) {
  if (!shortCode || !fields) return;
  const prev = stockInfoCache[shortCode] || {};
  const nextCode = fields.code || prev.code || '';
  const nextName = isUnmaskedValue(fields.name) ? fields.name.trim() : (prev.name || '');
  const nextInd = isUnmaskedValue(fields.ind_name) ? fields.ind_name.trim() : (prev.ind_name || '');
  const nextSecType = fields.secType || prev.secType || '';

  if (!nextName && !nextInd && !nextCode) return;

  const changed =
    prev.code !== nextCode ||
    prev.name !== nextName ||
    prev.ind_name !== nextInd ||
    prev.secType !== nextSecType;

  stockInfoCache[shortCode] = {
    code: nextCode,
    name: nextName,
    ind_name: nextInd,
    secType: nextSecType,
    updatedAt: Date.now(),
  };

  if (changed && nextName) {
    stockMetaDirty = true;
  }
}

function mergeRecentTrades(existingTrades = [], incomingTrades = []) {
  const byId = new Map();
  // 新抓取的记录优先（可能补齐了股票名/行业），同时保留更早的历史记录防翻页丢失
  for (const t of [...(incomingTrades || []), ...(existingTrades || [])]) {
    if (!t || !t.id) continue;
    const prev = byId.get(t.id);
    if (!prev) {
      byId.set(t.id, t);
    } else {
      byId.set(t.id, {
        ...prev,
        ...t,
        stockName: isUnmaskedValue(t.stockName) ? t.stockName : (prev.stockName || t.stockName),
        industry: t.industry || prev.industry || '',
      });
    }
  }
  return [...byId.values()]
    .sort((a, b) => (b.tradeTime || 0) - (a.tradeTime || 0))
    .slice(0, CONFIG.MAX_RECENT_TRADES);
}

async function parseRepoList(data) {
  if (!data || !data.detail || !data.detail.items) {
    return { positions: [], costUpdates: {}, hadQuoteFailure: false };
  }
  await ensureStockMetaLoaded();

  const positions = [];
  const costUpdates = {};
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
      upsertStockMeta(shortCode, {
        code: fullCode,
        name: unmaskedName,
        ind_name: industryName,
      });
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
    const secuScale = Number(item.secuScale) || 0;
    const isCleared = secuScale === 0;
    const rawGainLoss = typeof item.gainLossScale === 'string' ? item.gainLossScale.trim() : '';
    const parsedGainLoss = parsePercentValue(rawGainLoss);
    const gainLossScale = parsedGainLoss !== null ? rawGainLoss : (rawGainLoss || '0%');

    let costBasis = null;
    let currentPrice = null;
    let hasExactCostBasis = false;

    if (!isCleared) {
      const yktPrice = (isUnmaskedValue(item.newPriceStr) && parseFloat(item.newPriceStr) > 0)
        ? parseFloat(item.newPriceStr)
        : null;

      if (yktPrice) {
        currentPrice = yktPrice;
      } else if (quote?.currentPrice > 0) {
        currentPrice = quote.currentPrice;
      } else {
        currentPrice = await fetchStockPrice(finalStockCode);
      }

      if (isUnmaskedValue(item.dilucostPriceStr) && parseFloat(item.dilucostPriceStr) > 0) {
        costBasis = parseFloat(item.dilucostPriceStr);
        hasExactCostBasis = true;
      } else if (parsedGainLoss !== null && (yktPrice || currentPrice)) {
        const refPrice = yktPrice || currentPrice;
        costBasis = calculateCostBasis(refPrice, rawGainLoss, {
          stockCode: finalStockCode,
          secType: quote?.secType || cachedInfo?.secType,
          priceHint: yktPrice ? item.newPriceStr : currentPrice,
        });
      }

      if (costBasis) {
        costUpdates[finalStockCode] = { costBasis, updatedAt: Date.now() };
      } else if (!currentPrice) {
        hadQuoteFailure = true;
      }
    }

    positions.push({
      stockId: item.stockId,
      stockCode: finalStockCode,
      stockName: stockName,
      industry: industry,
      weight: secuScale / 100,
      gainLoss: gainLossScale,
      totalGainLoss: totalGainLossYuan,
      currentPrice: currentPrice,
      costBasis: costBasis,
      hasExactCostBasis: hasExactCostBasis,
      isCleared: isCleared,
      openedAt: null,
      isOpenedToday: false,
    });
  }

  await persistStockMetaCache();
  return { positions, costUpdates, hadQuoteFailure };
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
      upsertStockMeta(shortCode, {
        code: fullCode,
        name: item.secuName.trim(),
      });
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
    const beforeScale = Number(item.beforeScale) || 0;
    const afterScale = Number(item.afterScale) || 0;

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
  if (!stockMetaLoadPromise) {
    stockMetaLoadPromise = (async () => {
      try {
        const data = await chrome.storage.local.get(['stockMetaCache']);
        const saved = data.stockMetaCache || {};
        for (const [key, val] of Object.entries(saved)) {
          if (val && isUnmaskedValue(val.name)) {
            stockInfoCache[key] = {
              code: val.code || '',
              name: val.name.trim(),
              ind_name: val.ind_name || '',
              secType: val.secType || '',
              updatedAt: val.updatedAt || 0,
              ...stockInfoCache[key],
            };
          }
        }
        stockMetaLoaded = true;
      } catch (e) {
        console.error('[StockMeta] 加载缓存失败:', e);
      } finally {
        stockMetaLoadPromise = null;
      }
    })();
  }
  await stockMetaLoadPromise;
}

async function persistStockMetaCache() {
  if (!stockMetaDirty) return;
  stockMetaDirty = false;
  return withStorageLock(async () => {
    try {
      const entries = Object.entries(stockInfoCache)
        .filter(([, val]) => val && isUnmaskedValue(val.name));
      if (entries.length > CONFIG.MAX_STOCK_META_ENTRIES) {
        entries.sort((a, b) => (b[1].updatedAt || 0) - (a[1].updatedAt || 0));
        entries.length = CONFIG.MAX_STOCK_META_ENTRIES;
      }
      const toSave = {};
      for (const [key, val] of entries) {
        toSave[key] = {
          code: val.code,
          name: val.name,
          ind_name: val.ind_name || '',
          secType: val.secType || '',
          updatedAt: val.updatedAt || Date.now(),
        };
      }
      await chrome.storage.local.set({ stockMetaCache: toSave });
    } catch (e) {
      stockMetaDirty = true;
      console.error('[StockMeta] 保存缓存失败:', e);
    }
  });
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

    upsertStockMeta(shortCode, {
      code: fullCode,
      name,
      secType,
    });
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
    upsertStockMeta(shortCode, {
      code: fullCode,
      name: hit.Name.trim(),
    });
    return stockInfoCache[shortCode] || null;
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
function calculateCostBasis(currentPrice, gainLossPercent, options = {}) {
  const price = typeof currentPrice === 'number' ? currentPrice : parseFloat(currentPrice);
  if (!Number.isFinite(price) || price <= 0) return null;
  const percent = parsePercentValue(gainLossPercent);
  if (percent === null || percent <= -100) return null;

  // 成本价 = 当前价格 / (1 + 收益率)，场内基金(ETF/LOF/REITs)使用3位小数，普通A股使用2位小数
  const rawCost = price / (1 + percent / 100);
  if (!Number.isFinite(rawCost) || rawCost <= 0) return null;

  const useThreeDecimals = isThreeDecimalSecurity(
    options.stockCode,
    options.secType,
    options.priceHint ?? currentPrice
  );
  const factor = useThreeDecimals ? 1000 : 100;
  return Math.round(rawCost * factor) / factor;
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
  await withStorageLock(() => chrome.storage.local.set({ serverHealth }));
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
    await ensureInitialized();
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
      case 'REORDER_JINNANG':
        sendResponse(await reorderJinNangList(message.orderedIds));
        break;
      case 'FORCE_REFRESH':
        await triggerFullRefresh({ force: true });
        sendResponse({ success: true });
        break;
      case 'REFRESH_SINGLE':
        addToRefreshQueue(message.jinNangId, { force: true });
        sendResponse({ success: true });
        break;
      case 'OPEN_STOCK_PAGE':
        await openStockPage(message.stockCode);
        sendResponse({ success: true });
        break;
      case 'CONTENT_SCRIPT_READY':
        sendResponse({ success: true });
        break;
      case 'API_DATA_INTERCEPTED':
        await enqueueInterceptedData(message.dataType, message.jinNangId, message.data);
        sendResponse({ success: true });
        break;
      case 'UPDATE_COLLAPSED_IDS':
        await updateCollapsedIds(message.collapsedIds);
        sendResponse({ success: true });
        break;
      case 'UPDATE_TAB_GROUP_COLOR':
        CONFIG.TAB_GROUP_COLOR = message.color || 'blue';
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

// 串行化处理拦截响应，网络拉取在存储锁外完成，落盘阶段通过全局存储锁原子提交
let interceptChain = Promise.resolve();
function enqueueInterceptedData(dataType, jinNangId, data) {
  interceptChain = interceptChain
    .then(() => handleInterceptedData(dataType, jinNangId, data))
    .catch((error) => console.error('[Intercept] 处理拦截数据失败:', error));
  return interceptChain;
}

async function handleInterceptedData(dataType, jinNangId, data) {
  if (!jinNangId || !data) return;
  const jnId = String(jinNangId).trim();
  if (!jnId) return;

  // 先快速校验是否在监控列表中，避免无关页面白跑行情请求
  const precheck = await chrome.storage.local.get(['jinNangList']);
  const preList = precheck.jinNangList || [];
  if (!preList.some(jn => String(jn.id) === jnId)) {
    return;
  }

  console.log('收到拦截数据:', dataType, jnId);

  // 第一阶段（无存储锁）：解析业务数据并拉取外部实时行情，不持有旧快照
  let parsedRepo = null;
  let parsedTrades = null;
  let parsedSummary = null;

  if (dataType === 'RepoList') {
    parsedRepo = await parseRepoList(data);
    lastQuoteWarning = parsedRepo.hadQuoteFailure ? '部分股票行情获取失败，请检查网络连接' : null;
  } else if (dataType === 'TradePage') {
    parsedTrades = await parseTradePage(data, jnId);
  } else if (dataType === 'Summary') {
    parsedSummary = parseSummary(data);
  } else {
    return;
  }

  // 第二阶段（全局存储锁内）：读取最新存储快照、合并校验并原子写入
  let pendingNotifications = [];
  let committed = false;

  await withStorageLock(async () => {
    const storageData = await chrome.storage.local.get(['jinNangList', 'jinNangCache', 'costBasisCache']);
    const jinNangList = storageData.jinNangList || [];
    const jinNang = jinNangList.find(jn => String(jn.id) === jnId);
    if (!jinNang) {
      console.log('[Intercept] 锦囊在解析期间已被删除，放弃写入:', jnId);
      return;
    }

    const cache = storageData.jinNangCache || {};
    const costBasisCache = storageData.costBasisCache || {};
    if (!costBasisCache[jnId]) costBasisCache[jnId] = {};

    if (!cache[jnId]) {
      cache[jnId] = {
        positions: [],
        trades: [],
        recentTrades: [],
        fetchedAt: 0,
        tradesInitialized: false,
        notifiedTradeIds: [],
      };
    }

    const entry = cache[jnId];
    const now = Date.now();
    const todayStart = getTodayStartTimestamp(now);
    const patch = { jinNangCache: cache };
    let costMutated = false;

    if (parsedRepo) {
      for (const [code, val] of Object.entries(parsedRepo.costUpdates)) {
        costBasisCache[jnId][code] = val;
        costMutated = true;
      }

      const positions = parsedRepo.positions.map((pos) => {
        if (pos.costBasis) return pos;
        const shortCode = normalizeStockCode(pos.stockCode || pos.stockId);
        const fallbackCost = costBasisCache[jnId]?.[pos.stockCode]?.costBasis
          || costBasisCache[jnId]?.[shortCode]?.costBasis
          || null;
        return fallbackCost ? { ...pos, costBasis: fallbackCost } : pos;
      });

      const knownTrades = entry.recentTrades?.length ? entry.recentTrades : (entry.trades || []);
      if (reconcilePositionsWithTrades(positions, knownTrades, costBasisCache[jnId])) {
        costMutated = true;
      }

      entry.positions = positions;
      entry.fetchedAt = now;
      entry.positionsFetchedAt = now;
      console.log('更新持仓数据:', jnId, positions.length, '只');
    } else if (parsedTrades) {
      const mergedRecent = mergeRecentTrades(entry.recentTrades || [], parsedTrades.recentTrades || []);
      const todayTrades = mergedRecent.filter(t => (t.tradeTime || 0) >= todayStart);

      entry.recentTrades = mergedRecent;
      entry.trades = todayTrades;
      entry.fetchedAt = now;
      entry.tradesFetchedAt = now;
      console.log('更新交易数据:', jnId, todayTrades.length, '笔今日,', mergedRecent.length, '笔历史');

      if (Array.isArray(entry.positions) && entry.positions.length > 0) {
        if (reconcilePositionsWithTrades(entry.positions, mergedRecent, costBasisCache[jnId])) {
          costMutated = true;
        }
      }

      if (parsedTrades.name && parsedTrades.name !== jinNang.name) {
        jinNang.name = parsedTrades.name;
        patch.jinNangList = jinNangList;
      }

      // 基于交易唯一ID去重通知（彻底解决本机与服务端时钟偏差导致漏报或重复弹窗问题）
      const notifiedList = Array.isArray(entry.notifiedTradeIds) ? [...entry.notifiedTradeIds] : [];
      const notifiedSet = new Set(notifiedList);

      if (!entry.tradesInitialized) {
        // 兼容旧版：若已有历史 lastCheckTime，则仅推送大于该水位的今日新交易；全新添加锦囊则将当前已有交易记为基线不轰炸通知
        const legacyCheckTime = typeof entry.lastCheckTime === 'number' ? entry.lastCheckTime : null;
        for (const t of todayTrades) {
          if (legacyCheckTime !== null && t.tradeTime > legacyCheckTime) {
            pendingNotifications.push({ trade: t, jinNang: { ...jinNang } });
          }
          if (!notifiedSet.has(t.id)) {
            notifiedSet.add(t.id);
            notifiedList.push(t.id);
          }
        }
        entry.tradesInitialized = true;
      } else {
        // 按时间正序推送尚未通知过的今日交易
        const chronologicalToday = [...todayTrades].sort((a, b) => (a.tradeTime || 0) - (b.tradeTime || 0));
        for (const t of chronologicalToday) {
          if (!notifiedSet.has(t.id)) {
            pendingNotifications.push({ trade: t, jinNang: { ...jinNang } });
            notifiedSet.add(t.id);
            notifiedList.push(t.id);
          }
        }
      }

      entry.notifiedTradeIds = notifiedList.slice(-CONFIG.MAX_NOTIFIED_TRADE_IDS);
      entry.lastCheckTime = now;
    } else if (parsedSummary) {
      entry.summary = parsedSummary;
      entry.fetchedAt = now;
      entry.summaryFetchedAt = now;
      console.log('更新账户概览:', jnId);
    }

    if (costMutated) {
      const validIds = new Set(jinNangList.map(item => String(item.id)));
      patch.costBasisCache = pruneCostBasisCache(costBasisCache, validIds).cache;
    }

    await chrome.storage.local.set(patch);
    committed = true;
  });

  if (!committed) return;

  for (const item of pendingNotifications) {
    await sendTradeNotification(item.trade, item.jinNang);
  }

  if (lastQuoteWarning) {
    await updateServerHealth({ ok: false, message: lastQuoteWarning });
  } else {
    await updateServerHealth({ ok: true });
  }

  notifyDataUpdated();
}

function collectSymbolsNeedingHeal(cache, jinNangList) {
  const now = Date.now();
  const inTrading = getTradingSessionStatus(now).isTrading;
  const symbols = new Set();

  for (const jinNang of jinNangList) {
    const jnCache = cache[String(jinNang.id)];
    if (!jnCache) continue;

    for (const pos of (jnCache.positions || [])) {
      const shortCode = normalizeStockCode(pos.stockId || pos.stockCode);
      if (!shortCode) continue;
      const needsName = !isUnmaskedValue(pos.stockName);
      const needsPrefix = !/^(SH|SZ|BJ)\d{6}$/i.test(pos.stockCode || '');
      // 非交易时段仅补齐缺失名称/市场前缀，不因价格缺失反复触发后台行情请求
      const needsPrice = inTrading && !pos.isCleared && !pos.currentPrice;
      if (needsName || needsPrefix || needsPrice) {
        const fullCode = formatFullStockCode(shortCode, pos.stockId || pos.stockCode);
        const lastTry = healAttemptAt.get(fullCode) || 0;
        if (now - lastTry >= CONFIG.HEAL_RETRY_COOLDOWN_MS) {
          symbols.add(fullCode);
        }
      }
    }

    for (const list of [jnCache.trades || [], jnCache.recentTrades || []]) {
      for (const t of list) {
        const shortCode = normalizeStockCode(t.stockId || t.stockCode);
        if (!shortCode) continue;
        if (!isUnmaskedValue(t.stockName) || !/^(SH|SZ|BJ)\d{6}$/i.test(t.stockCode || '')) {
          const fullCode = formatFullStockCode(shortCode, t.stockId || t.stockCode);
          const lastTry = healAttemptAt.get(fullCode) || 0;
          if (now - lastTry >= CONFIG.HEAL_RETRY_COOLDOWN_MS) {
            symbols.add(fullCode);
          }
        }
      }
    }
  }

  return [...symbols];
}

function scheduleBackgroundHeal(symbols) {
  if (isHealingInFlight || !symbols || symbols.length === 0) return;
  isHealingInFlight = true;

  const now = Date.now();
  if (healAttemptAt.size > CONFIG.MAX_STOCK_META_ENTRIES) {
    healAttemptAt.clear();
  }
  for (const sym of symbols) {
    healAttemptAt.set(sym, now);
  }

  (async () => {
    try {
      await ensureStockMetaLoaded();
      const batchRes = await fetchTencentQuotesBatch(symbols);
      for (const sym of symbols) {
        if (!batchRes.quotes[sym]) {
          const shortCode = normalizeStockCode(sym);
          if (shortCode && !stockInfoCache[shortCode]?.name) {
            await resolveStockFallback(shortCode, sym);
          }
        }
      }
      await persistStockMetaCache();

      let mutated = false;
      await withStorageLock(async () => {
        const data = await chrome.storage.local.get(['jinNangList', 'jinNangCache', 'costBasisCache']);
        const jinNangList = data.jinNangList || [];
        const cache = data.jinNangCache || {};
        const costBasisCache = data.costBasisCache || {};
        let costMutated = false;

        for (const jinNang of jinNangList) {
          const jnId = String(jinNang.id);
          const jnCache = cache[jnId];
          if (!jnCache) continue;

          for (const pos of (jnCache.positions || [])) {
            const shortCode = normalizeStockCode(pos.stockId || pos.stockCode);
            if (!shortCode) continue;
            const fullCode = formatFullStockCode(shortCode, pos.stockId || pos.stockCode);
            const quote = batchRes.quotes[fullCode];
            const meta = stockInfoCache[shortCode];
            const nextCode = quote?.code || meta?.code || fullCode;
            const nextName = isUnmaskedValue(pos.stockName) ? pos.stockName : (quote?.name || meta?.name || '未知');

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
            if (!pos.isCleared && !pos.currentPrice && quote?.currentPrice > 0) {
              pos.currentPrice = quote.currentPrice;
              if (!pos.costBasis && parsePercentValue(pos.gainLoss) !== null) {
                pos.costBasis = calculateCostBasis(quote.currentPrice, pos.gainLoss, {
                  stockCode: nextCode,
                  secType: quote?.secType || meta?.secType,
                  priceHint: quote.currentPrice,
                });
                if (pos.costBasis) {
                  if (!costBasisCache[jnId]) costBasisCache[jnId] = {};
                  costBasisCache[jnId][nextCode] = { costBasis: pos.costBasis, updatedAt: Date.now() };
                  costMutated = true;
                }
              }
              mutated = true;
            }
          }

          for (const list of [jnCache.trades || [], jnCache.recentTrades || []]) {
            for (const t of list) {
              const shortCode = normalizeStockCode(t.stockId || t.stockCode);
              if (!shortCode) continue;
              const fullCode = formatFullStockCode(shortCode, t.stockId || t.stockCode);
              const meta = stockInfoCache[shortCode];
              const nextCode = meta?.code || fullCode;
              const nextName = isUnmaskedValue(t.stockName) ? t.stockName : (meta?.name || '未知');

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
          const patch = { jinNangCache: cache };
          if (costMutated) {
            patch.costBasisCache = costBasisCache;
          }
          await chrome.storage.local.set(patch);
        }
      });

      if (mutated) {
        notifyDataUpdated();
      }
    } catch (e) {
      console.error('[Heal] 后台缓存自愈异常:', e);
    } finally {
      isHealingInFlight = false;
    }
  })();
}

async function getAllData() {
  const data = await chrome.storage.local.get([
    'settings',
    'theme',
    'jinNangList',
    'jinNangCache',
    'serverHealth',
    'collapsedJinNangIds',
  ]);
  const jinNangList = data.jinNangList || [];
  const cache = data.jinNangCache || {};

  // 立即返回本地快照保证侧边栏毫秒级首屏渲染；若存在残缺缓存则在后台异步自愈并推送更新
  const symbolsToHeal = collectSymbolsNeedingHeal(cache, jinNangList);
  if (symbolsToHeal.length > 0) {
    scheduleBackgroundHeal(symbolsToHeal);
  }

  const todayStart = getTodayStartTimestamp();
  const positions = {};
  const todayTrades = {};
  const recentTrades = {};
  const summaries = {};
  const fetchedAtMap = {};
  
  for (const jinNang of jinNangList) {
    const jnId = String(jinNang.id);
    const jinNangCache = cache[jnId];
    if (jinNangCache) {
      const allRecent = jinNangCache.recentTrades || [];
      const sourceForToday = allRecent.length > 0 ? allRecent : (jinNangCache.trades || []);
      const filteredToday = sourceForToday.filter(t => (t.tradeTime || 0) >= todayStart);

      const rawPositions = jinNangCache.positions || [];
      positions[jnId] = rawPositions.map(pos => {
        if (pos.isCleared || (pos.weight || 0) === 0) {
          return { ...pos, isOpenedToday: false };
        }
        const shortCode = normalizeStockCode(pos.stockCode || pos.stockId);
        const { openTrade } = findCurrentHoldingCycle(shortCode, sourceForToday);
        const openedAt = openTrade?.tradeTime ?? pos.openedAt ?? null;
        let nextCostBasis = pos.costBasis;
        const parsedGain = parsePercentValue(pos.gainLoss);
        if (
          !pos.hasExactCostBasis &&
          pos.currentPrice > 0 &&
          nextCostBasis > 0 &&
          parsedGain !== null &&
          parsedGain !== 0 &&
          (pos.currentPrice - nextCostBasis) * parsedGain < 0
        ) {
          nextCostBasis = calculateCostBasis(pos.currentPrice, pos.gainLoss, {
            stockCode: pos.stockCode,
            priceHint: pos.currentPrice,
          }) ?? nextCostBasis;
        }
        return {
          ...pos,
          costBasis: nextCostBasis,
          openedAt,
          isOpenedToday: Boolean(openedAt && openedAt >= todayStart),
        };
      });
      todayTrades[jnId] = filteredToday;
      recentTrades[jnId] = allRecent;
      summaries[jnId] = jinNangCache.summary || null;
      fetchedAtMap[jnId] = jinNangCache.fetchedAt || null;
    }
  }
  
  return {
    settings: data.settings || { enabled: true, pollInterval: 1 },
    theme: data.theme || CONFIG.DEFAULT_THEME,
    jinNangList,
    positions,
    todayTrades,
    recentTrades,
    summaries,
    fetchedAtMap,
    collapsedJinNangIds: Array.isArray(data.collapsedJinNangIds) ? data.collapsedJinNangIds.map(String) : [],
    tradingStatus: getTradingSessionStatus(),
    serverHealth: data.serverHealth || null,
    refreshing: refreshQueue.currentJinNangId,
    queueLength: refreshQueue.queue.length,
  };
}

async function updateCollapsedIds(collapsedIds) {
  if (!Array.isArray(collapsedIds)) return;
  await withStorageLock(async () => {
    const data = await chrome.storage.local.get(['jinNangList']);
    const validIds = new Set((data.jinNangList || []).map(jn => String(jn.id)));
    const cleaned = [...new Set(collapsedIds.map(String))].filter(id => validIds.has(id));
    await chrome.storage.local.set({ collapsedJinNangIds: cleaned });
  });
}

async function updateSettings(newSettings) {
  let intervalChanged = false;
  await withStorageLock(async () => {
    const data = await chrome.storage.local.get(['settings']);
    const prev = data.settings || { enabled: true, pollInterval: CONFIG.DEFAULT_POLL_INTERVAL };
    const settings = { ...prev, ...newSettings };
    intervalChanged = newSettings?.pollInterval !== undefined && settings.pollInterval !== prev.pollInterval;
    await chrome.storage.local.set({ settings });
  });
  if (intervalChanged || newSettings?.pollInterval !== undefined) {
    await setupAlarm();
  }
}

async function addJinNang(jinNangId) {
  const normalizedId = String(jinNangId ?? '').trim();
  if (!/^\d+$/.test(normalizedId)) {
    return { success: false, error: '无效的锦囊ID' };
  }

  const result = await withStorageLock(async () => {
    const data = await chrome.storage.local.get(['jinNangList']);
    const list = deduplicateJinNangList(data.jinNangList || []);
    if (list.some(jn => String(jn.id) === normalizedId)) {
      return { success: false, error: '该锦囊已在监控列表中' };
    }
    list.push({ id: normalizedId, name: '锦囊 ' + normalizedId });
    await chrome.storage.local.set({ jinNangList: list });
    return { success: true };
  });

  if (!result.success) return result;

  // 立即通知UI更新（显示新卡片）；仅在交易时段自动拉取，或由用户手动添加时允许初始化抓取一次？
  // 遵循“周末不要刷新，非交易时间不要刷新”：调用不带 force 的入队，非交易时段不自动弹后台 Tab
  notifyDataUpdated();
  addToRefreshQueue(normalizedId, { force: false });

  return { success: true };
}

async function removeJinNang(jinNangId) {
  const normalizedId = String(jinNangId ?? '').trim();
  if (!normalizedId) return;

  // 同步清理排队中的待刷新任务
  refreshQueue.queue = refreshQueue.queue.filter(id => String(id) !== normalizedId);
  refreshQueue.forcedIds.delete(normalizedId);

  await withStorageLock(async () => {
    const data = await chrome.storage.local.get([
      'jinNangList',
      'jinNangCache',
      'costBasisCache',
      'collapsedJinNangIds',
    ]);
    const list = (data.jinNangList || []).filter(jn => String(jn.id) !== normalizedId);
    const cache = data.jinNangCache || {};
    const costBasisCache = data.costBasisCache || {};
    delete cache[normalizedId];
    delete costBasisCache[normalizedId];

    const patch = {
      jinNangList: list,
      jinNangCache: cache,
      costBasisCache,
    };
    if (Array.isArray(data.collapsedJinNangIds)) {
      patch.collapsedJinNangIds = data.collapsedJinNangIds.filter(id => String(id) !== normalizedId);
    }
    await chrome.storage.local.set(patch);
  });

  notifyDataUpdated();
}

async function reorderJinNangList(orderedIds) {
  if (!Array.isArray(orderedIds)) {
    return { success: false, error: '无效的排序参数' };
  }

  await withStorageLock(async () => {
    const data = await chrome.storage.local.get(['jinNangList']);
    const currentList = deduplicateJinNangList(data.jinNangList || []);
    const byId = new Map(currentList.map(item => [String(item.id), item]));
    const seen = new Set();
    const reordered = [];

    for (const rawId of orderedIds) {
      if (rawId === null || rawId === undefined) continue;
      const id = String(rawId).trim();
      if (!id || seen.has(id) || !byId.has(id)) continue;
      seen.add(id);
      reordered.push(byId.get(id));
    }

    for (const item of currentList) {
      const id = String(item.id);
      if (!seen.has(id)) {
        seen.add(id);
        reordered.push(item);
      }
    }

    await chrome.storage.local.set({ jinNangList: reordered });
  });

  notifyDataUpdated();
  return { success: true };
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

function getTodayStartTimestamp(nowMs = Date.now()) {
  // 按北京时间 (UTC+8) 计算当日 00:00:00 时间戳
  const beijingOffsetMs = 8 * 3600 * 1000;
  const beijingDayStart = Math.floor((nowMs + beijingOffsetMs) / 86400000) * 86400000;
  return beijingDayStart - beijingOffsetMs;
}
