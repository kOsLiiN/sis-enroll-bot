# 技术架构与安全模型

## 1. 系统定位

SIS Enroll Bot 是注入已登录 `sis-main.hku.hk` 页面的浏览器内自动化。它不托管账户、不保存密码、不获取独立 SIS API，也不绕过学校的身份认证。

它自动化的是官方 PeopleSoft 流程：

```text
Temporary Course List
  → Proceed
  → Confirm Classes
  → Finish Enrolling
  → View Results
```

## 2. PeopleSoft 表单模型

PeopleSoft 的多个按钮通常提交到同一个 `win0` 表单地址，服务器根据隐藏字段区分动作与页面状态：

- `ICAction`：当前按钮对应的动作标识。
- `ICStateNum`：服务器生成的页面状态序号。
- 其他隐藏字段：组件、学期和页面上下文。
- 登录 Cookie：由浏览器在同源请求中自动附带，脚本不读取其值。

每个服务器响应都可能携带新的状态字段。因此状态机始终用“刚收到的 document”构造下一次 POST：

```text
document N + Proceed
    ↓ POST
document N+1 + Finish
    ↓ POST
document N+2 + results
```

旧版本曾存在复用陈旧 document 的风险；v10 明确持续传递最新 document。

## 3. 文档与页面识别

顶层 SIS 门户可能嵌套多个 frame。脚本最多遍历五层同源 `iframe/frame`，按以下信号选择 PeopleSoft 内容文档：

- `win0` 表单；
- `ICStateNum`、`ICAction`；
- 学期单选项；
- Proceed、Finish、Change Term、Continue 动作；
- 可识别的页面类型。

跨源 frame 不会被读取。选中的 document 会分类为：

| 类型 | 关键依据 |
|---|---|
| `select_term` | 学期选项及 Continue/页面文字 |
| `cart` | Temporary Course List/Step 1 及 Proceed |
| `confirm` | Confirm Classes/Step 2 及 Finish |
| `results` | View Results/Step 3 及可解析结果 |
| `blocked` | 明确的未开放/暂停报名文案 |
| `login` | 登录页或会话过期文案 |
| `busy` | 明确的系统繁忙文案 |
| `unknown` | 其余无法可靠识别的页面 |

`unknown` 默认失败关闭，不猜测下一步。

## 4. 配置与课程安全门

`start()` 的每一轮必须包含：

- 带明确时区的 `openTime`；
- 完整学期目标（含学年的 `termLabel` 或精确 `termCode`）；
- 非空 `expectedCourses`。

提交前会规范化课程代码（例如 `COMP 2121` → `COMP2121`），然后双向比较集合：

```text
expectedCourses − visibleCourses = missing
visibleCourses − expectedCourses = unexpected
```

只有 `missing=[]` 且 `unexpected=[]` 才允许继续。

当前安全门的粒度是课程代码，不包括 section/class number。比如 `COMP2121-1A` 与同一课程的另一 section 会被视为同一个 `COMP2121`；这是已知边界，需在 UI 上人工核对。

## 5. 计时流程

默认参数：

| 参数 | 默认值 | 用途 |
|---|---:|---|
| `prepareBeforeMs` | 60,000 | 开窗前选择学期并执行内部 preflight。 |
| `syncBeforeMs` | 30,000 | 开窗前重新估算 SIS 与本机时钟偏差。 |
| `warmBeforeMs` | 3,000 | 开窗前发送两次同源 HEAD 预热连接。 |
| `leadMs` | 0 | 默认不提前提交。 |
| `requestTimeoutMs` | 240,000 | 单次 POST 等待上限。 |
| `retryWindowMs` | 120,000 | 仅对明确 blocked 页继续尝试的窗口。 |
| `retryDelayMs` | 1,000 | blocked 之间的间隔。 |

时钟同步使用三次同源 HEAD 响应的 HTTP `Date`。该头只有一秒粒度，所以报告的不确定度至少约 ±500ms，再加网络 RTT 和样本离散度。它不是高精度时间协议。

## 6. 网络行为

预期每轮正常路径：

- 三次同源 HEAD 用于时钟估算；
- 两次同源 HEAD 用于连接预热；
- 一次 Proceed POST；
- 一次 Finish POST；
- 若需自动换学期，额外产生 Change Term 和 Continue POST。

POST 的约束：

- 仅允许当前 `https://sis-main.hku.hk` 同源地址；
- `credentials: include`，由浏览器附带登录态；
- `Content-Type: application/x-www-form-urlencoded`；
- 非 2xx、跨源响应、非 HTML、网络失败或超时均不会当作成功；
- 不访问第三方、不含遥测。

## 7. 报名状态机

```text
cart/blocked ──Proceed──> confirm ──Finish──> results
     │                       │                 │
     ├─ blocked：窗口内等待 ┤                 ├─ 全部 success：completed
     ├─ login/busy/unknown：停止             ├─ error/warning/waitlist：completed_with_errors
     └─ 其他响应：停止                       └─ 无法核验：unknown
```

关键规则：

- Proceed 后只有 `confirm` 才会执行 Finish。
- 明确 `blocked` 才允许重试 Proceed。
- busy、login、unknown 不会作为可重试成功路径。
- Finish 只发送一次；之后任何不可核验状态都进入 `unknown`。
- 旧 View Results 页不能当成本轮新结果。

## 8. 结果核验

脚本从结果行中提取：

- 课程代码；
- `success`、`error`、`warning` 或 `waitlist` 状态；
- 对应文本摘要。

只有以下条件同时满足才返回成功：

- 当前页面严格识别为 results；
- 结果行非空；
- 每个 `expectedCourses` 都能匹配结果；
- 所有结果行均为 success。

## 9. 失败语义

浏览器取消 fetch 不代表服务器撤销请求。请求可能已离开设备，但客户端未收到响应。因此：

- 提交期间 stop；
- POST 超时；
- 网络中断；
- 非正常 HTTP/内容类型；
- Finish 后未知页面；

都进入 `unknown`，并要求人工查询 Enrollment Status，禁止自动重放。

## 10. 双学期语义

round 按时间串行运行：Sem 1 完成后才进入 Sem 2。若 Sem 1 得到明确、可核验的结果，即使含课程失败，也可继续下一轮；若 Sem 1 是 `unknown`、会话过期或其他硬失败，任务整体停止，不继续 Sem 2。

## 11. 浏览器生命周期

任务状态只存在于页面 JavaScript 内存：

- 页面刷新或关闭会丢失任务；
- Chrome/系统休眠会冻结计时器；
- 后台标签页可能被节流；
- 可见 SIS DOM 不会随内存中的 fetch 自动更新；
- 运行中人工点击会与内存状态并发并造成冲突。

这些约束也是 Safari/iPad 移植必须重点处理的部分。
