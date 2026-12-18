// ============================================
// 有看投锦囊监控 - Content Script (ISOLATED World)
// 配合 manifest MAIN world 零延迟注入，转发拦截到的 API 数据
// ============================================

const VALID_DATA_TYPES = new Set(['RepoList', 'TradePage', 'Summary']);

// 兜底注入（主注入已由 manifest.json world: "MAIN" 在 document_start 同步完成；injected.js 内置幂等守卫）
(function injectFallback() {
  try {
    const script = document.createElement('script');
    script.src = chrome.runtime.getURL('injected.js');
    script.onload = function () {
      this.remove();
    };
    const target = document.head || document.documentElement;
    if (target) {
      target.insertBefore(script, target.firstChild);
    } else {
      document.addEventListener('DOMContentLoaded', () => {
        (document.head || document.documentElement)?.appendChild(script);
      }, { once: true });
    }
  } catch (_) {}
})();

function getCurrentJinNangId() {
  const match = window.location.pathname.match(/jinNang\/(\d+)/);
  return match ? match[1] : null;
}

const currentJinNangId = getCurrentJinNangId();

// 监听来自主世界 injected.js 的拦截事件并做基础结构校验
window.addEventListener('ykt-api-response', (event) => {
  const detail = event?.detail;
  if (!detail || typeof detail !== 'object') return;

  const { dataType, jinNangId, data } = detail;
  const normalizedId = String(jinNangId || currentJinNangId || '').trim();
  if (!VALID_DATA_TYPES.has(dataType) || !/^\d+$/.test(normalizedId) || !data || typeof data !== 'object') {
    return;
  }

  chrome.runtime.sendMessage({
    type: 'API_DATA_INTERCEPTED',
    dataType,
    jinNangId: normalizedId,
    data,
  }).catch((e) => console.error('[YKT Content] 发送消息失败:', e));
});

chrome.runtime.sendMessage({
  type: 'CONTENT_SCRIPT_READY',
  jinNangId: currentJinNangId,
  url: window.location.href,
}).catch(() => {});
