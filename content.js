// ============================================
// 有看投锦囊监控 - Content Script (ISOLATED World)
// 配合 manifest MAIN world 注入，被动转发拦截到的 API 数据与登录态 Token
// ============================================

const VALID_DATA_TYPES = new Set(['RepoList', 'TradePage', 'Summary']);

function getCurrentJinNangId() {
  const match = window.location.pathname.match(/jinNang\/(\d+)/);
  return match ? match[1] : null;
}

const currentJinNangId = getCurrentJinNangId();
let lastSyncedYktToken = null;

function safeSendMessage(payload) {
  try {
    if (!chrome?.runtime?.id || typeof chrome.runtime.sendMessage !== 'function') return;
    const res = chrome.runtime.sendMessage(payload);
    if (res && typeof res.catch === 'function') {
      res.catch(() => {});
    }
  } catch (_) {
    // 扩展热重载或页面卸载时静默忽略 Extension context invalidated
  }
}

// 若用户主动访问并登录了有看投网页，被动同步 Ykt-Token 供后台直连复用
function syncYktTokenFromStorage() {
  try {
    const raw = window.localStorage?.getItem('vuex');
    if (raw === null || raw === undefined) return;
    const parsed = JSON.parse(raw);
    const token = typeof parsed?.auth?.loginInfo?.token === 'string'
      ? parsed.auth.loginInfo.token.trim()
      : '';
    if (token === lastSyncedYktToken) return;
    lastSyncedYktToken = token;
    safeSendMessage({
      type: 'SYNC_YKT_TOKEN',
      token,
    });
  } catch (_) {}
}

syncYktTokenFromStorage();
window.addEventListener('storage', (event) => {
  if (!event.key || event.key === 'vuex') {
    syncYktTokenFromStorage();
  }
});

// 监听来自主世界 injected.js 的拦截事件并做基础结构校验
window.addEventListener('ykt-api-response', (event) => {
  syncYktTokenFromStorage();
  const detail = event?.detail;
  if (!detail || typeof detail !== 'object') return;

  const { dataType, jinNangId, data } = detail;
  const normalizedId = String(jinNangId || currentJinNangId || '').trim();
  if (!VALID_DATA_TYPES.has(dataType) || !/^\d+$/.test(normalizedId) || !data || typeof data !== 'object') {
    return;
  }

  safeSendMessage({
    type: 'API_DATA_INTERCEPTED',
    dataType,
    jinNangId: normalizedId,
    data,
  });
});

safeSendMessage({
  type: 'CONTENT_SCRIPT_READY',
  jinNangId: currentJinNangId,
  url: window.location.href,
});
