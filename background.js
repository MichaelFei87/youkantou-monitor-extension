// ============================================
// 有看投锦囊监控 - Service Worker
// ============================================

const CONFIG = {
  YKT_API_BASE: 'https://yktapi.emoney.cn',
  YKT_API_KEY: 'ykt.html',
  YKT_API_SECRET: 'no.secret',
  YKT_API_TIMEOUT: 12000,
  YKT_API_MAX_RETRIES: 1,
  YKT_CLOCK_DRIFT_THRESHOLD_MS: 60000,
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
  DEFAULT_CONSENSUS_MIN_AUTHORS: 2, // 至少 2 位不同作者同时持有即纳入共识列表
  QUOTE_TIMEOUT: 5000,
  MAX_STOCK_META_ENTRIES: 500,
  MAX_RECENT_TRADES: 100,
  MAX_NOTIFIED_TRADE_IDS: 120,
  MAX_UNREAD_ALERTS: 15,
  MAX_COST_BASIS_PER_JINNANG: 100,
  HEAL_RETRY_COOLDOWN_MS: 60000,
};

const ALARM_NAME = 'youkantou-poll';
const stockInfoCache = {};
let stockMetaLoaded = false;
let stockMetaLoadPromise = null;
let stockMetaDirty = false;
let initPromise = null;
const apiWarningByJinNang = new Map();
const quoteWarningByJinNang = new Map();
const healAttemptAt = new Map();
const authorBackfillAttemptAt = new Map();
const ytdBackfillAttemptAt = new Map();
const initialSeedAttempted = new Set();
let isHealingInFlight = false;
let isAuthorBackfillInFlight = false;
let isYtdBackfillInFlight = false;
let cachedYktToken = null;
let yktClockOffsetMs = 0;
let yktClockOffsetLoaded = false;

// ============================================
// 全局存储互斥锁 - 杜绝并发 Read-Modify-Write 覆盖与脏写
// ============================================

let storageLockChain = Promise.resolve();
let interceptChain = Promise.resolve();
function withStorageLock(task) {
  const next = storageLockChain.then(() => task());
  storageLockChain = next.catch((err) => {
    console.warn('[StorageLock] 事务执行异常:', err);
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
        console.warn('[Queue] 刷新锦囊失败:', jinNangId, error);
      }

      // 刷新完成后通知 UI 更新状态
      notifyRefreshStatus(jinNangId, false);

      // 短暂延迟确保 UI 更新
      await new Promise((r) => {
        setTimeout(r, 100);
      });
    }
  } finally {
    refreshQueue.isProcessing = false;
    refreshQueue.currentJinNangId = null;
    notifyRefreshStatus(null, false);
  }
  await reconcileConsensusAndNotify();
  await syncServerHealthFromMap();
  console.log('[Queue] 队列处理完成');
}

async function notifyRefreshStatus(jinNangId, isRefreshing) {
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
    jinNangName,
    isRefreshing,
    queueLength: refreshQueue.queue.length,
  };
  chrome.runtime.sendMessage(message).catch(() => {});
}

// ============================================
// 纯后台签名直连有看投 API（无需创建任何标签页或标签组）
// ============================================

// 标准 RFC 1321 MD5（Service Worker Web Crypto 不支持 MD5）
const MD5_SHIFT_AMOUNTS = [
  7, 12, 17, 22, 7, 12, 17, 22, 7, 12, 17, 22, 7, 12, 17, 22,
  5, 9, 14, 20, 5, 9, 14, 20, 5, 9, 14, 20, 5, 9, 14, 20,
  4, 11, 16, 23, 4, 11, 16, 23, 4, 11, 16, 23, 4, 11, 16, 23,
  6, 10, 15, 21, 6, 10, 15, 21, 6, 10, 15, 21, 6, 10, 15, 21,
];
const MD5_K = Array.from({ length: 64 }, (_, i) => Math.floor(Math.abs(Math.sin(i + 1)) * 0x100000000) >>> 0);

function md5Hex(input) {
  const bytes = new TextEncoder().encode(String(input ?? ''));
  const origLen = bytes.length;
  const paddedLen = (((origLen + 8) >> 6) + 1) << 6;
  const padded = new Uint8Array(paddedLen);
  padded.set(bytes);
  padded[origLen] = 0x80;

  const view = new DataView(padded.buffer);
  const bitLenLow = (origLen << 3) >>> 0;
  const bitLenHigh = Math.floor(origLen / 0x20000000) >>> 0;
  view.setUint32(paddedLen - 8, bitLenLow, true);
  view.setUint32(paddedLen - 4, bitLenHigh, true);

  let a0 = 0x67452301;
  let b0 = 0xefcdab89;
  let c0 = 0x98badcfe;
  let d0 = 0x10325476;
  const M = new Uint32Array(16);

  for (let offset = 0; offset < paddedLen; offset += 64) {
    for (let j = 0; j < 16; j++) {
      M[j] = view.getUint32(offset + (j << 2), true);
    }

    let A = a0;
    let B = b0;
    let C = c0;
    let D = d0;

    for (let i = 0; i < 64; i++) {
      let F;
      let g;
      if (i < 16) {
        F = (B & C) | ((~B) & D);
        g = i;
      } else if (i < 32) {
        F = (D & B) | ((~D) & C);
        g = (5 * i + 1) & 15;
      } else if (i < 48) {
        F = B ^ C ^ D;
        g = (3 * i + 5) & 15;
      } else {
        F = C ^ (B | (~D));
        g = (7 * i) & 15;
      }

      const sum = (A + F + MD5_K[i] + M[g]) >>> 0;
      const s = MD5_SHIFT_AMOUNTS[i];
      const rotated = ((sum << s) | (sum >>> (32 - s))) >>> 0;
      A = D;
      D = C;
      C = B;
      B = (B + rotated) >>> 0;
    }

    a0 = (a0 + A) >>> 0;
    b0 = (b0 + B) >>> 0;
    c0 = (c0 + C) >>> 0;
    d0 = (d0 + D) >>> 0;
  }

  const out = new Uint8Array(16);
  const outView = new DataView(out.buffer);
  outView.setUint32(0, a0, true);
  outView.setUint32(4, b0, true);
  outView.setUint32(8, c0, true);
  outView.setUint32(12, d0, true);

  let hex = '';
  for (let i = 0; i < 16; i++) {
    hex += out[i].toString(16).padStart(2, '0');
  }
  return hex;
}

function generateNonce() {
  if (typeof crypto !== 'undefined' && typeof crypto.randomUUID === 'function') {
    return crypto.randomUUID();
  }
  return `${Date.now().toString(16)}-${Math.random().toString(16).slice(2)}-${Math.random().toString(16).slice(2)}`;
}

const MIN_VALID_SERVER_TIME_MS = 1577836800000; // 2020-01-01T00:00:00Z

async function loadYktClockOffset() {
  if (yktClockOffsetLoaded) return yktClockOffsetMs;
  yktClockOffsetLoaded = true;
  try {
    if (chrome?.storage?.session?.get) {
      const data = await chrome.storage.session.get(['yktClockOffsetMs']);
      const saved = Number(data?.yktClockOffsetMs);
      if (Number.isFinite(saved)) {
        yktClockOffsetMs = saved;
      }
    }
  } catch (_) {}
  return yktClockOffsetMs;
}

function extractServerTimeMs(data, response) {
  const fromBody = Number(data?.result?.updateTime);
  if (Number.isFinite(fromBody) && fromBody > MIN_VALID_SERVER_TIME_MS) {
    return fromBody;
  }
  const dateHeader = response?.headers?.get?.('date');
  if (dateHeader) {
    const parsed = Date.parse(dateHeader);
    if (Number.isFinite(parsed) && parsed > MIN_VALID_SERVER_TIME_MS) {
      return parsed;
    }
  }
  return null;
}

function calibrateYktClockOffset(serverTimeMs, { force = false } = {}) {
  if (!Number.isFinite(serverTimeMs) || serverTimeMs <= MIN_VALID_SERVER_TIME_MS) {
    return false;
  }
  const rawOffset = Math.round(serverTimeMs - Date.now());
  const nextOffset = (force || Math.abs(rawOffset) > CONFIG.YKT_CLOCK_DRIFT_THRESHOLD_MS)
    ? rawOffset
    : 0;

  if (force || Math.abs(nextOffset - yktClockOffsetMs) > 5000 || (nextOffset === 0 && yktClockOffsetMs !== 0)) {
    yktClockOffsetMs = nextOffset;
    yktClockOffsetLoaded = true;
    console.log('[YktApi] 校准服务端时钟偏移(ms):', yktClockOffsetMs);
    try {
      if (chrome?.storage?.session?.set) {
        chrome.storage.session.set({ yktClockOffsetMs }).catch?.(() => {});
      }
    } catch (_) {}
  }
  return true;
}

function buildYktSignedHeaders(yktToken = '', extraHeaders = {}) {
  const timestamp = String(Date.now() + yktClockOffsetMs);
  const nonce = generateNonce();
  const sign = md5Hex(`${nonce}${timestamp}${CONFIG.YKT_API_SECRET}`);
  return {
    'Content-Type': 'application/json',
    'Accept': 'application/json, text/plain, */*',
    'Emapp-ApiKey': CONFIG.YKT_API_KEY,
    'Emapp-Timestamp': timestamp,
    'Emapp-Nonce': nonce,
    'Emapp-Sign': sign,
    'Ykt-Token': yktToken || '',
    ...extraHeaders,
  };
}

async function getSavedYktToken() {
  if (cachedYktToken !== null) return cachedYktToken;
  try {
    const data = await chrome.storage.local.get(['yktAuthToken']);
    cachedYktToken = typeof data.yktAuthToken === 'string' ? data.yktAuthToken.trim() : '';
  } catch (_) {
    cachedYktToken = '';
  }
  return cachedYktToken;
}

async function saveYktToken(rawToken) {
  const normalized = typeof rawToken === 'string' ? rawToken.trim().slice(0, 2048) : '';
  if (cachedYktToken === normalized) return;
  cachedYktToken = normalized;
  await withStorageLock(async () => {
    if (normalized) {
      await chrome.storage.local.set({ yktAuthToken: normalized });
    } else {
      await chrome.storage.local.remove('yktAuthToken');
    }
  });
}

async function fetchYktApi(
  path,
  payload,
  { extraHeaders = {}, yktToken = '', retriedWithoutToken = false, retriedWithClockSync = false, attempt = 0 } = {}
) {
  await loadYktClockOffset();
  const url = `${CONFIG.YKT_API_BASE}${path}`;
  const controller = new AbortController();
  const timeoutId = setTimeout(() => controller.abort(), CONFIG.YKT_API_TIMEOUT);

  let shouldRetryTransient = false;
  let result = null;

  try {
    const response = await fetch(url, {
      method: 'POST',
      headers: buildYktSignedHeaders(yktToken, extraHeaders),
      body: JSON.stringify(payload),
      cache: 'no-store',
      credentials: 'omit',
      signal: controller.signal,
    });

    if (!response.ok) {
      shouldRetryTransient = response.status >= 500 && attempt < CONFIG.YKT_API_MAX_RETRIES;
      result = { ok: false, error: `有看投接口返回 HTTP ${response.status}` };
    } else {
      const data = await response.json();
      const resultCode = data?.result?.code;
      const resultMsg = typeof data?.result?.msg === 'string' ? data.result.msg : '';
      const serverTimeMs = extractServerTimeMs(data, response);

      // 本地时钟偏慢超 5 分钟会触发签名时间戳超时：自动按服务端时间校准并重试一次
      const isTimestampError = resultCode === 400 && /时间戳|timestamp/i.test(resultMsg);
      if (isTimestampError && serverTimeMs !== null && !retriedWithClockSync) {
        calibrateYktClockOffset(serverTimeMs, { force: true });
        console.warn('[YktApi] 检测到本地时钟偏差，已自动校准并重试:', path, yktClockOffsetMs);
        clearTimeout(timeoutId);
        return fetchYktApi(path, payload, {
          extraHeaders,
          yktToken,
          retriedWithoutToken,
          retriedWithClockSync: true,
          attempt,
        });
      }

      if (serverTimeMs !== null) {
        calibrateYktClockOffset(serverTimeMs);
      }

      // 22200 / 22208 表示登录态 Token 过期：自动清理并降级为匿名直连重试一次
      if ((resultCode === 22200 || resultCode === 22208) && yktToken && !retriedWithoutToken) {
        console.warn('[YktApi] 检测到登录 Token 失效，清除后降级为匿名重试:', path, resultCode);
        await saveYktToken('');
        clearTimeout(timeoutId);
        return fetchYktApi(path, payload, {
          extraHeaders,
          yktToken: '',
          retriedWithoutToken: true,
          retriedWithClockSync,
          attempt,
        });
      }

      if (resultCode !== 0 || !data?.detail) {
        const msg = resultMsg || `接口业务异常 (code=${resultCode ?? 'unknown'})`;
        result = { ok: false, code: resultCode, error: msg, data };
      } else {
        result = { ok: true, data };
      }
    }
  } catch (error) {
    const isAbort = error?.name === 'AbortError';
    shouldRetryTransient = attempt < CONFIG.YKT_API_MAX_RETRIES;
    result = {
      ok: false,
      error: isAbort ? '有看投接口请求超时，请检查网络连接' : (error?.message || '有看投接口请求失败'),
    };
  } finally {
    clearTimeout(timeoutId);
  }

  if (shouldRetryTransient) {
    await new Promise((r) => {
      setTimeout(r, 400 * (attempt + 1));
    });
    return fetchYktApi(path, payload, {
      extraHeaders,
      yktToken,
      retriedWithoutToken,
      retriedWithClockSync,
      attempt: attempt + 1,
    });
  }

  return result;
}

