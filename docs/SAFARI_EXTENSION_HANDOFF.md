# iPad Safari Web Extension 交接说明

## 1. 目标

将 v10 浏览器内核心包装为 iPadOS Safari Web Extension，使用户无需 DevTools Console 即可：

- 在 `sis-main.hku.hk` 页面执行只读 preflight；
- 配置 Sem 1/2 的时间、完整学期标签与课程清单；
- 明确确认后启动任务；
- 查看状态、结果与脱敏日志；
- 停止等待中的任务；
- 收到页面冻结、切后台或登录过期告警。

扩展不能声称可在锁屏或后台可靠运行。iPadOS 可能冻结 Safari 页面，这是平台级风险。

## 2. 不可改变的核心安全语义

移植时必须保留：

- 仅允许 `https://sis-main.hku.hk`；
- 不读取、显示、存储或传输 Cookie/密码；
- 每次 POST 使用服务器最新 document 和 PeopleSoft 状态字段；
- 每轮强制非空 `expectedCourses`；
- 选课车课程代码集合必须与配置完全一致；
- Proceed 后只有 confirm 才能 Finish；
- Finish 不自动重放；
- 网络/HTTP/内容异常后进入 `unknown`；
- 结果页必须逐门覆盖并全部 success 才算成功；
- 不接入第三方遥测；
- 不绕过验证码、二次认证或限制。

任何改变这些语义的优化都应单独评审，不应混入 UI 开发。

## 3. 推荐架构

```text
Safari App Extension 容器
├── Native app
│   ├── 首次安装说明
│   ├── 扩展启用指引
│   └── 隐私/风险说明
├── Extension popup 或页面内面板
│   ├── 配置编辑
│   ├── Preflight
│   ├── Arm/Start 双确认
│   ├── Status/Result/Logs
│   └── Stop
├── Content script（页面 world）
│   ├── DOM/frame 识别
│   ├── 课程/结果解析
│   └── 可见页面状态监测
├── Injected page script（page world）
│   ├── PeopleSoft FormData/fetch
│   ├── 状态机
│   └── 同源安全校验
└── Message bridge
    ├── 严格消息 schema
    ├── request/run ID
    └── 最小化返回数据
```

Safari content script 与页面 JavaScript 可能运行在隔离 world。若 content script 无法直接访问页面表单对象或现有函数，应注入最小 page-world 核心，并通过受限 `postMessage`/扩展消息桥通信。消息必须检查来源、类型、run ID 和 payload schema。

## 4. 代码复用建议

优先把 [enroll-bot.js](../enroll-bot.js) 拆成：

- `core/pure.js`：规范化、页面快照分类、课程/结果验证、状态机；
- `core/browser-adapter.js`：DOM、FormData、fetch、计时器与 frame 定位；
- `core/api.js`：preflight/start/status/result/stop；
- `extension/`：Safari 消息桥和 UI。

保持现有 Node 零依赖测试可直接运行。拆分前后应对导出函数做行为等价测试。

## 5. UI 安全要求

- 默认只读模式；正式 Start 使用明显不同的危险操作样式。
- Start 前展示学期、时间、课程集合和时区的最终摘要。
- 必须二次确认“会真实发送 Proceed/Finish”。
- 缺少 Sem 1/2 任一课程清单时禁用 Start。
- preflight 不通过时禁用 Start。
- 展示 section/class number 的人工核对提醒。
- 运行中禁用重复 Start，并提示不要在其他设备提交。
- `unknown` 使用最高级别警告，唯一首要动作是“打开/查询 Enrollment Status”。
- 日志默认不包含完整 HTML、姓名、学号、Cookie 或表单值。

## 6. iPadOS 生命周期策略

扩展应监测并记录：

- `visibilitychange`；
- `pagehide/pageshow`；
- `freeze/resume`（可用时）；
- 定时器漂移；
- 网络 online/offline；
- 页面导航或扩展重载。

建议策略：

- Start 前要求页面可见；
- 进入后台立即醒目警告；
- 提交前若检测到长时间冻结/漂移，重新执行 preflight 和时钟同步；
- 提交期间生命周期异常按 `unknown`；
- 不承诺锁屏、分屏后台或切换 App 后继续准时执行。

iPad 没有等价于 macOS `caffeinate` 的网页级强制保活能力。若目标是最高可靠性，Mac Chrome 仍应作为首选和备用方案。

## 7. 配置存储与隐私

可本地存储：

- 学期标签；
- 开放时间；
- 课程代码；
- 非敏感 UI 偏好。

不得存储：

- SIS 密码；
- Cookie/session token；
- 完整页面 HTML；
- 含个人信息的表单序列化内容。

优先使用扩展本地存储；不引入云同步，除非未来明确设计并获得用户授权。

## 8. 测试计划

### 核心测试

- 复用现有 20 项以上 Node 测试；
- 加入课程 section/class number UI 告警测试；
- 消息 schema 和未知消息拒绝；
- page-world/content-world 桥接顺序与超时；
- 扩展重载与重复注入幂等性。

### Safari/iPad 测试

- Safari Technology Preview/macOS Safari 的注入和 frame 访问；
- 真机 iPad 前台 30 分钟计时漂移；
- 锁屏、切 App、分屏、低电量模式；
- Wi-Fi 切换、离线、慢响应；
- 登录过期和页面导航；
- 扩展权限最小化与 App Store 隐私披露。

### 真实 SIS 验证

仍先执行只读 preflight。Proceed/Finish 只在测试环境或明确授权的真实窗口进行，不为测试随意改变选课状态。

## 9. 建议目录与分支

分支：

```text
codex/ipados-safari-extension
```

建议在现有仓库中新增：

```text
SafariExtension/
  App/
  Extension/
    Resources/
      manifest.json
      content.js
      page-core.js
      panel.html
      panel.css
      panel.js
```

具体 Xcode 结构应由已安装 Xcode 版本和 Safari Web Extension 模板决定，不要手写无法被 Xcode 识别的工程文件。

## 10. 第一阶段完成定义

- iPad Safari 可启用扩展并限定 `sis-main.hku.hk` 权限；
- 页面面板可显示 v10 核心版本；
- 真实 Select Term/cart 页的只读 preflight 与 Mac 输出一致；
- 配置可本地保存但不含敏感数据；
- Start 默认禁用，直到双学期课程清单和 preflight 完整；
- 生命周期告警可在真机触发；
- 所有原有测试与新增扩展测试通过；
- 尚未真实提交时，文档明确标记“只读验证完成、提交未验证”。

## 11. 新对话启动提示词

```text
请基于 /Users/apple/Documents/SING/sis-enroll-bot 已提交的 v10 稳定核心，
在新分支 codex/ipados-safari-extension 上实现 iPad Safari Web Extension。
先完整阅读 README.md、docs/ARCHITECTURE.md、docs/VALIDATION.md、
docs/SAFARI_EXTENSION_HANDOFF.md 和现有测试。
不要改变核心安全语义；第一阶段只实现扩展骨架、页面控制面板、配置存储、
真实 SIS 只读 preflight 与 iPad 生命周期告警，不发送 Proceed/Finish。
开始前先检查本机 Xcode/Safari 工具链，并给出可验证的实施计划。
```
