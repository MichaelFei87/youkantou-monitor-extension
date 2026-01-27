// ============================================
// 有看投锦囊监控 - 注入脚本 (运行在页面上下文)
// 拦截页面的网络请求，获取 API 响应数据
// ============================================

(function() {
  // 拦截 XMLHttpRequest
  const originalOpen = XMLHttpRequest.prototype.open;
  const originalSend = XMLHttpRequest.prototype.send;

  XMLHttpRequest.prototype.open = function(method, url) {
    this._yktUrl = url;
    this._yktMethod = method;
    return originalOpen.apply(this, arguments);
  };

  XMLHttpRequest.prototype.send = function(body) {
    const xhr = this;
    const url = xhr._yktUrl;
    
    if (url && (url.includes('RepoList') || url.includes('TradePage') || url.includes('Summary'))) {
      let jinNangId = null;
      
      if (body) {
        try {
          const parsed = JSON.parse(body);
          // 确保转为字符串
          jinNangId = parsed.jinNangId ? String(parsed.jinNangId) : null;
        } catch (e) {
          console.error('[YKT Injected] 解析请求body失败:', e);
        }
      }
      
      xhr.addEventListener('load', function() {
        try {
          const data = JSON.parse(xhr.responseText);
          let dataType = 'Unknown';
          if (url.includes('RepoList')) dataType = 'RepoList';
          else if (url.includes('TradePage')) dataType = 'TradePage';
          else if (url.includes('Summary')) dataType = 'Summary';
          
          // 通过 CustomEvent 发送给 content script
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
    const url = typeof input === 'string' ? input : (input.url || '');
    
    const response = await originalFetch.apply(this, arguments);
    
    if (url && (url.includes('RepoList') || url.includes('TradePage') || url.includes('Summary'))) {
      let jinNangId = null;
      
      if (init && init.body) {
        try {
          const parsed = JSON.parse(init.body);
          // 确保转为字符串
          jinNangId = parsed.jinNangId ? String(parsed.jinNangId) : null;
        } catch (e) {
          console.error('[YKT Injected] 解析fetch body失败:', e);
        }
      }
      
      const clonedResponse = response.clone();
      clonedResponse.json().then(data => {
        let dataType = 'Unknown';
        if (url.includes('RepoList')) dataType = 'RepoList';
        else if (url.includes('TradePage')) dataType = 'TradePage';
        else if (url.includes('Summary')) dataType = 'Summary';
        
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