async function refreshSingleJinNang(jinNangId, jinNangName) {
  const jnId = String(jinNangId ?? '').trim();
  if (!jnId) return;
  console.log('[Refresh] 开始后台直连刷新锦囊:', jnId, jinNangName);

  const yktToken = await getSavedYktToken();
  const { startYmd } = getBeijingYearInfo();
  const [summaryRes, repoRes, tradeRes, yieldRes] = await Promise.all([
    fetchYktApi('/JinNang/Data/Summary', { jinNangId: jnId }, { yktToken }),
    fetchYktApi('/JinNang/Data/RepoList', { jinNangId: jnId }, { yktToken }),
    fetchYktApi(
      '/JinNang/Data/TradePage',
      { jinNangId: jnId, Filter: 1, direction: 0 },
      { extraHeaders: { 'Ykt-ViewState': '' }, yktToken }
    ),
    fetchYktApi(
      '/JinNang/Data/Yieldlist',
      { jinNangId: jnId, range: startYmd, type: 1, pageSize: 1000 },
      { yktToken }
    ),
  ]);

  const failures = [];
  if (summaryRes.ok) {
    enqueueInterceptedData('Summary', jnId, summaryRes.data);
  } else {
    failures.push(`Summary: ${summaryRes.error}`);
  }

  if (repoRes.ok) {
    enqueueInterceptedData('RepoList', jnId, repoRes.data);
  } else {
    failures.push(`RepoList: ${repoRes.error}`);
  }

  if (tradeRes.ok) {
    enqueueInterceptedData('TradePage', jnId, tradeRes.data);
  } else {
    failures.push(`TradePage: ${tradeRes.error}`);
  }

  if (yieldRes.ok) {
    enqueueInterceptedData('Yieldlist', jnId, yieldRes.data);
  } else {
    failures.push(`Yieldlist: ${yieldRes.error}`);
  }

  if (!repoRes.ok || !tradeRes.ok) {
    const primaryError = repoRes.error || tradeRes.error || summaryRes.error || '有看投接口请求失败，请检查网络连接';
    apiWarningByJinNang.set(jnId, primaryError);
    console.warn('[Refresh] 锦囊核心接口拉取失败:', jnId, failures.join(' | '));
  } else {
    apiWarningByJinNang.delete(jnId);
    if (failures.length > 0) {
      console.warn('[Refresh] 锦囊部分接口拉取失败:', jnId, failures.join(' | '));
    }
  }

  // 等待已接收的数据包解析与落盘完成，确保状态一致性
  try {
    await interceptChain;
  } catch (_) {}
  console.log('[Refresh] 锦囊后台刷新完成:', jnId);
}

// ============================================
// 初始化与 MV3 Service Worker 唤醒自检
// ============================================

async function ensureInitialized({ resetAlarm = false } = {}) {
  if (!initPromise) {
    initPromise = (async () => {
      await initializeStorage();
      await ensureStockMetaLoaded();
      await syncActionBadgeFromStorage();
      if (!resetAlarm && chrome.alarms?.get) {
        const existingAlarm = await chrome.alarms.get(ALARM_NAME);
        if (!existingAlarm) {
          await setupAlarm();
        }
      }
    })().catch((e) => {
      initPromise = null;
      console.warn('[Init] Service Worker 初始化失败:', e);
    });
  }
  await initPromise;
  if (resetAlarm) {
    await setupAlarm();
  }
}

function seedUncachedJinNangs(jinNangList, cache, settings = null) {
  if (settings && settings.enabled === false) return;
  if (!Array.isArray(jinNangList) || jinNangList.length === 0) return;

  const uncachedIds = [];
  for (const jn of jinNangList) {
    const id = String(jn?.id ?? '').trim();
    if (!id || initialSeedAttempted.has(id)) continue;
    const entry = cache?.[id];
    if (!entry || !entry.fetchedAt) {
      initialSeedAttempted.add(id);
      uncachedIds.push(id);
    }
  }

  if (uncachedIds.length > 0) {
    console.log('[Seed] 检测到未初始化缓存锦囊，静默执行首屏拉取:', uncachedIds);
    addToRefreshQueue(uncachedIds, { force: true });
  }
}

chrome.runtime.onInstalled.addListener(async () => {
  try {
    console.log('有看投锦囊监控已安装');
    createContextMenus();
    await ensureInitialized({ resetAlarm: true });
    if (isWithinTradingHours()) {
      await triggerFullRefresh({ force: false });
    } else {
      // 新电脑或空缓存首次安装时（即使处于休市时段）静默拉取一次首屏数据；旧版升级缺少 authorId 时静默回填 Summary
      const data = await chrome.storage.local.get(['settings', 'jinNangList', 'jinNangCache']);
      const list = data.jinNangList || [];
      const cache = data.jinNangCache || {};
      seedUncachedJinNangs(list, cache, data.settings);
      const missingAuthorIds = collectJinNangsMissingAuthorId(list, cache);
      if (missingAuthorIds.length > 0) {
        scheduleAuthorMetaBackfill(missingAuthorIds);
      }
      const missingYtdIds = collectJinNangsMissingYtdYield(list, cache);
      if (missingYtdIds.length > 0) {
        scheduleYtdYieldBackfill(missingYtdIds);
      }
    }
  } catch (e) {
    console.warn('[onInstalled] 执行异常:', e);
  }
});

chrome.runtime.onStartup.addListener(async () => {
  try {
    console.log('有看投锦囊监控已启动');
    await ensureInitialized({ resetAlarm: true });
    // 浏览器重启后清除上次会话残留的历史接口错误，避免休市期间长期挂红告警
    await updateServerHealth({ ok: true });
  } catch (e) {
    console.warn('[onStartup] 执行异常:', e);
  }
});

chrome.action.onClicked.addListener((tab) => {
  if (tab?.windowId !== undefined) {
    chrome.sidePanel?.open?.({ windowId: tab.windowId })?.catch?.(() => {});
  }
});

function createContextMenus() {
  if (!chrome?.contextMenus?.create) return;
  const swallowLastError = () => {
    void chrome.runtime?.lastError;
  };
  const registerItems = () => {
    try {
      chrome.contextMenus.create(
        { id: 'openSidePanel', title: '打开锦囊监控', contexts: ['action'] },
        swallowLastError
      );
      chrome.contextMenus.create(
        { id: 'forceRefresh', title: '立即刷新数据', contexts: ['action'] },
        swallowLastError
      );
    } catch (_) {}
  };
  if (chrome.contextMenus.removeAll) {
    chrome.contextMenus.removeAll(() => {
      void chrome.runtime?.lastError;
      registerItems();
    });
  } else {
    registerItems();
  }
}

chrome.contextMenus.onClicked.addListener(async (info, tab) => {
  try {
    if (info.menuItemId === 'openSidePanel') {
      if (tab?.windowId !== undefined) {
        await chrome.sidePanel?.open?.({ windowId: tab.windowId })?.catch?.(() => {});
      }
    } else if (info.menuItemId === 'forceRefresh') {
      await ensureInitialized();
      await triggerFullRefresh({ force: true });
    }
  } catch (e) {
    console.warn('[contextMenus] 处理异常:', e);
  }
});

