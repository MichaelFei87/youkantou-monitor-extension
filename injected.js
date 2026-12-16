// ============================================
// 有看投锦囊监控 - 注入脚本 (运行在页面上下文)
// 拦截页面的网络请求，获取 API 响应数据
// ============================================

(function() {
  if (window.__YKT_MONITOR_INJECTED__) return;
  window.__YKT_MONITOR_INJECTED__ = true;

  function extractJinNangId(body, urlStr) {
    if (body) {
      if (typeof body === 'string') {
        try {
          const parsed = JSON.parse(body);
          if (parsed && parsed.jinNangId) return String(parsed.jinNangId);
        } catch (e) {
          const formMatch = body.match(/(?:^|&)jinNangId=(\d+)/);
          if (formMatch) return formMatch[1];
        }
      } else if (typeof URLSearchParams !== 'undefined' && body instanceof URLSearchParams) {
        const val = body.get('jinNangId');
        if (val) return String(val);
      }
    }
    if (urlStr) {
      const queryMatch = urlStr.match(/[?&]jinNangId=(\d+)/);
      if (queryMatch) return queryMatch[1];
    }
    const pathMatch = window.location.pathname.match(/jinNang\/(\d+)/);
    return pathMatch ? pathMatch[1] : null;
  }

  function detectDataType(urlStr) {
    if (urlStr.includes('RepoList')) return 'RepoList';
    if (urlStr.includes('TradePage')) return 'TradePage';
    if (urlStr.includes('Summary')) return 'Summary';
    return null;
  }

  // 拦截 XMLHttpRequest
  const originalOpen = XMLHttpRequest.prototype.open;
  const originalSend = XMLHttpRequest.prototype.send;

  XMLHttpRequest.prototype.open = function(method, url) {
    this._yktUrl = typeof url === 'string' ? url : String(url || '');
    this._yktMethod = method;
    return originalOpen.apply(this, arguments);
  };

  XMLHttpRequest.prototype.send = function(body) {
    const xhr = this;
    const url = xhr._yktUrl || '';
    const dataType = detectDataType(url);

    if (dataType) {
      const jinNangId = extractJinNangId(body, url);
      xhr.addEventListener('load', function() {
        try {
          if (!xhr.responseText) return;
          const data = JSON.parse(xhr.responseText);
          window.dispatchEvent(new CustomEvent('ykt-api-response', {
            detail: { dataType, jinNangId, data }
          }));
        } catch (e) {
          console.error('[YKT Injected] 解析响应失败:', e);
        }
      });
    }

    return originalSend.apply(this, arguments);
  };

  // 拦截 fetch
  const originalFetch = window.fetch;
  window.fetch = async function(input, init) {
    const url = typeof input === 'string'
      ? input
      : (input && typeof input.url === 'string' ? input.url : String(input || ''));
    const dataType = detectDataType(url);

    const response = await originalFetch.apply(this, arguments);

    if (dataType && response && typeof response.clone === 'function') {
      const jinNangId = extractJinNangId(init && init.body, url);
      const clonedResponse = response.clone();
      clonedResponse.json().then(data => {
        window.dispatchEvent(new CustomEvent('ykt-api-response', {
          detail: { dataType, jinNangId, data }
        }));
      }).catch((e) => {
        console.error('[YKT Injected] 克隆响应解析失败:', e);
      });
    }

    return response;
  };
})();
