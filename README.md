# 有看投锦囊监控 Chrome 扩展

一个用于监控有看投锦囊持仓和交易动态的 Chrome 浏览器扩展。

## 功能特性

### 核心功能
- 📊 **实时监控锦囊持仓** - 自动获取并展示锦囊持仓、现价与摊薄成本
- 📈 **折叠式交易记录与摘要** - 默认折叠展示今日买卖只数摘要，点击“今日/最近”按需展开详情
- 🔔 **精准新交易通知** - 基于交易唯一 ID 去重推送系统通知，免疫时钟偏差与重复提醒
- 🕒 **智能交易时段守卫** - 仅在交易日盘中（09:15-11:32、12:58-15:05）自动刷新，周末及休市静默待命

### UI 特性
- 🎨 **红绿盈亏语义卡片** - 在持股票按盈亏状态呈现红/绿边框与仓位条，已清仓标的独立分区展示
- 📱 **Side Panel 展示** - 在浏览器侧边栏显示，不影响正常浏览
- 🔄 **无闪烁增量更新** - 双重防抖 + 容器事件委托 + 局部 DOM 更新
- 🏷️ **新建仓与交易标识** - 今日新开仓自动标记天蓝色“新建仓”胶囊，交易区分买入/加仓(红)、减仓(绿)、清仓(灰)

## 技术架构

### 文件结构
```
youkantou/
├── manifest.json      # 扩展配置文件
├── background.js      # Service Worker - 后台数据处理
├── sidepanel.html     # 侧边栏 UI 结构
├── sidepanel.js       # 侧边栏交互逻辑
├── sidepanel.css      # 自定义样式
├── tailwind.css       # Tailwind CSS 框架
├── content.js         # 内容脚本 - 消息中转
├── injected.js        # 注入脚本 - API 拦截
├── images/            # 扩展图标
└── README.md          # 项目说明
```

### 数据获取机制

扩展采用**间接数据获取模式**，通过拦截页面网络请求获取数据：

```
background.js 创建隐藏Tab → 加载锦囊页面 → injected.js 拦截XHR/Fetch 
→ content.js 接收数据 → 发送消息给 background.js → 存储到 chrome.storage
```

### 刷新流程

所有刷新场景走统一路径：

```
触发源（Alarm/添加锦囊/手动刷新）
         ↓
    addToRefreshQueue()
         ↓
    processRefreshQueue() - 队列化处理
         ↓
    refreshSingleJinNang() - 创建隐藏Tab拦截数据
         ↓
    handleInterceptedData() - 解析存储数据
         ↓
    notifyDataUpdated() - 300ms防抖通知
         ↓
    DATA_UPDATED 消息 → sidepanel.js
         ↓
    loadData() - 100ms防抖
         ↓
    renderUIIncremental() - 增量渲染避免闪烁
```

### 防闪烁技术
1. **双重防抖**: background 300ms + sidepanel 100ms
2. **增量渲染**: 只更新有变化的卡片
3. **DOM 复用**: 更新内容而非重建DOM

## 安装方法

### 开发者模式安装
1. 打开 Chrome 浏览器，访问 `chrome://extensions/`
2. 开启右上角的 **开发者模式**
3. 点击 **加载已解压的扩展程序**
4. 选择 `youkantou` 文件夹
5. 扩展安装完成后，点击扩展图标打开侧边栏

## 使用说明

### 添加锦囊
1. 在输入框中输入锦囊 ID 或完整 URL
   - 例如：`2011624355` 或 `https://youkantou.emoney.cn/jinNang/2011624355`
2. 点击添加按钮或按回车键

### 刷新设置
- **开关**: 左上角开关控制自动刷新的开启/关闭
- **刷新间隔**: 右上角下拉菜单选择刷新频率（30秒~10分钟）

### 交易记录
- **今日**: 显示当日交易
- **最近**: 显示所有历史交易记录

### 查看股票详情
- 点击任意持仓或交易卡片，将在雪球页面打开该股票

## 权限说明

扩展需要以下权限：
- `storage` - 存储设置和缓存数据
- `alarms` - 定时刷新功能
- `tabs` - 创建隐藏Tab获取数据
- `tabGroups` - 管理Tab组
- `notifications` - 新交易通知
- `sidePanel` - 侧边栏显示
- `host_permissions` - 访问有看投、行情查询接口和雪球网站

## 默认监控锦囊

扩展默认配置了以下锦囊：
- 蔡玲玲 1 (2011624355)
- 蔡玲玲 2 (2011840981)
- 江琪 1 (2011624328)
- 江琪 2 (2011624331)

## 开发说明

### 本地开发
1. 修改代码后，在 `chrome://extensions/` 页面点击刷新按钮
2. 关闭并重新打开 Side Panel 以加载最新代码

### 调试
- Service Worker 日志：点击扩展卡片上的 "Service Worker" 链接
- Side Panel 日志：右键侧边栏 → 检查

## 版本历史

### v1.0.0
- 初始版本
- 支持锦囊持仓和交易监控
- 自动刷新和通知功能
- 增量渲染优化

## 许可证

MIT License

## 作者

MichaelFei