async function initializeStorage() {
  return withStorageLock(async () => {
    const todayStart = getTodayStartTimestamp();
    const data = await chrome.storage.local.get([
      'settings',
      'jinNangList',
      'jinNangCache',
      'costBasisCache',
      'unreadTradeAlerts',
      'consensusState',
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
    let effectiveCache = rawCache || {};
    if (!rawCache) {
      patch.jinNangCache = {};
      effectiveCache = {};
    } else {
      let cachePruned = false;
      const cleanedCache = { ...rawCache };
      for (const key of Object.keys(cleanedCache)) {
        if (!validIds.has(String(key))) {
          delete cleanedCache[key];
          cachePruned = true;
        }
      }
      if (cachePruned) {
        patch.jinNangCache = cleanedCache;
        effectiveCache = cleanedCache;
      }
    }

    if (data.costBasisCache && typeof data.costBasisCache === 'object') {
      const cleanedCost = pruneCostBasisCache(data.costBasisCache, validIds);
      if (cleanedCost.mutated) {
        patch.costBasisCache = cleanedCost.cache;
      }
    }

    if (Array.isArray(data.unreadTradeAlerts)) {
      const cleanedAlerts = data.unreadTradeAlerts.filter(
        a => a && (a.alertKind === 'consensus' || validIds.has(String(a.jinNangId))) && (Number(a.tradeTime) || 0) >= todayStart
      );
      if (cleanedAlerts.length !== data.unreadTradeAlerts.length) {
        patch.unreadTradeAlerts = cleanedAlerts;
      }
    }

    // 从旧版本升级时若本地已有持仓缓存且均已具备官方 authorId，静默建立初始共识快照基线；若缺少 authorId 则待后台自动回填 Summary 后再静默建基线
    const effectiveSettings = patch.settings || data.settings || {};
    const hasExistingPositions = Object.values(effectiveCache).some(entry => hasCachedPositionsSnapshot(entry));
    const missingAuthorIds = collectJinNangsMissingAuthorId(normalizedList, effectiveCache, { ignoreCooldown: true });
    const hasV2AuthorIdBaseline = Boolean(
      data.consensusState?.initialized && data.consensusState.authorIdentityMode === 'authorId'
    );
    if (!hasV2AuthorIdBaseline && hasExistingPositions && missingAuthorIds.length === 0) {
      const minAuthors = resolveConsensusMinAuthors(effectiveSettings);
      const baseline = computeConsensusHoldings(normalizedList, effectiveCache, minAuthors);
      patch.consensusState = buildConsensusSnapshot(baseline, {}, minAuthors, Date.now());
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
    const normalizedItem = { id, name: item.name || `锦囊 ${id}` };
    const authorId = normalizeAuthorId(item.authorId);
    if (authorId) normalizedItem.authorId = authorId;
    if (typeof item.authorName === 'string' && item.authorName.trim()) {
      normalizedItem.authorName = item.authorName.trim();
    }
    out.push(normalizedItem);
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
  try {
    const data = await chrome.storage.local.get(['settings']);
    const rawInterval = Number(data.settings?.pollInterval);
    const interval = Number.isFinite(rawInterval) && rawInterval > 0 ? rawInterval : CONFIG.DEFAULT_POLL_INTERVAL;
    await chrome.alarms.clear(ALARM_NAME);
    await chrome.alarms.create(ALARM_NAME, { periodInMinutes: Math.max(interval, CONFIG.MIN_ALARM_INTERVAL) });
    console.log('已设置轮询间隔: ' + interval + ' 分钟');
  } catch (e) {
    console.warn('[Alarm] 设置定时轮询失败:', e);
  }
}

chrome.alarms.onAlarm.addListener(async (alarm) => {
  try {
    if (alarm.name === ALARM_NAME) {
      await ensureInitialized();
      // 跨日后及时自动归零昨日未读交易角标
      await syncActionBadgeFromStorage();
      if (refreshQueue.isProcessing || refreshQueue.queue.length > 0) {
        console.log('[Alarm] 队列未清空，跳过本次刷新周期');
        return;
      }
      await triggerFullRefresh();
    }
  } catch (e) {
    console.warn('[Alarm] 定时任务执行异常:', e);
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
  const authorId = normalizeAuthorId(d.authorId);
  const authorName = typeof d.authorName === 'string' ? d.authorName.trim() : '';
  const jinNangName = typeof d.jinNangName === 'string' ? d.jinNangName.trim() : '';
  const fullName = authorName && jinNangName ? `${authorName}的${jinNangName}` : jinNangName;
  const result = {
    // 基本信息
    name: jinNangName,
    authorId,
    authorName,
    fullName,
    intro: d.jinNangIntro || '',
    
    // 资产信息（API返回单位为万分之一元，除以10000转为元）
    totalAsset: (d.totalAmount || 0) / 10000,           // 总资产（元）
    marketValue: (d.marketValueAmount || 0) / 10000,    // 市值（元）
    available: (d.avaliableAmount || 0) / 10000,        // 可用（元）
    positionRatio: d.totalPosition || '0%',             // 仓位比例
    
    // 收益率
    dayYield: d.dayYield || '0%',           // 今日收益
    weekYield: d.weekYeild || '0%',         // 本周收益（API拼写是Yeild）
    monthYield: d.monthYeild || '0%',       // 本月收益
    yearYield: d.yearYeild || '0%',         // 近一年收益（API拼写是Yeild）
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

function getBeijingYearInfo(nowMs = Date.now()) {
  const beijingDate = new Date(nowMs + 8 * 3600 * 1000);
  const year = beijingDate.getUTCFullYear();
  return {
    year,
    startYmd: year * 10000 + 101,
  };
}

function formatYmdDate(rawDate) {
  const str = String(rawDate ?? '').trim();
  if (/^\d{8}$/.test(str)) {
    return `${str.slice(0, 4)}-${str.slice(4, 6)}-${str.slice(6, 8)}`;
  }
  return '';
}

function parseYieldListYtd(data, year) {
  const items = data?.detail?.items;
  if (!Array.isArray(items) || items.length === 0) {
    return null;
  }
  for (let i = items.length - 1; i >= 0; i -= 1) {
    const item = items[i];
    const rawGl = item?.glYield;
    if (rawGl === null || rawGl === undefined || (typeof rawGl === 'string' && !rawGl.trim())) {
      continue;
    }
    const gl = Number(rawGl);
    if (Number.isFinite(gl)) {
      const pct = gl / 100;
      return {
        ytdYield: `${pct.toFixed(2)}%`,
        ytdYear: year,
        ytdTradeDate: formatYmdDate(item?.tradeDate),
      };
    }
  }
  return null;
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

/**
 * 结合当前持仓快照(RepoList)、账户总资产(Summary)与成交股数(dealNumber)双向回溯：
 * 精准还原每笔交易的真实类别（买入/加仓/减仓/清仓）以及调仓前后仓位比例（beforeScale -> afterScale，万分比）
 */
function inferTradeDirection(trade) {
  if (trade.rawDirection === 'buy' || trade.rawDirection === 'sell') {
    return trade.rawDirection;
  }
  const text = String(trade.rawTypeName || trade.tradeType || '');
  if (trade.tradeCategory === 'open' || trade.tradeCategory === 'add' || /买|建仓|加仓/.test(text)) {
    return 'buy';
  }
  if (trade.tradeCategory === 'reduce' || trade.tradeCategory === 'close' || /卖|减仓|清仓/.test(text)) {
    return 'sell';
  }
  return 'other';
}

function estimatePortfolioTotalAsset(summary, positions) {
  const fromSummary = Number(summary?.totalAsset);
  if (Number.isFinite(fromSummary) && fromSummary > 0) {
    return fromSummary;
  }
  if (Array.isArray(positions)) {
    for (const pos of positions) {
      if (!pos || pos.isCleared) continue;
      const weight = Number(pos.weight) || 0;
      const mv = Number(pos.marketValueYuan) || 0;
      if (weight >= 1 && mv > 0) {
        return mv / (weight / 100);
      }
    }
  }
  return 0;
}

function reconcileTradesWithPortfolio(allTrades, positions, summary = null, positionsFetchedAt = 0) {
  if (!Array.isArray(allTrades) || allTrades.length === 0) return;

  // 只要 RepoList 曾抓取过（positionsFetchedAt > 0）或存在持仓条目，空数组 [] 也代表真实空仓快照
  const hasPositionsSnapshot = Array.isArray(positions) && (positions.length > 0 || (Number(positionsFetchedAt) || 0) > 0);
  const totalAssetYuan = estimatePortfolioTotalAsset(summary, positions);

  // 按股票代码分组归集
  const byStock = new Map();
  for (const t of allTrades) {
    if (!t) continue;
    const shortCode = normalizeStockCode(t.stockCode || t.stockId);
    if (!shortCode) continue;
    if (!byStock.has(shortCode)) byStock.set(shortCode, []);
    byStock.get(shortCode).push(t);
  }

  for (const [shortCode, stockTrades] of byStock.entries()) {
    // 最新交易在前 (t_0 -> t_k)；同毫秒成交按接口序号 seqIdx 正序（越小越新）稳定排列
    stockTrades.sort((a, b) => {
      const dt = (Number(b.tradeTime) || 0) - (Number(a.tradeTime) || 0);
      if (dt !== 0) return dt;
      return (Number(a.seqIdx) || 0) - (Number(b.seqIdx) || 0);
    });

    const activePos = hasPositionsSnapshot
      ? positions.find(
          p => p && !p.isCleared && (Number(p.weight) || 0) > 0 &&
          normalizeStockCode(p.stockCode || p.stockId) === shortCode
        )
      : null;

    const anchorScaleBp = activePos ? Math.round((Number(activePos.weight) || 0) * 100) : 0;
    let anchorShares = null;
    if (hasPositionsSnapshot) {
      if (!activePos) {
        anchorShares = 0;
      } else {
        const mv = Number(activePos.marketValueYuan) || 0;
        const px = Number(activePos.currentPrice) || 0;
        if (mv > 0 && px > 0) {
          anchorShares = Math.max(100, Math.round(mv / px / 100) * 100);
        }
      }
    }

    // 若最新交易晚于当前持仓快照抓取时间（例如 TradePage 比本轮新 RepoList 早到几百毫秒），
    // 则先将持仓锚点顺推至最新交易执行后的状态，保证即时通知分类同样 100% 准确
    let postLatestShares = anchorShares;
    let postLatestScaleBp = anchorScaleBp;

    if (hasPositionsSnapshot && positionsFetchedAt > 0) {
      const newerTrades = stockTrades
        .filter(t => (Number(t.tradeTime) || 0) > positionsFetchedAt + 5000)
        .sort((a, b) => ((Number(a.tradeTime) || 0) - (Number(b.tradeTime) || 0)) || ((Number(b.seqIdx) || 0) - (Number(a.seqIdx) || 0)));

      for (const nt of newerTrades) {
        const dir = inferTradeDirection(nt);
        const dealShares = Number(nt.dealNumber) || 0;
        const deltaBp = computeTradeDeltaBp(nt, totalAssetYuan);
        if (dir === 'buy') {
          if (postLatestShares !== null && dealShares > 0) {
            postLatestShares += dealShares;
          }
          if (deltaBp > 0) {
            postLatestScaleBp = Math.min(10000, postLatestScaleBp + deltaBp);
          }
        } else if (dir === 'sell') {
          if (postLatestShares !== null && dealShares > 0) {
            const rem = postLatestShares - dealShares;
            const tol = Math.max(100, Math.round(dealShares * 0.02));
            postLatestShares = rem <= tol ? 0 : rem;
          }
          if (postLatestShares === 0) {
            postLatestScaleBp = 0;
          } else if (deltaBp > 0) {
            postLatestScaleBp = Math.max(0, postLatestScaleBp - deltaBp);
          }
        }
      }
    }

    let runningShares = postLatestShares;
    let runningScaleBp = postLatestScaleBp;

    for (let i = 0; i < stockTrades.length; i += 1) {
      const t = stockTrades[i];
      const dir = inferTradeDirection(t);
      const rawName = String(t.rawTypeName || '').trim();
      const dealShares = Number(t.dealNumber) || 0;
      const deltaBp = computeTradeDeltaBp(t, totalAssetYuan);

      // 若接口原生提供了有效万分比仓位，则直接信任接口值
      const hasNativeScale =
        (typeof t.apiBeforeScale === 'number' && t.apiBeforeScale > 0) ||
        (typeof t.apiAfterScale === 'number' && t.apiAfterScale > 0);

      if (hasNativeScale) {
        const bBp = Math.max(0, Number(t.apiBeforeScale) || 0);
        const aBp = Math.max(0, Number(t.apiAfterScale) || 0);
        t.beforeScale = bBp;
        t.afterScale = aBp;
        if (dir === 'buy') {
          t.tradeCategory = bBp === 0 ? 'open' : 'add';
          t.tradeType = bBp === 0 ? '建仓' : '加仓';
        } else if (dir === 'sell') {
          t.tradeCategory = aBp <= 1 ? 'close' : 'reduce';
          t.tradeType = aBp <= 1 ? '清仓' : '减仓';
        }
        runningScaleBp = bBp;
        if (runningShares !== null && dealShares > 0) {
          runningShares = dir === 'buy'
            ? Math.max(0, runningShares - dealShares)
            : runningShares + dealShares;
        }
        continue;
      }

      if (dir === 'buy') {
        let isAdd = rawName === '加仓';
        if (rawName !== '建仓' && !isAdd) {
          if (runningShares !== null && dealShares > 0) {
            const prevShares = runningShares - dealShares;
            const tol = Math.max(100, Math.round(dealShares * 0.02));
            isAdd = prevShares > tol;
          } else {
            // 无股数锚点时回退检查更早一笔同股记录：若前序为买入且中间未清仓则为加仓
            const olderTrade = stockTrades[i + 1];
            if (olderTrade && inferTradeDirection(olderTrade) === 'buy') {
              isAdd = true;
            }
          }
        }

        if (isAdd) {
          t.tradeCategory = 'add';
          t.tradeType = '加仓';
          const afterBp = runningScaleBp > 0 ? runningScaleBp : 0;
          let beforeBp = 0;
          if (afterBp > 0 && deltaBp > 0 && afterBp > deltaBp) {
            beforeBp = afterBp - deltaBp;
          } else if (afterBp > 0 && runningShares !== null && dealShares > 0 && runningShares > dealShares) {
            beforeBp = Math.max(10, Math.round(afterBp * ((runningShares - dealShares) / runningShares)));
          }
          t.beforeScale = beforeBp;
          t.afterScale = beforeBp > 0 ? afterBp : 0;
          runningScaleBp = beforeBp;
          if (runningShares !== null && dealShares > 0) {
            runningShares = Math.max(0, runningShares - dealShares);
          }
        } else {
          t.tradeCategory = 'open';
          t.tradeType = '建仓';
          const afterBp = runningScaleBp > 0 ? runningScaleBp : deltaBp;
          t.beforeScale = 0;
          t.afterScale = afterBp > 0 ? afterBp : 0;
          runningScaleBp = 0;
          if (runningShares !== null) {
            runningShares = 0;
          }
        }
      } else if (dir === 'sell') {
        let isClose = rawName === '清仓';
        if (rawName === '减仓') {
          isClose = false;
        } else if (!isClose) {
          if (runningShares !== null) {
            isClose = runningShares <= 50;
          } else if (hasPositionsSnapshot && i === 0) {
            isClose = !activePos;
          } else {
            // 无持仓快照时（如首次仅收到 TradePage），检查后续紧邻交易：若无快照保守记为卖出/减仓或依据仓位判断
            isClose = runningScaleBp <= 1 && hasPositionsSnapshot;
          }
        }

        if (isClose) {
          t.tradeCategory = 'close';
          t.tradeType = '清仓';
          t.afterScale = 0;
          t.beforeScale = deltaBp > 0 ? deltaBp : 0;
          runningScaleBp = deltaBp > 0 ? deltaBp : 0;
          if (runningShares !== null) {
            runningShares = dealShares > 0 ? dealShares : 100;
          }
        } else {
          t.tradeCategory = 'reduce';
          t.tradeType = '减仓';
          const afterBp = runningScaleBp > 0 ? runningScaleBp : 0;
          let beforeBp = 0;
          if (afterBp > 0 && deltaBp > 0) {
            beforeBp = Math.min(10000, afterBp + deltaBp);
          } else if (afterBp > 0 && runningShares !== null && dealShares > 0 && runningShares > 0) {
            beforeBp = Math.min(10000, Math.round(afterBp * ((runningShares + dealShares) / runningShares)));
          }
          t.beforeScale = beforeBp;
          t.afterScale = beforeBp > 0 ? afterBp : 0;
          runningScaleBp = beforeBp > 0 ? beforeBp : (afterBp + deltaBp);
          if (runningShares !== null && dealShares > 0) {
            runningShares += dealShares;
          }
        }
      }
    }
  }
}

function computeTradeDeltaBp(trade, totalAssetYuan) {
  if (!(totalAssetYuan > 0)) return 0;
  let moneyYuan = Number(trade?.tradeMoneyYuan) || 0;
  if (!(moneyYuan > 0)) {
    const shares = Number(trade?.dealNumber) || 0;
    const px = parseFloat(trade?.price) || 0;
    if (shares > 0 && px > 0) {
      moneyYuan = shares * px;
    }
  }
  if (!(moneyYuan > 0)) return 0;
  return Math.min(10000, Math.max(1, Math.round((moneyYuan / totalAssetYuan) * 10000)));
}

function findLatestCloseTrade(shortCode, allTrades) {
  if (!shortCode || !Array.isArray(allTrades) || allTrades.length === 0) {
    return null;
  }
  const matched = allTrades
    .filter(t => t && normalizeStockCode(t.stockCode || t.stockId) === shortCode)
    .sort((a, b) => ((Number(b.tradeTime) || 0) - (Number(a.tradeTime) || 0)) || ((Number(a.seqIdx) || 0) - (Number(b.seqIdx) || 0)));

  for (const trade of matched) {
    const dir = inferTradeDirection(trade);
    if (trade.tradeCategory === 'close' || dir === 'sell') {
      return trade;
    }
    if (dir === 'buy') {
      break;
    }
  }
  return null;
}

function resolveIsClearedToday(closeTrade, allTrades, positionsFetchedAt, todayStart) {
  if (closeTrade?.tradeTime && Number(closeTrade.tradeTime) > 0) {
    return Number(closeTrade.tradeTime) >= todayStart;
  }
  const hasKnownTrades = Array.isArray(allTrades) && allTrades.length > 0;
  if (!hasKnownTrades) {
    return (Number(positionsFetchedAt) || 0) >= todayStart;
  }
  // 仅当已知流水全在今日（可能因当日超10笔导致更早清仓记录翻页截断）时，回退信任今日持仓快照
  let oldestTradeTime = Infinity;
  for (const t of allTrades) {
    const ts = Number(t?.tradeTime);
    if (Number.isFinite(ts) && ts > 0 && ts < oldestTradeTime) {
      oldestTradeTime = ts;
    }
  }
  return oldestTradeTime >= todayStart && (Number(positionsFetchedAt) || 0) >= todayStart;
}

function reconcilePositionsWithTrades(positions, allTrades, jnCostCache = {}, summary = null, positionsFetchedAt = 0) {
  if (Array.isArray(allTrades) && allTrades.length > 0) {
    reconcileTradesWithPortfolio(allTrades, positions, summary, positionsFetchedAt);
  }
  if (!Array.isArray(positions) || positions.length === 0) return false;
  const todayStart = getTodayStartTimestamp();
  let costCacheMutated = false;

  for (const pos of positions) {
    const shortCode = normalizeStockCode(pos.stockCode || pos.stockId);
    if (!shortCode) {
      pos.openedAt = null;
      pos.isOpenedToday = false;
      continue;
    }

    if (pos.isCleared || (Number(pos.weight) || 0) <= 0) {
      pos.openedAt = null;
      pos.isOpenedToday = false;
      const closeTrade = findLatestCloseTrade(shortCode, allTrades);
      const hasTodayClose = Boolean(closeTrade?.tradeTime && closeTrade.tradeTime >= todayStart);
      pos.closedAt = hasTodayClose ? closeTrade.tradeTime : null;
      if (hasTodayClose && closeTrade.price && closeTrade.price !== '--') {
        pos.closePrice = closeTrade.price;
      }
      if (hasTodayClose && closeTrade.pl && isUnmaskedValue(String(closeTrade.pl))) {
        pos.closedPlScale = String(closeTrade.pl).trim();
      }
      pos.isClearedToday = resolveIsClearedToday(closeTrade, allTrades, positionsFetchedAt, todayStart);
      continue;
    }

    const { openTrade, hasSubsequentAdjustments } = findCurrentHoldingCycle(shortCode, allTrades);
    pos.openedAt = openTrade?.tradeTime || null;
    pos.isOpenedToday = Boolean(openTrade && openTrade.tradeTime >= todayStart);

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
  const byKey = new Map();
  const legacyKeyToCanonical = new Map();

  // 新抓取的记录优先（带 entrustNo 唯一键及最新成交状态），同时自动合并旧版无 entrustNo 的重复缓存记录
  for (const t of [...(incomingTrades || []), ...(existingTrades || [])]) {
    if (!t || !t.id) continue;
    const canonicalKey = legacyKeyToCanonical.get(t.id) || t.id;
    if (t.legacyId) {
      legacyKeyToCanonical.set(t.legacyId, canonicalKey);
    }

    const prev = byKey.get(canonicalKey);
    if (!prev) {
      byKey.set(canonicalKey, { ...t, id: canonicalKey });
    } else {
      byKey.set(canonicalKey, {
        ...t,
        ...prev,
        id: canonicalKey,
        legacyId: prev.legacyId || t.legacyId || null,
        stockName: isUnmaskedValue(prev.stockName)
          ? prev.stockName
          : (isUnmaskedValue(t.stockName) ? t.stockName : (prev.stockName || t.stockName)),
        industry: prev.industry || t.industry || '',
        dealNumber: prev.dealNumber || t.dealNumber || 0,
        tradeMoneyYuan: prev.tradeMoneyYuan || t.tradeMoneyYuan || 0,
        rawDirection: prev.rawDirection || t.rawDirection || null,
        rawTypeName: prev.rawTypeName || t.rawTypeName || '',
      });
    }
  }
  return [...byKey.values()]
    .sort((a, b) => (Number(b.tradeTime) || 0) - (Number(a.tradeTime) || 0))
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
    const marketValueYuan = (Number(item.marketValue) || 0) / 10000;
    const secuScale = Number(item.secuScale) || 0;
    const isCleared = secuScale === 0;
    const rawGainLoss = typeof item.gainLossScale === 'string' ? item.gainLossScale.trim() : '';
    const parsedGainLoss = parsePercentValue(rawGainLoss);
    const gainLossScale = parsedGainLoss !== null
      ? (rawGainLoss.endsWith('%') ? rawGainLoss : `${rawGainLoss}%`)
      : (rawGainLoss || '0%');

    let costBasis = null;
    let currentPrice = null;
    let dayChange = null;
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

      if (quote?.dayChange) {
        dayChange = quote.dayChange;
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
    } else if (quote) {
      // 当日已清仓个股同样复用批量行情中的现价与今日涨跌幅，供同构灰阶卡片展示
      if (quote.currentPrice > 0) {
        currentPrice = quote.currentPrice;
      }
      if (quote.dayChange) {
        dayChange = quote.dayChange;
      }
    }

    positions.push({
      stockId: item.stockId,
      stockCode: finalStockCode,
      stockName: stockName,
      industry: industry,
      weight: secuScale / 100,
      gainLoss: gainLossScale,
      dayChange: dayChange,
      totalGainLoss: totalGainLossYuan,
      marketValueYuan: marketValueYuan,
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
  if (!data || !data.detail || !Array.isArray(data.detail.list)) {
    return { trades: [], recentTrades: [], name: null, authorId: '', authorName: '' };
  }
  await ensureStockMetaLoaded();

  let name = null;
  let authorId = '';
  let authorName = '';
  if (data.detail.list.length > 0) {
    const firstTrade = data.detail.list[0];
    if (firstTrade.authorName && firstTrade.title) name = firstTrade.authorName + '的' + firstTrade.title;
    for (const item of data.detail.list) {
      if (!authorId) authorId = normalizeAuthorId(item?.authorId);
      if (!authorName && typeof item?.authorName === 'string' && item.authorName.trim()) {
        authorName = item.authorName.trim();
      }
      if (authorId && authorName) break;
    }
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
    // 过滤已撤单或废单记录，防止误触发交易提醒与污染记录
    const dealNumber = Number(item.dealNumber) || 0;
    const entrustAmt = Number(item.entrustAmt) || 0;
    const cancelAmt = Number(item.cancleAmt) || 0;
    const statusMsg = String(item.statusMsg || '').trim();
    if (dealNumber <= 0 && ((entrustAmt > 0 && cancelAmt >= entrustAmt) || /撤|废/.test(statusMsg))) {
      continue;
    }

    const tradeTime = Number(item.tradeTime || item.dealTime || item.entrustTime) || 0;
    if (tradeTime <= 0) continue;

    const shortCode = normalizeStockCode(item.stockId);
    const inferredFullCode = formatFullStockCode(shortCode, item.stockId, item.market);
    let stockInfo = stockInfoCache[shortCode];
    if (!stockInfo?.name && shortCode) {
      stockInfo = await fetchStockInfo(shortCode, item.stockId, item.market);
    }

    const tradeTypeName = String(item.tradeTypeName || '').trim();
    const numericTradeType = Number(item.tradeType);
    let rawDirection = 'other';
    if (numericTradeType === 1 || /买|建仓|加仓/.test(tradeTypeName)) {
      rawDirection = 'buy';
    } else if (numericTradeType === 2 || /卖|减仓|清仓/.test(tradeTypeName)) {
      rawDirection = 'sell';
    }

    const hasApiBefore = item.beforeScale !== undefined && item.beforeScale !== null && item.beforeScale !== '';
    const hasApiAfter = item.afterScale !== undefined && item.afterScale !== null && item.afterScale !== '';
    const apiBeforeScale = hasApiBefore ? Number(item.beforeScale) : null;
    const apiAfterScale = hasApiAfter ? Number(item.afterScale) : null;

    // 初始分类（随后在 reconcileTradesWithPortfolio 中结合持仓股数与资产精确校准为 建仓/加仓/减仓/清仓）
    let tradeCategory = 'other';
    let displayType = tradeTypeName || '调仓';
    if (rawDirection === 'buy') {
      tradeCategory = tradeTypeName === '加仓' || (apiBeforeScale && apiBeforeScale > 0) ? 'add' : 'open';
      displayType = tradeCategory === 'add' ? '加仓' : '建仓';
    } else if (rawDirection === 'sell') {
      if (tradeTypeName === '清仓' || (apiAfterScale !== null && apiAfterScale <= 1 && (apiBeforeScale || 0) > 0)) {
        tradeCategory = 'close';
        displayType = '清仓';
      } else {
        tradeCategory = 'reduce';
        displayType = '减仓';
      }
    }

    const resolvedCode = stockInfo?.code || inferredFullCode || shortCode;
    const rawDealInt = Number(item.dealPrice) || 0;
    const rawEntrustInt = Number(item.entrustPrice) || 0;
    let numericPrice = 0;
    let priceHintStr = null;

    if (isUnmaskedValue(item.dealPriceStr) && parseFloat(item.dealPriceStr) > 0) {
      numericPrice = parseFloat(item.dealPriceStr);
      priceHintStr = item.dealPriceStr;
    } else if (rawDealInt > 0) {
      numericPrice = rawDealInt / 10000;
    } else if (rawEntrustInt > 0) {
      numericPrice = rawEntrustInt / 10000;
    }

    const useThreeDec = isThreeDecimalSecurity(resolvedCode, stockInfo?.secType, priceHintStr) ||
      ((rawDealInt || rawEntrustInt) % 100 !== 0);
    const priceDecimals = useThreeDec ? 3 : 2;
    const formattedPrice = numericPrice > 0 ? numericPrice.toFixed(priceDecimals) : '--';
    const unmaskedName = isUnmaskedValue(item.secuName) ? item.secuName.trim() : '';

    // 优先使用官方唯一委托单号 entrustNo 生成稳定 ID，同时保留 legacyId 兼容旧去重记录
    const entrustNo = item.entrustNo !== undefined && item.entrustNo !== null && String(item.entrustNo).trim() !== ''
      ? String(item.entrustNo).trim()
      : '';
    const legacyId = `${jinNangId}-${item.stockId}-${tradeTime}`;
    const canonicalId = entrustNo ? `${jinNangId}-${entrustNo}` : legacyId;

    const trade = {
      id: canonicalId,
      legacyId,
      entrustNo: entrustNo || null,
      seqIdx: Number(item.idx) || 0,
      stockId: item.stockId,
      stockCode: resolvedCode,
      stockName: unmaskedName || stockInfo?.name || '未知',
      industry: stockInfo?.ind_name || '',
      rawDirection,
      rawTypeName: tradeTypeName,
      tradeType: displayType,
      tradeCategory,
      tradeTime,
      price: formattedPrice,
      dealNumber: dealNumber || entrustAmt || 0,
      tradeMoneyYuan: (Number(item.tradeMoney) || 0) / 10000,
      apiBeforeScale,
      apiAfterScale,
      tradeScale: item.tradeScale || null,
      beforeScale: apiBeforeScale ?? 0,
      afterScale: apiAfterScale ?? 0,
      pl: item.plScale || null,
      authorId: normalizeAuthorId(item.authorId),
      authorName: item.authorName,
      title: item.title,
    };

    recentTrades.push(trade);
    if (tradeTime >= todayStart) {
      todayTrades.push(trade);
    }
  }

  await persistStockMetaCache();
  return { trades: todayTrades, recentTrades, name, authorId, authorName };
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
        console.warn('[StockMeta] 加载缓存失败:', e);
      } finally {
        stockMetaLoadPromise = null;
      }
    })();
  }
  await stockMetaLoadPromise;
}

async function persistStockMetaCache() {
  if (!stockMetaDirty) return;
  if (!stockMetaLoaded) {
    await ensureStockMetaLoaded();
  }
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
      console.warn('[StockMeta] 保存缓存失败:', e);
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

    const name = fields[1].trim().replace(/\s+/g, '');
    if (!name) continue;

    const rawCurrent = parseFloat(fields[3]);
    const prevClose = parseFloat(fields[4]);
    const currentPrice = rawCurrent > 0 ? rawCurrent : (prevClose > 0 ? prevClose : null);
    const fullCode = prefix + shortCode;

    const rawDayChgPct = parseFloat(fields[32]);
    let dayChange = null;
    if (Number.isFinite(rawDayChgPct)) {
      dayChange = (rawDayChgPct > 0 ? '+' : '') + rawDayChgPct.toFixed(2) + '%';
    } else if (rawCurrent > 0 && prevClose > 0) {
      const calcPct = ((rawCurrent - prevClose) / prevClose) * 100;
      dayChange = (calcPct > 0 ? '+' : '') + calcPct.toFixed(2) + '%';
    }

    quotes[fullCode] = {
      code: fullCode,
      shortCode,
      name,
      currentPrice,
      dayChange,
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
    const controller = new AbortController();
    const timeoutId = setTimeout(() => controller.abort(), CONFIG.QUOTE_TIMEOUT);
    try {
      const response = await fetch(url, {
        cache: 'no-store',
        credentials: 'omit',
        signal: controller.signal,
      });

      if (!response.ok) {
        ok = false;
        continue;
      }

      const buffer = await response.arrayBuffer();
      const text = new TextDecoder('gb18030').decode(buffer);
      Object.assign(allQuotes, parseTencentQuoteText(text));
    } catch (error) {
      ok = false;
      console.warn('[TencentQuote] 请求失败:', error?.message || error);
    } finally {
      clearTimeout(timeoutId);
    }
  }

  return { ok, quotes: allQuotes };
}

async function fetchStockInfoFromEastmoney(shortCode) {
  const controller = new AbortController();
  const timeoutId = setTimeout(() => controller.abort(), CONFIG.QUOTE_TIMEOUT);
  try {
    const url = `${CONFIG.EASTMONEY_SUGGEST_API}?input=${encodeURIComponent(shortCode)}&type=14&count=5`;
    const response = await fetch(url, {
      cache: 'no-store',
      credentials: 'omit',
      signal: controller.signal,
    });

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
      name: hit.Name.trim().replace(/\s+/g, ''),
    });
    return stockInfoCache[shortCode] || null;
  } catch (error) {
    console.warn('[EastmoneySuggest] 请求失败:', shortCode, error?.message || error);
    return null;
  } finally {
    clearTimeout(timeoutId);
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
// 多通道交易通知（系统通知 + 扩展角标 + 侧边栏实时提醒条）
// ============================================

function formatNotificationTitle(trade, jinNang) {
  const jnName = String(jinNang?.name || '').trim() || `锦囊 ${jinNang?.id || ''}`.trim();
  const author = String(trade?.authorName || '').trim();
  if (!author || jnName.startsWith(author)) {
    return jnName;
  }
  return `${author} · ${jnName}`;
}

function getNotificationPermissionLevel() {
  return new Promise((resolve) => {
    if (!chrome?.notifications?.getPermissionLevel) {
      resolve('granted');
      return;
    }
    try {
      chrome.notifications.getPermissionLevel((level) => {
        void chrome.runtime?.lastError;
        resolve(level || 'granted');
      });
    } catch (_) {
      resolve('granted');
    }
  });
}

async function syncActionBadgeFromStorage() {
  try {
    const todayStart = getTodayStartTimestamp();
    const data = await chrome.storage.local.get(['unreadTradeAlerts']);
    const list = Array.isArray(data.unreadTradeAlerts)
      ? data.unreadTradeAlerts.filter(a => a && (Number(a.tradeTime) || 0) >= todayStart)
      : [];
    await updateActionBadgeCount(list.length);
  } catch (_) {}
}

async function updateActionBadgeCount(count) {
  if (!chrome?.action?.setBadgeText) return;
  try {
    const num = Math.max(0, Number(count) || 0);
    if (num > 0) {
      await chrome.action.setBadgeBackgroundColor({ color: '#dc2626' });
      if (chrome.action.setBadgeTextColor) {
        await chrome.action.setBadgeTextColor({ color: '#ffffff' }).catch(() => {});
      }
      await chrome.action.setBadgeText({ text: num > 99 ? '99+' : String(num) });
    } else {
      await chrome.action.setBadgeText({ text: '' });
    }
  } catch (_) {}
}

async function clearUnreadAlerts(alertId = null) {
  let nextAlerts = [];
  await withStorageLock(async () => {
    const todayStart = getTodayStartTimestamp();
    const data = await chrome.storage.local.get(['unreadTradeAlerts']);
    const existing = Array.isArray(data.unreadTradeAlerts)
      ? data.unreadTradeAlerts.filter(a => a && (Number(a.tradeTime) || 0) >= todayStart)
      : [];
    nextAlerts = alertId
      ? existing.filter(a => String(a.id) !== String(alertId))
      : [];
    await chrome.storage.local.set({ unreadTradeAlerts: nextAlerts });
  });
  await updateActionBadgeCount(nextAlerts.length);
  notifyDataUpdated();
  return nextAlerts;
}

async function createSystemNotification({ notificationId, title, message }) {
  if (!chrome?.notifications?.create) return false;
  const iconUrl = chrome.runtime?.getURL
    ? chrome.runtime.getURL('images/icon-128.png')
    : 'images/icon-128.png';

  return new Promise((resolve) => {
    let settled = false;
    let fallbackTimer = null;
    const finish = (ok) => {
      if (settled) return;
      settled = true;
      if (fallbackTimer !== null) clearTimeout(fallbackTimer);
      resolve(ok);
    };
    fallbackTimer = setTimeout(() => finish(false), 5000);

    try {
      // 注意：不设置 requireInteraction: true，避免 macOS Chrome 将通知路由至未授权的 Helper (Alerts) 子进程导致被系统静默丢弃
      chrome.notifications.create(
        notificationId,
        {
          type: 'basic',
          iconUrl,
          title,
          message,
          priority: 2,
        },
        () => {
          if (chrome.runtime?.lastError) {
            console.warn('[通知] 系统通知创建失败:', chrome.runtime.lastError.message);
            finish(false);
          } else {
            finish(true);
          }
        }
      );
    } catch (error) {
      console.warn('[通知] 系统通知异常:', error);
      finish(false);
    }
  });
}

async function sendTradeNotification(trade, jinNang) {
  const title = formatNotificationTitle(trade, jinNang);
  const codeSuffix = trade.stockCode ? ` (${trade.stockCode})` : '';
  const message = `${trade.tradeType || '调仓'} ${trade.stockName || '未知'}${codeSuffix}  ¥${trade.price || '--'}`;
  const safeCode = encodeURIComponent(String(trade.stockCode || ''));
  const notificationId = `ykt-trade::${safeCode}::${trade.id}::${Date.now()}`;

  console.log('[通知] 推送调仓通知:', title, '|', message);
  return createSystemNotification({ notificationId, title, message });
}

async function dispatchTradeAlerts(pendingNotifications) {
  if (!Array.isArray(pendingNotifications) || pendingNotifications.length === 0) return;

  const todayStart = getTodayStartTimestamp();
  const newAlerts = pendingNotifications.map(({ trade, jinNang }) => ({
    id: String(trade.id),
    jinNangId: String(jinNang.id),
    jinNangName: formatNotificationTitle(trade, jinNang),
    tradeType: trade.tradeType || '调仓',
    tradeCategory: trade.tradeCategory || 'other',
    stockCode: trade.stockCode || '',
    stockName: trade.stockName || '未知',
    price: trade.price || '--',
    tradeTime: Number(trade.tradeTime) || Date.now(),
  }));

  let totalUnread = 0;
  await withStorageLock(async () => {
    const data = await chrome.storage.local.get(['unreadTradeAlerts']);
    const existing = Array.isArray(data.unreadTradeAlerts)
      ? data.unreadTradeAlerts.filter(a => a && (Number(a.tradeTime) || 0) >= todayStart)
      : [];
    const byId = new Map();
    for (const item of [...newAlerts, ...existing]) {
      if (item && item.id && !byId.has(item.id)) {
        byId.set(item.id, item);
      }
    }
    const merged = [...byId.values()]
      .sort((a, b) => (b.tradeTime || 0) - (a.tradeTime || 0))
      .slice(0, CONFIG.MAX_UNREAD_ALERTS);
    totalUnread = merged.length;
    await chrome.storage.local.set({ unreadTradeAlerts: merged });
  });

  await updateActionBadgeCount(totalUnread);

  // 立即广播给已打开的 Side Panel（弹出应用内横幅 + 提示音）
  chrome.runtime.sendMessage({
    type: 'NEW_TRADE_ALERTS',
    alerts: newAlerts,
  }).catch(() => {});

  // 同时发送操作系统级桌面通知
  for (const item of pendingNotifications) {
    await sendTradeNotification(item.trade, item.jinNang);
  }
}

// ============================================
// 多投顾共识持仓计算（严格基于官方 authorId 按人去重）与变动提醒
// ============================================

function normalizeAuthorId(rawId) {
  if (rawId === null || rawId === undefined) return '';
  const str = String(rawId).trim();
  if (!str || str === '0' || str === 'null' || str === 'undefined') return '';
  return str;
}

function resolveConsensusMinAuthors(settings) {
  const n = Number(settings?.consensusMinAuthors);
  if (Number.isInteger(n) && n >= 2 && n <= 10) {
    return n;
  }
  return CONFIG.DEFAULT_CONSENSUS_MIN_AUTHORS;
}

/**
 * 严格仅从有看投官方 API 字段 (Summary.detail.authorId / TradePage.list[].authorId) 解析作者身份，
 * 绝不从锦囊名称猜测作者，也绝不把 jinNangId 当作独立作者。
 */
function resolveStrictAuthorIdentity(jinNang, jnCache) {
  const jnId = String(jinNang?.id ?? '').trim();
  const summary = jnCache?.summary || null;
  const allTrades = (jnCache?.recentTrades?.length ? jnCache.recentTrades : jnCache?.trades) || [];

  let authorId =
    normalizeAuthorId(jnCache?.authorId) ||
    normalizeAuthorId(summary?.authorId) ||
    normalizeAuthorId(jinNang?.authorId);

  let authorName =
    (typeof jnCache?.authorName === 'string' && jnCache.authorName.trim()) ||
    (typeof summary?.authorName === 'string' && summary.authorName.trim()) ||
    (typeof jinNang?.authorName === 'string' && jinNang.authorName.trim()) ||
    '';

  if (!authorId || !authorName) {
    for (const t of allTrades) {
      if (!t) continue;
      if (!authorId) authorId = normalizeAuthorId(t.authorId);
      if (!authorName && typeof t.authorName === 'string' && t.authorName.trim()) {
        authorName = t.authorName.trim();
      }
      if (authorId && authorName) break;
    }
  }

  if (!authorId) {
    return null;
  }

  return {
    authorKey: `id:${authorId}`,
    authorId,
    authorName: authorName || `投顾 #${authorId}`,
    jinNangName: jinNang?.name || `锦囊 ${jnId}`,
  };
}

function hasCachedPositionsSnapshot(jnCache) {
  if (!jnCache || typeof jnCache !== 'object') return false;
  if (Number(jnCache.positionsFetchedAt) > 0) return true;
  // 兼容旧版 v2.0.0 尚未写入 positionsFetchedAt 的存量缓存（仅有 fetchedAt + positions）
  return Number(jnCache.fetchedAt) > 0 && Array.isArray(jnCache.positions) && jnCache.positions.length > 0;
}

function collectJinNangsMissingAuthorId(jinNangList, cache, { ignoreCooldown = false } = {}) {
  const now = Date.now();
  const missing = [];
  for (const jinNang of (jinNangList || [])) {
    const jnId = String(jinNang?.id ?? '').trim();
    if (!jnId) continue;
    const jnCache = cache?.[jnId];
    // 仅对已有持仓快照（兼容 v2.0.0 与新版缓存）但尚无官方 authorId 的锦囊做静默回填
    if (!hasCachedPositionsSnapshot(jnCache)) continue;
    if (resolveStrictAuthorIdentity(jinNang, jnCache)) continue;
    if (!ignoreCooldown) {
      const lastTry = authorBackfillAttemptAt.get(jnId) || 0;
      if (now - lastTry < CONFIG.HEAL_RETRY_COOLDOWN_MS) continue;
    }
    missing.push(jnId);
  }
  return missing;
}

function scheduleAuthorMetaBackfill(jinNangIds) {
  if (isAuthorBackfillInFlight || !Array.isArray(jinNangIds) || jinNangIds.length === 0) return;
  isAuthorBackfillInFlight = true;

  const now = Date.now();
  if (authorBackfillAttemptAt.size > CONFIG.MAX_STOCK_META_ENTRIES) {
    authorBackfillAttemptAt.clear();
  }
  for (const id of jinNangIds) {
    authorBackfillAttemptAt.set(String(id), now);
  }

  (async () => {
    try {
      const yktToken = await getSavedYktToken();
      let backfilledAny = false;

      for (const rawId of jinNangIds) {
        const jnId = String(rawId).trim();
        if (!jnId) continue;
        const res = await fetchYktApi('/JinNang/Data/Summary', { jinNangId: jnId }, { yktToken });
        if (res.ok) {
          await enqueueInterceptedData('Summary', jnId, res.data);
          backfilledAny = true;
        }
      }

      // 即使个别已失效锦囊回填失败，也在本轮回填结束后放行基线建立，避免长期阻塞
      await reconcileConsensusAndNotify({ allowPartialBaseline: true });
      if (backfilledAny) {
        notifyDataUpdated();
      }
    } catch (e) {
      console.warn('[AuthorBackfill] 后台回填官方 authorId 异常:', e);
    } finally {
      isAuthorBackfillInFlight = false;
    }
  })();
}

function collectJinNangsMissingYtdYield(jinNangList, cache, { ignoreCooldown = false } = {}) {
  const now = Date.now();
  const { year: currentYear } = getBeijingYearInfo(now);
  const missing = [];

  for (const jinNang of (jinNangList || [])) {
    const jnId = String(jinNang?.id ?? '').trim();
    if (!jnId) continue;
    // 正在刷新或已排队的锦囊本身会并发拉取 Yieldlist，无需重复触发回填
    if (
      String(refreshQueue.currentJinNangId ?? '') === jnId ||
      refreshQueue.queue.some(id => String(id) === jnId)
    ) {
      continue;
    }
    const jnCache = cache?.[jnId];
    const hasCachedData = Boolean(
      jnCache && (jnCache.summary || jnCache.fetchedAt > 0 || hasCachedPositionsSnapshot(jnCache))
    );
    if (!hasCachedData) continue;

    const hasCurrentYearYtd = Boolean(
      jnCache.summary &&
      typeof jnCache.summary.ytdYield === 'string' &&
      jnCache.summary.ytdYield.trim() &&
      Number(jnCache.summary.ytdYear) === currentYear
    );
    if (hasCurrentYearYtd) continue;

    if (!ignoreCooldown) {
      const lastTry = ytdBackfillAttemptAt.get(jnId) || 0;
      if (now - lastTry < CONFIG.HEAL_RETRY_COOLDOWN_MS) continue;
    }
    missing.push(jnId);
  }
  return missing;
}

function scheduleYtdYieldBackfill(jinNangIds) {
  if (isYtdBackfillInFlight || !Array.isArray(jinNangIds) || jinNangIds.length === 0) return;
  isYtdBackfillInFlight = true;

  const now = Date.now();
  const { startYmd } = getBeijingYearInfo(now);
  if (ytdBackfillAttemptAt.size > CONFIG.MAX_STOCK_META_ENTRIES) {
    ytdBackfillAttemptAt.clear();
  }
  for (const id of jinNangIds) {
    ytdBackfillAttemptAt.set(String(id), now);
  }

  (async () => {
    try {
      const yktToken = await getSavedYktToken();
      let backfilledAny = false;

      for (const rawId of jinNangIds) {
        const jnId = String(rawId).trim();
        if (!jnId) continue;
        const res = await fetchYktApi(
          '/JinNang/Data/Yieldlist',
          { jinNangId: jnId, range: startYmd, type: 1, pageSize: 1000 },
          { yktToken }
        );
        if (res.ok) {
          await enqueueInterceptedData('Yieldlist', jnId, res.data);
          backfilledAny = true;
        }
      }

      if (backfilledAny) {
        notifyDataUpdated();
      }
    } catch (e) {
      console.warn('[YtdBackfill] 后台回填今年以来收益异常:', e);
    } finally {
      isYtdBackfillInFlight = false;
    }
  })();
}

function buildAuthorIdentityMap(jinNangList, cache) {
  const resolved = new Map();
  for (const jinNang of (jinNangList || [])) {
    const jnId = String(jinNang?.id ?? '').trim();
    if (!jnId) continue;
    const identity = resolveStrictAuthorIdentity(jinNang, cache?.[jnId]);
    if (identity) {
      resolved.set(jnId, identity);
    }
  }
  return resolved;
}

function resolveEffectivePositionCost(pos) {
  let cost = Number(pos?.costBasis);
  cost = Number.isFinite(cost) && cost > 0 ? cost : null;
  const currentPrice = Number(pos?.currentPrice);
  const parsedGain = parsePercentValue(pos?.gainLoss);

  if (
    !pos?.hasExactCostBasis &&
    Number.isFinite(currentPrice) &&
    currentPrice > 0 &&
    cost !== null &&
    parsedGain !== null &&
    parsedGain !== 0 &&
    (currentPrice - cost) * parsedGain < 0
  ) {
    cost = calculateCostBasis(currentPrice, pos.gainLoss, {
      stockCode: pos.stockCode,
      priceHint: currentPrice,
    }) ?? cost;
  }

  if (cost === null && Number.isFinite(currentPrice) && currentPrice > 0 && parsedGain !== null) {
    cost = calculateCostBasis(currentPrice, pos.gainLoss, {
      stockCode: pos.stockCode,
      priceHint: currentPrice,
    });
  }
  return cost;
}

function roundPriceForSecurity(price, stockCode) {
  if (!Number.isFinite(price) || price <= 0) return null;
  const factor = isThreeDecimalSecurity(stockCode, '', null) ? 1000 : 100;
  return Math.round(price * factor) / factor;
}

function collectActiveHoldersByStock(jinNangList, cache) {
  const authorMap = buildAuthorIdentityMap(jinNangList, cache);
  const byStock = new Map();

  for (const jinNang of (jinNangList || [])) {
    const jnId = String(jinNang?.id ?? '').trim();
    if (!jnId) continue;
    const jnCache = cache?.[jnId];
    const positions = jnCache?.positions;
    if (!Array.isArray(positions) || positions.length === 0) continue;

    const author = authorMap.get(jnId);
    // 无官方 authorId 的锦囊绝不猜名或伪造身份，待 Summary 回填 authorId 后再纳入共识
    if (!author) continue;

    for (const pos of positions) {
      if (!pos || pos.isCleared || (Number(pos.weight) || 0) <= 0) continue;
      const shortCode = normalizeStockCode(pos.stockCode || pos.stockId);
      if (!shortCode) continue;

      let stockBucket = byStock.get(shortCode);
      if (!stockBucket) {
        stockBucket = {
          shortCode,
          stockCode: pos.stockCode || formatFullStockCode(shortCode, pos.stockId),
          stockName: isUnmaskedValue(pos.stockName) ? pos.stockName.trim() : '未知',
          industry: isUnmaskedValue(pos.industry) ? pos.industry.trim() : '',
          currentPrice: Number(pos.currentPrice) > 0 ? Number(pos.currentPrice) : null,
          dayChange: pos.dayChange || null,
          authorsMap: new Map(),
        };
        byStock.set(shortCode, stockBucket);
      } else {
        if (!isUnmaskedValue(stockBucket.stockName) && isUnmaskedValue(pos.stockName)) {
          stockBucket.stockName = pos.stockName.trim();
        }
        if (!stockBucket.industry && isUnmaskedValue(pos.industry)) {
          stockBucket.industry = pos.industry.trim();
        }
        if ((!stockBucket.currentPrice || stockBucket.currentPrice <= 0) && Number(pos.currentPrice) > 0) {
          stockBucket.currentPrice = Number(pos.currentPrice);
        }
        if (!stockBucket.dayChange && pos.dayChange) {
          stockBucket.dayChange = pos.dayChange;
        }
      }

      let authorEntry = stockBucket.authorsMap.get(author.authorKey);
      if (!authorEntry) {
        authorEntry = {
          authorKey: author.authorKey,
          authorName: author.authorName,
          holdings: [],
        };
        stockBucket.authorsMap.set(author.authorKey, authorEntry);
      }

      authorEntry.holdings.push({
        jinNangId: jnId,
        jinNangName: author.jinNangName,
        weight: Number(pos.weight) || 0,
        marketValueYuan: Number(pos.marketValueYuan) || 0,
        totalGainLoss: Number.isFinite(Number(pos.totalGainLoss)) ? Number(pos.totalGainLoss) : null,
        currentPrice: Number(pos.currentPrice) > 0 ? Number(pos.currentPrice) : null,
        costBasis: resolveEffectivePositionCost(pos),
        gainLossNum: parsePercentValue(pos.gainLoss),
        gainLossRaw: pos.gainLoss || null,
      });
    }
  }

  return byStock;
}

function summarizeAuthorHoldings(authorEntry, stockCode, fallbackCurrentPrice) {
  const holdings = authorEntry.holdings || [];
  const jinNangNames = holdings.map(h => h.jinNangName).filter(Boolean);
  const currentPrice = holdings.find(h => h.currentPrice > 0)?.currentPrice || fallbackCurrentPrice || null;

  // 若同一位作者在多个锦囊均持有该股，按市值（缺市值时按仓位）加权计算该作者综合成本与盈亏
  let costNumSum = 0;
  let costDenSum = 0;
  let mvSum = 0;
  let pnlSum = 0;
  let allHaveMvAndPnl = holdings.length > 0;
  let pctNumSum = 0;
  let pctDenSum = 0;
  let maxWeight = 0;

  for (const h of holdings) {
    if (h.weight > maxWeight) maxWeight = h.weight;
    const w = h.marketValueYuan > 0 ? h.marketValueYuan : (h.weight > 0 ? h.weight : 1);

    if (h.costBasis !== null && h.costBasis > 0) {
      costNumSum += h.costBasis * w;
      costDenSum += w;
    }

    if (h.marketValueYuan > 0 && h.totalGainLoss !== null) {
      mvSum += h.marketValueYuan;
      pnlSum += h.totalGainLoss;
    } else {
      allHaveMvAndPnl = false;
    }

    if (h.gainLossNum !== null) {
      pctNumSum += h.gainLossNum * w;
      pctDenSum += w;
    }
  }

  const avgCost = costDenSum > 0 ? roundPriceForSecurity(costNumSum / costDenSum, stockCode) : null;

  let gainLossNum = null;
  if (holdings.length === 1 && holdings[0].gainLossNum !== null) {
    gainLossNum = holdings[0].gainLossNum;
  } else if (allHaveMvAndPnl && mvSum > 0 && (mvSum - pnlSum) > 0) {
    gainLossNum = (pnlSum / (mvSum - pnlSum)) * 100;
  } else if (pctDenSum > 0) {
    gainLossNum = pctNumSum / pctDenSum;
  } else if (currentPrice > 0 && avgCost > 0) {
    gainLossNum = ((currentPrice - avgCost) / avgCost) * 100;
  }

  let pnlState = 'unknown';
  let gainLoss = '--';
  if (gainLossNum !== null && Number.isFinite(gainLossNum)) {
    const rounded = Math.round(gainLossNum * 100) / 100;
    if (Math.abs(rounded) < 1e-6) {
      pnlState = 'flat';
      gainLoss = '0.00%';
    } else if (rounded > 0) {
      pnlState = 'profit';
      gainLoss = `+${rounded.toFixed(2)}%`;
    } else {
      pnlState = 'loss';
      gainLoss = `${rounded.toFixed(2)}%`;
    }
  }

  return {
    authorKey: authorEntry.authorKey,
    authorName: authorEntry.authorName,
    jinNangCount: holdings.length,
    jinNangNames,
    costBasis: avgCost,
    gainLoss,
    gainLossNum: gainLossNum !== null && Number.isFinite(gainLossNum) ? Math.round(gainLossNum * 100) / 100 : null,
    pnlState,
    isProfit: pnlState === 'profit',
    weight: Math.round(maxWeight * 100) / 100,
  };
}

function computeConsensusHoldings(jinNangList, cache, minAuthors = CONFIG.DEFAULT_CONSENSUS_MIN_AUTHORS, prevStocksMap = null) {
  const byStock = collectActiveHoldersByStock(jinNangList, cache);
  const results = [];

  for (const bucket of byStock.values()) {
    if (bucket.authorsMap.size < minAuthors) continue;

    const authors = [...bucket.authorsMap.values()]
      .map(entry => summarizeAuthorHoldings(entry, bucket.stockCode, bucket.currentPrice))
      .sort((a, b) => {
        const aScore = a.gainLossNum !== null ? a.gainLossNum : -Infinity;
        const bScore = b.gainLossNum !== null ? b.gainLossNum : -Infinity;
        if (bScore !== aScore) return bScore - aScore;
        return a.authorName.localeCompare(b.authorName, 'zh-CN');
      });

    let profitAuthorCount = 0;
    let lossAuthorCount = 0;
    let flatAuthorCount = 0;
    let costSum = 0;
    let costCount = 0;

    for (const a of authors) {
      if (a.pnlState === 'profit') profitAuthorCount += 1;
      else if (a.pnlState === 'loss') lossAuthorCount += 1;
      else if (a.pnlState === 'flat') flatAuthorCount += 1;
      if (a.costBasis !== null && a.costBasis > 0) {
        costSum += a.costBasis;
        costCount += 1;
      }
    }

    const avgCostBasis = costCount > 0
      ? roundPriceForSecurity(costSum / costCount, bucket.stockCode)
      : null;

    results.push({
      shortCode: bucket.shortCode,
      stockCode: bucket.stockCode,
      stockName: bucket.stockName,
      industry: bucket.industry,
      currentPrice: bucket.currentPrice,
      dayChange: bucket.dayChange,
      authorCount: authors.length,
      profitAuthorCount,
      lossAuthorCount,
      flatAuthorCount,
      avgCostBasis,
      authors,
      enteredAt: prevStocksMap?.[bucket.shortCode]?.enteredAt || null,
    });
  }

  results.sort((a, b) => {
    if (b.authorCount !== a.authorCount) return b.authorCount - a.authorCount;
    if (b.profitAuthorCount !== a.profitAuthorCount) return b.profitAuthorCount - a.profitAuthorCount;
    return a.stockCode.localeCompare(b.stockCode);
  });

  return results;
}

function buildConsensusSnapshot(consensusList, prevStocks = {}, minAuthors = CONFIG.DEFAULT_CONSENSUS_MIN_AUTHORS, now = Date.now()) {
  const stocks = {};
  for (const item of consensusList) {
    stocks[item.shortCode] = {
      shortCode: item.shortCode,
      stockCode: item.stockCode,
      stockName: item.stockName,
      currentPrice: item.currentPrice,
      authorCount: item.authorCount,
      authors: item.authors.map(a => ({
        authorKey: a.authorKey,
        authorName: a.authorName,
      })),
      enteredAt: prevStocks?.[item.shortCode]?.enteredAt || now,
    };
  }
  return {
    initialized: true,
    authorIdentityMode: 'authorId',
    minAuthors,
    stocks,
    updatedAt: now,
  };
}

function formatPriceForAlert(price, stockCode) {
  const num = Number(price);
  if (!Number.isFinite(num) || num <= 0) return '--';
  const shortCode = normalizeStockCode(stockCode);
  const secType = stockInfoCache[shortCode]?.secType || '';
  const decimals = isThreeDecimalSecurity(stockCode, secType, null) ? 3 : 2;
  return num.toFixed(decimals);
}

async function sendConsensusNotification(event) {
  const codeSuffix = event.stockCode ? ` (${event.stockCode})` : '';
  const priceStr = formatPriceForAlert(event.currentPrice, event.stockCode);
  let title;
  let message;

  if (event.changeType === 'added') {
    const names = (event.authorNames || []).join('、');
    title = `多投顾共识 · 新晋 ${event.authorCount}人持有`;
    message = `${event.stockName || '未知'}${codeSuffix}${priceStr !== '--' ? ` ¥${priceStr}` : ''}${names ? ` · ${names}` : ''}`;
  } else {
    const exited = (event.exitedAuthorNames || []).join('、');
    title = '多投顾共识 · 移出列表';
    const reasonPart = exited ? `（${exited}已退出）` : '';
    message = `${event.stockName || '未知'}${codeSuffix} 当前仅剩${event.remainingAuthorCount}人持有${reasonPart}`;
  }

  const safeCode = encodeURIComponent(String(event.stockCode || ''));
  const notificationId = `ykt-consensus::${safeCode}::${event.alertId}::${Date.now()}`;
  console.log('[共识通知] 推送共识变动通知:', title, '|', message);
  return createSystemNotification({ notificationId, title, message });
}

async function dispatchConsensusAlerts(events) {
  if (!Array.isArray(events) || events.length === 0) return;

  const now = Date.now();
  const todayStart = getTodayStartTimestamp(now);
  const newAlerts = events.map((ev) => {
    const isAdded = ev.changeType === 'added';
    const namesText = isAdded
      ? (ev.authorNames || []).join('、')
      : ((ev.exitedAuthorNames || []).length > 0
        ? `${ev.exitedAuthorNames.join('、')}已退出 · 剩${ev.remainingAuthorCount}人`
        : `仅剩${ev.remainingAuthorCount}人持有`);

    return {
      id: ev.alertId,
      alertKind: 'consensus',
      jinNangId: '__consensus__',
      jinNangName: namesText,
      tradeType: isAdded ? '新晋共识' : '退出共识',
      tradeCategory: isAdded ? 'consensus_add' : 'consensus_remove',
      stockCode: ev.stockCode || '',
      stockName: ev.stockName || '未知',
      price: formatPriceForAlert(ev.currentPrice, ev.stockCode),
      authorCount: isAdded ? ev.authorCount : ev.remainingAuthorCount,
      tradeTime: ev.timestamp || now,
    };
  });

  let totalUnread = 0;
  await withStorageLock(async () => {
    const data = await chrome.storage.local.get(['unreadTradeAlerts']);
    const existing = Array.isArray(data.unreadTradeAlerts)
      ? data.unreadTradeAlerts.filter(a => a && (Number(a.tradeTime) || 0) >= todayStart)
      : [];
    const byId = new Map();
    for (const item of [...newAlerts, ...existing]) {
      if (item && item.id && !byId.has(item.id)) {
        byId.set(item.id, item);
      }
    }
    const merged = [...byId.values()]
      .sort((a, b) => (b.tradeTime || 0) - (a.tradeTime || 0))
      .slice(0, CONFIG.MAX_UNREAD_ALERTS);
    totalUnread = merged.length;
    await chrome.storage.local.set({ unreadTradeAlerts: merged });
  });

  await updateActionBadgeCount(totalUnread);

  chrome.runtime.sendMessage({
    type: 'NEW_TRADE_ALERTS',
    alerts: newAlerts,
  }).catch(() => {});

  for (const ev of events) {
    await sendConsensusNotification(ev);
  }
}

async function reconcileConsensusAndNotify({ silent = false, allowPartialBaseline = false } = {}) {
  const pendingEvents = [];
  let stateChanged = false;
  let missingForBackfill = [];

  await withStorageLock(async () => {
    const data = await chrome.storage.local.get(['settings', 'jinNangList', 'jinNangCache', 'consensusState']);
    const jinNangList = data.jinNangList || [];
    const cache = data.jinNangCache || {};
    const minAuthors = resolveConsensusMinAuthors(data.settings);
    const prevState = data.consensusState && typeof data.consensusState === 'object' ? data.consensusState : null;
    const prevStocks = (prevState && prevState.stocks && typeof prevState.stocks === 'object') ? prevState.stocks : {};

    const hasAnyPositionsSnapshot = jinNangList.length === 0 ||
      jinNangList.some(jn => hasCachedPositionsSnapshot(cache[String(jn.id)]));
    if (!hasAnyPositionsSnapshot) {
      return;
    }

    const isAlreadyV2AuthorIdBaseline = Boolean(
      prevState?.initialized && prevState.authorIdentityMode === 'authorId'
    );
    const missingAuthorIds = collectJinNangsMissingAuthorId(jinNangList, cache, { ignoreCooldown: true });
    if (missingAuthorIds.length > 0) {
      missingForBackfill = collectJinNangsMissingAuthorId(jinNangList, cache);
      // 尚未完成 authorId 基线初始化/迁移且尚未尝试回填前，暂不写入残缺基线，避免回填完成后误发全量提醒
      if (!isAlreadyV2AuthorIdBaseline && !allowPartialBaseline) {
        return;
      }
    }

    const now = Date.now();
    const currentList = computeConsensusHoldings(jinNangList, cache, minAuthors, prevStocks);
    const nextState = buildConsensusSnapshot(currentList, prevStocks, minAuthors, now);

    // 首次建基线、身份标识升级迁移、阈值调整或显式静默模式：只保存快照，不触发误报通知
    const shouldDiffAndAlert = Boolean(
      !silent &&
      isAlreadyV2AuthorIdBaseline &&
      prevState.minAuthors === minAuthors
    );

    if (shouldDiffAndAlert) {
      const allActiveByStock = collectActiveHoldersByStock(jinNangList, cache);

      for (const item of currentList) {
        if (!prevStocks[item.shortCode]) {
          pendingEvents.push({
            alertId: `consensus-add-${item.shortCode}-${now}`,
            changeType: 'added',
            shortCode: item.shortCode,
            stockCode: item.stockCode,
            stockName: item.stockName,
            currentPrice: item.currentPrice,
            authorCount: item.authorCount,
            authorNames: item.authors.map(a => a.authorName),
            timestamp: now,
          });
        }
      }

      for (const [shortCode, prevItem] of Object.entries(prevStocks)) {
        if (!nextState.stocks[shortCode]) {
          const remainingBucket = allActiveByStock.get(shortCode);
          const remainingKeySet = new Set(remainingBucket ? [...remainingBucket.authorsMap.keys()] : []);
          const exitedAuthorNames = (prevItem.authors || [])
            .filter(a => a && !remainingKeySet.has(a.authorKey))
            .map(a => a.authorName)
            .filter(Boolean);

          pendingEvents.push({
            alertId: `consensus-remove-${shortCode}-${now}`,
            changeType: 'removed',
            shortCode,
            stockCode: remainingBucket?.stockCode || prevItem.stockCode || formatFullStockCode(shortCode),
            stockName: (remainingBucket && isUnmaskedValue(remainingBucket.stockName))
              ? remainingBucket.stockName
              : (prevItem.stockName || '未知'),
            currentPrice: remainingBucket?.currentPrice || prevItem.currentPrice || null,
            remainingAuthorCount: remainingKeySet.size,
            exitedAuthorNames,
            timestamp: now,
          });
        }
      }
    }

    const prevSig = JSON.stringify({
      initialized: Boolean(prevState?.initialized),
      authorIdentityMode: prevState?.authorIdentityMode || '',
      minAuthors: prevState?.minAuthors,
      stocks: prevStocks,
    });
    const nextSig = JSON.stringify({
      initialized: nextState.initialized,
      authorIdentityMode: nextState.authorIdentityMode,
      minAuthors: nextState.minAuthors,
      stocks: nextState.stocks,
    });

    if (prevSig !== nextSig) {
      await chrome.storage.local.set({ consensusState: nextState });
      stateChanged = true;
    }
  });

  if (missingForBackfill.length > 0) {
    scheduleAuthorMetaBackfill(missingForBackfill);
  }
  if (pendingEvents.length > 0) {
    await dispatchConsensusAlerts(pendingEvents);
  }
  if (stateChanged || pendingEvents.length > 0) {
    notifyDataUpdated();
  }
}

chrome.notifications.onClicked.addListener(async (notificationId) => {
  try {
    chrome.notifications.clear(notificationId, () => {
      void chrome.runtime?.lastError;
    });
    if (
      typeof notificationId === 'string' &&
      (notificationId.startsWith('ykt-trade::') || notificationId.startsWith('ykt-consensus::'))
    ) {
      const parts = notificationId.split('::');
      const stockCode = decodeURIComponent(parts[1] || '');
      const alertId = parts[2] || null;
      await clearUnreadAlerts(alertId);
      if (stockCode) {
        await openStockPage(stockCode);
      }
    }
  } catch (e) {
    console.warn('[通知] 点击处理异常:', e);
  }
});

// ============================================
// 服务器健康状态
// ============================================

async function syncServerHealthFromMap() {
  const data = await chrome.storage.local.get(['jinNangList']);
  const validIds = new Set((data.jinNangList || []).map(jn => String(jn.id)));
  let activeWarning = null;

  for (const warningMap of [apiWarningByJinNang, quoteWarningByJinNang]) {
    for (const [jnId, msg] of warningMap.entries()) {
      if (!validIds.has(String(jnId))) {
        warningMap.delete(jnId);
        continue;
      }
      if (msg && !activeWarning) {
        activeWarning = msg;
      }
    }
  }

  if (activeWarning) {
    await updateServerHealth({ ok: false, message: activeWarning });
  } else {
    await updateServerHealth({ ok: true });
  }
}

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
  let replied = false;
  const safeReply = (payload) => {
    if (replied) return;
    replied = true;
    try {
      sendResponse(payload);
    } catch (_) {}
  };

  try {
    if (!message || typeof message !== 'object') {
      safeReply({ error: 'Invalid message' });
      return;
    }
    await ensureInitialized();
    switch (message.type) {
      case 'GET_DATA':
        safeReply(await getAllData());
        break;
      case 'UPDATE_SETTINGS':
        await updateSettings(message.settings);
        safeReply({ success: true });
        break;
      case 'ADD_JINNANG':
        safeReply(await addJinNang(message.jinNangId));
        break;
      case 'REMOVE_JINNANG':
        await removeJinNang(message.jinNangId);
        safeReply({ success: true });
        break;
      case 'REORDER_JINNANG':
        safeReply(await reorderJinNangList(message.orderedIds));
        break;
      case 'FORCE_REFRESH':
        await triggerFullRefresh({ force: true });
        safeReply({ success: true });
        break;
      case 'REFRESH_SINGLE':
        addToRefreshQueue(message.jinNangId, { force: true });
        safeReply({ success: true });
        break;
      case 'OPEN_STOCK_PAGE':
        await openStockPage(message.stockCode);
        safeReply({ success: true });
        break;
      case 'CLEAR_UNREAD_ALERTS': {
        const remaining = await clearUnreadAlerts(message.alertId || null);
        safeReply({ success: true, unreadTradeAlerts: remaining });
        break;
      }
      case 'TEST_NOTIFICATION': {
        const perm = await getNotificationPermissionLevel();
        const sent = await createSystemNotification({
          notificationId: `ykt-test::${Date.now()}`,
          title: '有看投锦囊监控 · 通知测试',
          message: '系统通知通道正常，盘中新调仓将实时推送提醒',
        });
        safeReply({ success: sent && perm === 'granted', permissionLevel: perm });
        break;
      }
      case 'CONTENT_SCRIPT_READY':
        safeReply({ success: true });
        break;
      case 'SYNC_YKT_TOKEN':
        await saveYktToken(message.token);
        safeReply({ success: true });
        break;
      case 'API_DATA_INTERCEPTED':
        await enqueueInterceptedData(message.dataType, message.jinNangId, message.data);
        if (!refreshQueue.isProcessing && (message.dataType === 'RepoList' || message.dataType === 'Summary')) {
          await reconcileConsensusAndNotify();
        }
        safeReply({ success: true });
        break;
      case 'UPDATE_COLLAPSED_IDS':
        await updateCollapsedIds(message.collapsedIds);
        safeReply({ success: true });
        break;
      case 'UPDATE_CONSENSUS_COLLAPSED':
        await withStorageLock(() => chrome.storage.local.set({ consensusCollapsed: Boolean(message.collapsed) }));
        safeReply({ success: true });
        break;
      case 'UPDATE_THEME':
      case 'UPDATE_TAB_GROUP_COLOR':
        if (message.theme) {
          await withStorageLock(() => chrome.storage.local.set({ theme: String(message.theme) }));
          notifyDataUpdated();
        }
        safeReply({ success: true });
        break;
      default:
        safeReply({ error: 'Unknown message type' });
    }
  } catch (error) {
    console.warn('[Message] 处理消息失败:', message?.type, error);
    safeReply({ error: error?.message || 'Internal error' });
  }
}

// 串行化处理拦截响应，网络拉取在存储锁外完成，落盘阶段通过全局存储锁原子提交
function enqueueInterceptedData(dataType, jinNangId, data) {
  interceptChain = interceptChain
    .then(() => handleInterceptedData(dataType, jinNangId, data))
    .catch((error) => console.warn('[Intercept] 处理拦截数据失败:', error));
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
  let parsedYieldList = null;

  if (dataType === 'RepoList') {
    parsedRepo = await parseRepoList(data);
    if (parsedRepo.hadQuoteFailure) {
      quoteWarningByJinNang.set(jnId, '部分股票行情获取失败，请检查网络连接');
    } else {
      quoteWarningByJinNang.delete(jnId);
    }
  } else if (dataType === 'TradePage') {
    parsedTrades = await parseTradePage(data, jnId);
  } else if (dataType === 'Summary') {
    parsedSummary = parseSummary(data);
  } else if (dataType === 'Yieldlist') {
    const { year: currentYear } = getBeijingYearInfo();
    parsedYieldList = parseYieldListYtd(data, currentYear);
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
      if (reconcilePositionsWithTrades(positions, knownTrades, costBasisCache[jnId], entry.summary, now)) {
        costMutated = true;
      }
      if (Array.isArray(entry.recentTrades) && entry.recentTrades.length > 0) {
        entry.trades = entry.recentTrades.filter(t => (t.tradeTime || 0) >= todayStart);
      }

      entry.positions = positions;
      entry.fetchedAt = now;
      entry.positionsFetchedAt = now;
      console.log('更新持仓数据:', jnId, positions.length, '只');
    } else if (parsedTrades) {
      const mergedRecent = mergeRecentTrades(entry.recentTrades || [], parsedTrades.recentTrades || []);

      // 先基于持仓股数与资产回溯校准买卖类型（买入/加仓/减仓/清仓）及仓位比例，再生成通知文案
      reconcileTradesWithPortfolio(
        mergedRecent,
        entry.positions || [],
        entry.summary || null,
        entry.positionsFetchedAt || 0
      );

      const todayTrades = mergedRecent.filter(t => (t.tradeTime || 0) >= todayStart);
      entry.recentTrades = mergedRecent;
      entry.trades = todayTrades;
      entry.fetchedAt = now;
      entry.tradesFetchedAt = now;
      console.log('更新交易数据:', jnId, todayTrades.length, '笔今日,', mergedRecent.length, '笔历史');

      if (Array.isArray(entry.positions) && entry.positions.length > 0) {
        if (reconcilePositionsWithTrades(entry.positions, mergedRecent, costBasisCache[jnId], entry.summary, entry.positionsFetchedAt || 0)) {
          costMutated = true;
        }
      }

      if (parsedTrades.authorId) {
        entry.authorId = parsedTrades.authorId;
        if (jinNang.authorId !== parsedTrades.authorId) {
          jinNang.authorId = parsedTrades.authorId;
          patch.jinNangList = jinNangList;
        }
      }
      if (parsedTrades.authorName) {
        entry.authorName = parsedTrades.authorName;
        if (jinNang.authorName !== parsedTrades.authorName) {
          jinNang.authorName = parsedTrades.authorName;
          patch.jinNangList = jinNangList;
        }
      }
      if (parsedTrades.name && parsedTrades.name !== jinNang.name) {
        jinNang.name = parsedTrades.name;
        patch.jinNangList = jinNangList;
      }

      // 基于唯一委托单号（同时兼容旧版 legacyId）去重通知
      const notifiedList = Array.isArray(entry.notifiedTradeIds) ? [...entry.notifiedTradeIds] : [];
      const notifiedSet = new Set(notifiedList);
      const isAlreadyNotified = (t) =>
        notifiedSet.has(t.id) || (t.legacyId && notifiedSet.has(t.legacyId));
      const markNotified = (t) => {
        if (!notifiedSet.has(t.id)) {
          notifiedSet.add(t.id);
          notifiedList.push(t.id);
        }
        if (t.legacyId && !notifiedSet.has(t.legacyId)) {
          notifiedSet.add(t.legacyId);
          notifiedList.push(t.legacyId);
        }
      };

      const sortChronological = (a, b) =>
        ((Number(a.tradeTime) || 0) - (Number(b.tradeTime) || 0)) ||
        ((Number(b.seqIdx) || 0) - (Number(a.seqIdx) || 0));

      if (!entry.tradesInitialized) {
        const legacyCheckTime = typeof entry.lastCheckTime === 'number' ? entry.lastCheckTime : null;
        const chronologicalToday = [...todayTrades].sort(sortChronological);
        for (const t of chronologicalToday) {
          if (legacyCheckTime !== null && t.tradeTime > legacyCheckTime && !isAlreadyNotified(t)) {
            pendingNotifications.push({ trade: { ...t }, jinNang: { ...jinNang } });
          }
          markNotified(t);
        }
        entry.tradesInitialized = true;
      } else {
        const chronologicalToday = [...todayTrades].sort(sortChronological);
        for (const t of chronologicalToday) {
          if (!isAlreadyNotified(t)) {
            pendingNotifications.push({ trade: { ...t }, jinNang: { ...jinNang } });
            markNotified(t);
          }
        }
      }

      entry.notifiedTradeIds = notifiedList.slice(-CONFIG.MAX_NOTIFIED_TRADE_IDS);
      entry.lastCheckTime = now;
    } else if (parsedSummary) {
      const { year: currentYear } = getBeijingYearInfo(now);
      const prevSummary = entry.summary && typeof entry.summary === 'object' ? entry.summary : null;
      // 保留并发拉取到的当年 YTD 收益，避免 Summary 后到达覆盖 Yieldlist 结果
      if (
        prevSummary &&
        typeof prevSummary.ytdYield === 'string' &&
        prevSummary.ytdYield.trim() &&
        Number(prevSummary.ytdYear) === currentYear
      ) {
        parsedSummary.ytdYield = prevSummary.ytdYield;
        parsedSummary.ytdYear = prevSummary.ytdYear;
        parsedSummary.ytdTradeDate = prevSummary.ytdTradeDate || '';
      }
      entry.summary = parsedSummary;
      entry.fetchedAt = now;
      entry.summaryFetchedAt = now;
      if (parsedSummary.authorId) {
        entry.authorId = parsedSummary.authorId;
        if (jinNang.authorId !== parsedSummary.authorId) {
          jinNang.authorId = parsedSummary.authorId;
          patch.jinNangList = jinNangList;
        }
      }
      if (parsedSummary.authorName) {
        entry.authorName = parsedSummary.authorName;
        if (jinNang.authorName !== parsedSummary.authorName) {
          jinNang.authorName = parsedSummary.authorName;
          patch.jinNangList = jinNangList;
        }
      }
      // 针对尚未产生交易记录的新锦囊，用 Summary 中的作者名+锦囊名补全占位名称
      if (parsedSummary.fullName && (!jinNang.name || jinNang.name === `锦囊 ${jnId}`)) {
        jinNang.name = parsedSummary.fullName;
        patch.jinNangList = jinNangList;
      }
      if (Array.isArray(entry.recentTrades) && entry.recentTrades.length > 0) {
        reconcileTradesWithPortfolio(
          entry.recentTrades,
          entry.positions || [],
          parsedSummary,
          entry.positionsFetchedAt || 0
        );
        entry.trades = entry.recentTrades.filter(t => (t.tradeTime || 0) >= todayStart);
      }
      console.log('更新账户概览:', jnId);
    } else if (parsedYieldList) {
      const prevSummary = entry.summary && typeof entry.summary === 'object' ? entry.summary : {};
      entry.summary = {
        ...prevSummary,
        ytdYield: parsedYieldList.ytdYield,
        ytdYear: parsedYieldList.ytdYear,
        ytdTradeDate: parsedYieldList.ytdTradeDate || '',
      };
      entry.ytdFetchedAt = now;
      console.log('更新今年以来收益:', jnId, parsedYieldList.ytdYield);
    } else {
      return;
    }

    if (costMutated) {
      const validIds = new Set(jinNangList.map(item => String(item.id)));
      patch.costBasisCache = pruneCostBasisCache(costBasisCache, validIds).cache;
    }

    await chrome.storage.local.set(patch);
    committed = true;
  });

  if (!committed) return;

  if (pendingNotifications.length > 0) {
    await dispatchTradeAlerts(pendingNotifications);
  }

  if (dataType === 'RepoList') {
    await syncServerHealthFromMap();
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
    const fetchedToday = (Number(jnCache.positionsFetchedAt || jnCache.fetchedAt) || 0) >= getTodayStartTimestamp(now);

    for (const pos of (jnCache.positions || [])) {
      const shortCode = normalizeStockCode(pos.stockId || pos.stockCode);
      if (!shortCode) continue;
      const isVisibleCleared = pos.isCleared && fetchedToday && pos.isClearedToday !== false;
      const needsName = !isUnmaskedValue(pos.stockName);
      const needsPrefix = !/^(SH|SZ|BJ)\d{6}$/i.test(pos.stockCode || '');
      const needsPrice = inTrading && (!pos.isCleared || isVisibleCleared) && !pos.currentPrice;
      const needsDayChange = (!pos.isCleared || isVisibleCleared) && !pos.dayChange;
      if (needsName || needsPrefix || needsPrice || needsDayChange) {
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
            if (quote?.dayChange && pos.dayChange !== quote.dayChange) {
              pos.dayChange = quote.dayChange;
              mutated = true;
            }
            if (!pos.currentPrice && quote?.currentPrice > 0) {
              pos.currentPrice = quote.currentPrice;
              if (!pos.isCleared && !pos.costBasis && parsePercentValue(pos.gainLoss) !== null) {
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

          if (mutated && Array.isArray(jnCache.recentTrades) && jnCache.recentTrades.length > 0) {
            if (!costBasisCache[jnId]) costBasisCache[jnId] = {};
            if (reconcilePositionsWithTrades(
              jnCache.positions || [],
              jnCache.recentTrades,
              costBasisCache[jnId],
              jnCache.summary || null,
              jnCache.positionsFetchedAt || 0
            )) {
              costMutated = true;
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
      console.warn('[Heal] 后台缓存自愈异常:', e);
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
    'consensusState',
    'consensusCollapsed',
    'serverHealth',
    'collapsedJinNangIds',
    'unreadTradeAlerts',
  ]);
  const jinNangList = data.jinNangList || [];
  const cache = data.jinNangCache || {};

  // 若存在首次安装（如装扩展时断网）导致从未拉取过缓存的锦囊，打开侧边栏时自动静默首屏补拉一次
  if (!refreshQueue.isProcessing && refreshQueue.queue.length === 0) {
    seedUncachedJinNangs(jinNangList, cache, data.settings);
  }

  // 若旧版本缓存存在持仓但缺少官方 authorId，后台静默回填一次 Summary 以确保按人去重 100% 准确
  const missingAuthorIds = collectJinNangsMissingAuthorId(jinNangList, cache);
  if (missingAuthorIds.length > 0) {
    scheduleAuthorMetaBackfill(missingAuthorIds);
  }

  // 若旧版本缓存或跨年后缺少当年「今年以来收益」，后台静默回填一次 Yieldlist
  const missingYtdIds = collectJinNangsMissingYtdYield(jinNangList, cache);
  if (missingYtdIds.length > 0) {
    scheduleYtdYieldBackfill(missingYtdIds);
  }

  // 立即返回本地快照保证侧边栏毫秒级首屏渲染；若存在残缺缓存则在后台异步自愈并推送更新
  const symbolsToHeal = collectSymbolsNeedingHeal(cache, jinNangList);
  if (symbolsToHeal.length > 0) {
    scheduleBackgroundHeal(symbolsToHeal);
  }

  const todayStart = getTodayStartTimestamp();
  const { year: currentBeijingYear } = getBeijingYearInfo();
  const positions = {};
  const todayTrades = {};
  const recentTrades = {};
  const summaries = {};
  const fetchedAtMap = {};
  
  for (const jinNang of jinNangList) {
    const jnId = String(jinNang.id);
    const jinNangCache = cache[jnId];
    if (jinNangCache) {
      const rawRecent = (jinNangCache.recentTrades || []).map(t => ({ ...t }));
      const rawTodayFallback = (jinNangCache.trades || []).map(t => ({ ...t }));
      const allRecent = rawRecent.length > 0 ? rawRecent : rawTodayFallback;
      const rawPositions = jinNangCache.positions || [];
      const summary = jinNangCache.summary || null;

      // 对存量缓存实时执行一次股数与仓位双向校准，立即修正历史缓存中的减仓/清仓误标
      reconcileTradesWithPortfolio(
        allRecent,
        rawPositions,
        summary,
        jinNangCache.positionsFetchedAt || 0
      );

      const filteredToday = allRecent.filter(t => (t.tradeTime || 0) >= todayStart);

      const positionsFetchedAt = jinNangCache.positionsFetchedAt || jinNangCache.fetchedAt || 0;
      const mappedPositions = [];

      for (const pos of rawPositions) {
        const shortCode = normalizeStockCode(pos.stockCode || pos.stockId);
        if (pos.isCleared || (pos.weight || 0) === 0) {
          const closeTrade = findLatestCloseTrade(shortCode, allRecent);
          const hasTodayClose = Boolean(closeTrade?.tradeTime && closeTrade.tradeTime >= todayStart);
          const isClearedToday = resolveIsClearedToday(closeTrade, allRecent, positionsFetchedAt, todayStart);

          // 严格保证仅展示今日清仓标的（跨夜/周末未刷新或手动刷新缓存中的旧清仓项自动过滤）
          if (!isClearedToday) {
            continue;
          }

          mappedPositions.push({
            ...pos,
            isCleared: true,
            isOpenedToday: false,
            isClearedToday: true,
            closedAt: hasTodayClose ? closeTrade.tradeTime : (pos.closedAt || null),
            closePrice: (hasTodayClose && closeTrade.price && closeTrade.price !== '--')
              ? closeTrade.price
              : (pos.closePrice || null),
            closedPlScale: (hasTodayClose && closeTrade.pl && isUnmaskedValue(String(closeTrade.pl)))
              ? String(closeTrade.pl).trim()
              : (pos.closedPlScale || null),
          });
          continue;
        }

        const { openTrade } = findCurrentHoldingCycle(shortCode, allRecent);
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
        mappedPositions.push({
          ...pos,
          costBasis: nextCostBasis,
          openedAt,
          isOpenedToday: Boolean(openedAt && openedAt >= todayStart),
        });
      }

      positions[jnId] = mappedPositions;
      todayTrades[jnId] = filteredToday;
      recentTrades[jnId] = allRecent;
      if (summary && summary.ytdYear && Number(summary.ytdYear) !== currentBeijingYear) {
        const sanitizedSummary = { ...summary };
        delete sanitizedSummary.ytdYield;
        delete sanitizedSummary.ytdYear;
        delete sanitizedSummary.ytdTradeDate;
        summaries[jnId] = sanitizedSummary;
      } else {
        summaries[jnId] = summary;
      }
      fetchedAtMap[jnId] = jinNangCache.fetchedAt || null;
    }
  }

  const rawAlerts = Array.isArray(data.unreadTradeAlerts) ? data.unreadTradeAlerts : [];
  const unreadTradeAlerts = rawAlerts.filter(a => a && (Number(a.tradeTime) || 0) >= todayStart);
  if (unreadTradeAlerts.length !== rawAlerts.length) {
    // 跨日后顺带清理过期未读告警并同步角标
    updateActionBadgeCount(unreadTradeAlerts.length).catch(() => {});
    withStorageLock(() => chrome.storage.local.set({ unreadTradeAlerts })).catch(() => {});
  }
  const notificationPermission = await getNotificationPermissionLevel();
  const consensusMinAuthors = resolveConsensusMinAuthors(data.settings);
  const consensusStocks = computeConsensusHoldings(
    jinNangList,
    cache,
    consensusMinAuthors,
    data.consensusState?.stocks || null
  );
  
  return {
    settings: data.settings || { enabled: true, pollInterval: 1 },
    theme: data.theme || CONFIG.DEFAULT_THEME,
    jinNangList,
    positions,
    todayTrades,
    recentTrades,
    summaries,
    fetchedAtMap,
    consensusStocks,
    consensusMinAuthors,
    consensusCollapsed: Boolean(data.consensusCollapsed),
    unreadTradeAlerts,
    notificationPermission,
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
  let consensusThresholdChanged = false;
  await withStorageLock(async () => {
    const data = await chrome.storage.local.get(['settings']);
    const prev = data.settings || { enabled: true, pollInterval: CONFIG.DEFAULT_POLL_INTERVAL };
    const settings = { ...prev, ...newSettings };
    intervalChanged = newSettings?.pollInterval !== undefined && settings.pollInterval !== prev.pollInterval;
    consensusThresholdChanged =
      newSettings?.consensusMinAuthors !== undefined &&
      resolveConsensusMinAuthors(settings) !== resolveConsensusMinAuthors(prev);
    await chrome.storage.local.set({ settings });
  });
  if (intervalChanged || newSettings?.pollInterval !== undefined) {
    await setupAlarm();
  }
  if (consensusThresholdChanged) {
    await reconcileConsensusAndNotify({ silent: true });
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

  // 立即通知UI更新并静默拉取首屏数据（纯后台 fetch 不开任何 Tab，用户主动添加理应立即可见数据）
  notifyDataUpdated();
  addToRefreshQueue(normalizedId, { force: true });

  return { success: true };
}

async function removeJinNang(jinNangId) {
  const normalizedId = String(jinNangId ?? '').trim();
  if (!normalizedId) return;

  // 同步清理排队中的待刷新任务与告警记录
  refreshQueue.queue = refreshQueue.queue.filter(id => String(id) !== normalizedId);
  refreshQueue.forcedIds.delete(normalizedId);
  initialSeedAttempted.delete(normalizedId);
  authorBackfillAttemptAt.delete(normalizedId);
  ytdBackfillAttemptAt.delete(normalizedId);
  apiWarningByJinNang.delete(normalizedId);
  quoteWarningByJinNang.delete(normalizedId);

  let remainingUnreadCount = null;
  await withStorageLock(async () => {
    const todayStart = getTodayStartTimestamp();
    const data = await chrome.storage.local.get([
      'jinNangList',
      'jinNangCache',
      'costBasisCache',
      'collapsedJinNangIds',
      'unreadTradeAlerts',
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
    if (Array.isArray(data.unreadTradeAlerts)) {
      const nextAlerts = data.unreadTradeAlerts.filter(
        a => a && (a.alertKind === 'consensus' || String(a.jinNangId) !== normalizedId) && (Number(a.tradeTime) || 0) >= todayStart
      );
      patch.unreadTradeAlerts = nextAlerts;
      remainingUnreadCount = nextAlerts.length;
    }
    await chrome.storage.local.set(patch);
  });

  if (remainingUnreadCount !== null) {
    await updateActionBadgeCount(remainingUnreadCount);
  }
  await reconcileConsensusAndNotify();
  await syncServerHealthFromMap();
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
  try {
    await chrome.tabs.create({ url: CONFIG.XUEQIU_STOCK_URL + fullCode, active: true });
  } catch (e) {
    console.warn('[Tabs] 打开雪球页面失败:', fullCode, e?.message || e);
  }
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
