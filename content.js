// ============================================
// 有看投锦囊监控 - Content Script
// 注入脚本并接收拦截到的 API 数据
// ============================================

// 立即注入脚本，在页面任何JS执行之前
(function injectImmediately() {
  const script = document.createElement('script');
  script.src = chrome.runtime.getURL('injected.js');
  script.onload = function() {
    this.remove();
  };
  // 优先插入到 documentElement
  const target = document.head || document.documentElement;
  if (target) {
    target.insertBefore(script, target.firstChild);
  } else {
    // 如果还没有head，等待DOM
    document.addEventListener('DOMContentLoaded', () => {
      document.head.appendChild(script);
    });
  }
})();

// 从URL中提取当前页面的锦囊ID
function getCurrentJinNangId() {
  const match = window.location.pathname.match(/jinNang\/(\d+)/);
  return match ? match[1] : null;
}

const currentJinNangId = getCurrentJinNangId();

// 监听来自注入脚本的事件
window.addEventListener('ykt-api-response', (event) => {
  const { dataType, jinNangId, data } = event.detail;
  
  // 直接发送给 background，由 background 统一管理数据
  chrome.runtime.sendMessage({
    type: 'API_DATA_INTERCEPTED',
    dataType: dataType,
    jinNangId: jinNangId,
    data: data
  }).catch((e) => console.error('[YKT Content] 发送消息失败:', e));
});

// 监听来自 background 的消息（保留向后兼容）
chrome.runtime.onMessage.addListener((message, sender, sendResponse) => {
  sendResponse({ success: false, error: '请从缓存获取数据' });
  return true;
});

// 页面加载时通知 background
chrome.runtime.sendMessage({ 
  type: 'CONTENT_SCRIPT_READY',
  jinNangId: currentJinNangId,
  url: window.location.href
}).catch(() => {});
