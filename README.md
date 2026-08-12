# SIS Enroll Bot v10

一个面向香港大学 PeopleSoft SIS 的安全优先选课自动化工具。它运行在已经登录的浏览器页面内，按照官方页面状态依次执行：

```text
Temporary Course List
  → Proceed
  → Confirm Classes
  → Finish Enrolling
  → View Results
```

本项目的重点不是宣称“零延迟”或“必抢到”，而是在自动化真实报名操作时保持 PeopleSoft 状态正确、提交范围可控、结果可以逐门核验，并在结果不确定时停止而不是盲目重试。

> 自动化工具可能受到学校规章、系统条款或公平使用政策限制。请仅在获准的情况下使用，并自行确认请求频率符合规定。本项目不会绕过登录、验证码、二次认证、课程限制、名额限制或服务器排队。

## 项目来源与致谢

本项目由 [randyxian08/sis-enroll-bot](https://github.com/randyxian08/sis-enroll-bot) 演进而来。感谢原作者 [@randyxian08](https://github.com/randyxian08) 公开最初实现，并探索了以下关键思路：

- 在已登录的浏览器上下文中操作 PeopleSoft；
- 通过 `ICAction` 驱动 Enrollment Shopping Cart 的页面流程；
- 使用同源表单请求衔接 Proceed 与 Finish；
- 为多学期定时提交和 WebBridge 注入提供初始实现。

v10 在这个起点上进行了大规模重构。当前代码的设计目标、状态机、安全边界、测试体系和运行方式均以本仓库的真实实现为准。本文档也是围绕 v10 重新编写，不是原项目 README 的改写版。

本项目与香港大学及其信息技术部门无官方关联。

## 我们做了什么

相较于早期实现，v10 的核心变化如下。这里的对比用于说明本 fork 的技术路线，并非否定原作者的探索价值。

| 维度 | 早期实现 | v10 |
|---|---|---|
| 流程控制 | 线性执行若干 POST | 显式状态机，只允许合法页面转换 |
| PeopleSoft 状态 | 可能预先封装或复用旧请求体 | 每一步都使用服务器最新返回的 document 和 `ICStateNum` |
| 运行前检查 | `dryRun` 会推进页面并发送请求 | `preflight()` 严格只读，保证不发送 POST |
| 学期约束 | `term: 0/1` 主要按 Sem 顺序选择 | 正式启动强制完整学年标签或精确 term code |
| 课程约束 | 不强制提交白名单 | 选课车课程代码集合必须与 `expectedCourses` 完全一致 |
| 页面识别 | 依赖少量页面文字与固定 iframe | 遍历同源 frame，并分类八种页面状态 |
| 结果判断 | 收到结果页后统计图标 | 必须逐门覆盖预期课程，且所有结果均为 success |
| 异常处理 | 广泛重试 | 区分明确失败与不确定状态，Finish 不自动重放 |
| 定时策略 | 默认提前投机提交 | 默认 `leadMs=0`，如实报告约 ±500ms 加 RTT 的不确定度 |
| 运行控制 | 长任务接口较难独立观察 | `start()` 立即返回，提供 status/result/logs/stop |
| 启动器 | 基础 WebBridge 调用 | 健康检查、显式 profile、SIS tab 绑定、JSON/HTTP 校验 |
| 工程保障 | 以实用脚本为主 | 20 项离线状态机测试、Shell 集成测试和 GitHub Actions CI |

## 主要创新

### 1. 服务器状态驱动的报名状态机

PeopleSoft 的页面不是一组彼此独立的 API。服务器会在每次响应中更新 `ICStateNum` 等隐藏字段。因此 v10 不会拿初始页面连续发送两个按钮动作，而是始终沿用最新响应：

```text
document N + Proceed
  → document N+1 + Finish
  → document N+2 + Results
```

Proceed 后只有严格识别为 Confirm Classes 才会继续 Finish；任何未知页面都会停止。

### 2. 学期与课程的双重提交白名单

每一轮真实任务必须同时提供：

- 带明确时区的 `openTime`；
- 包含学年的完整 `termLabel`，或精确 `termCode`；
- 非空 `expectedCourses`。

提交前会双向比较课程集合：

```text
expectedCourses - visibleCourses = missing
visibleCourses - expectedCourses = unexpected
```

只有 `missing` 和 `unexpected` 都为空才允许继续。这可以阻止选错学年、漏配课程或把购物车中的额外课程一起提交。

### 3. 把“不知道”建模为正式状态

网络超时不等于服务器没有收到请求，浏览器取消 fetch 也不能撤销已经到达服务器的 POST。v10 因此引入 `unknown`：

- Finish 请求超时或网络中断；
- POST 返回异常 HTTP、非 HTML 或未知页面；
- 提交过程中调用 `stop()`；
- 到达结果页但无法严格覆盖预期课程。

出现 `unknown` 后，程序不会重复 Finish，也不会继续下一学期。用户必须先人工查询 Enrollment Status。

### 4. 真正只读的 `preflight()`

`preflight()` 只检查当前 DOM，不切换学期、不点击按钮、不调用提交接口。它会核验：

- SIS 登录态和当前页面类型；
- PeopleSoft 表单及 `ICStateNum`、`ICAction`；
- 表单目标是否仍为当前 HTTPS 同源；
- 完整学期是否匹配；
- Proceed/Finish 动作是否可识别；
- 选课车课程是否与白名单完全一致。

返回对象始终带有 `noRequestsSent: true`，便于把只读检查和真实提交明确分开。

### 5. 失败关闭与可观测运行

脚本区分 `select_term`、`cart`、`confirm`、`results`、`blocked`、`login`、`busy` 和 `unknown`。只有明确的 `blocked` 才允许在受限窗口内重试 Proceed；busy、login 和 unknown 都不会被当成可恢复成功路径。

后台任务可以独立查询状态、结果和最近日志，也可在等待阶段停止。

## 安全边界

- 仅面向 `https://sis-main.hku.hk`，应在该站点的顶层页面注入和运行。
- 表单只允许提交到当前 HTTPS 同源地址。
- 不在脚本中读取或保存密码、Cookie 值；请求只使用浏览器已有的同源登录态。
- 不访问第三方服务，不包含遥测。
- 不把任意 HTML 响应当作成功。
- 不把 error、warning 或 wait list 算作成功。
- 不在 Finish 状态未知时自动重放请求。
- 不允许多轮任务共用一份模糊课程清单。

## 当前验证状态

已经完成：

- 20 项离线状态机测试；
- Shell 启动器集成测试；
- Node 与 Bash 语法检查；
- GitHub Actions CI；
- 在真实 SIS 上只读验证 Select Term 页面；
- 在真实 Sem 1 Temporary Course List 上验证课程、表单和 Proceed 识别；
- 在真实页面确认 `preflight()` 返回 `noRequestsSent: true`。

尚未完成：

- 在真实 SIS 上发送 Proceed；
- 解析真实 Confirm Classes 响应；
- 发送真实 Finish Enrolling；
- 核验真实 View Results；
- 高峰负载下的双学期端到端验证。

因此 v10 是经过离线状态机测试和真实只读页面验证的候选稳定版本，不应被描述为已经完成真实报名端到端验证。

## 使用前准备

1. 在桌面版 Chrome 登录 SIS。
2. 分别打开 Sem 1 和 Sem 2 的 Temporary Course List。
3. 人工核对课程、section 和 class number。
4. 保持 Mac 接电、网络稳定、Chrome 页面前台可见。
5. 不要在 iPad、手机或其他标签页同时提交同一账户。

脚本运行在浏览器页面内，不是云端任务。关闭页面、刷新页面、Chrome 崩溃、电脑休眠或登录过期都会终止任务。

完整的当天操作清单见 [`docs/RUNBOOK.md`](docs/RUNBOOK.md)。

## Chrome Console 快速开始

当前最直接的用法是把脚本注入已经登录的 SIS 顶层页面。

```bash
cd /path/to/sis-enroll-bot
pbcopy < enroll-bot.js
```

在 SIS 页面按 `Option+Command+J` 打开 Console，粘贴并执行。应看到：

```text
[enroll-bot] enroll-bot v10 已加载；先运行 preflight()，它不会发送请求
```

### 只读检查

```js
window.__enrollBot.preflight({
  termLabel: "2026-27 Sem 1",
  expectedCourses: ["COMP2119", "COMP2121"]
})
```

可以继续的典型结果为：

```js
{
  ok: true,
  noRequestsSent: true,
  pageKind: "cart",
  currentTerm: "2026-27 Sem 1",
  visibleCourses: ["COMP2119", "COMP2121"],
  issues: []
}
```

脚本目前只按课程代码比较集合，不区分同一课程的 section/class number；这些信息仍须人工核对。

### 启动双学期任务

下面只是配置模板。必须把时间、学期和课程替换成当次真实信息：

```js
window.__enrollBot.start({
  rounds: [
    {
      openTime: "2026-08-18T10:00:00+08:00",
      termLabel: "2026-27 Sem 1",
      expectedCourses: ["COMP2119", "COMP2121"]
    },
    {
      openTime: "2026-08-18T10:10:00+08:00",
      termLabel: "2026-27 Sem 2",
      expectedCourses: ["COMP2396"]
    }
  ]
})
```

`start()` 会立即返回任务 ID，不会让 Console 一直阻塞：

```js
window.__enrollBot.getStatus()
window.__enrollBot.getResult()
window.__enrollBot.getLogs()
window.__enrollBot.stop()
```

正式运行期间不要刷新页面、手动点击 Proceed/Finish，或在另一台设备提交。

## 可选的 WebBridge 启动器

如果本机已经安装并启动兼容的 Agent WebBridge，可以使用 `sis-bot.sh`。启动器不会打开新的 SIS 页面，也不会处理登录凭证；它只绑定指定 Chrome profile 中已经打开的 SIS 标签页。

```bash
cd /path/to/sis-enroll-bot
export SIS_WEBBRIDGE_PROFILE="你的 Chrome Profile 名称"

./sis-bot.sh inject
./sis-bot.sh preflight COMP2119 COMP2121

SIS_TERM_LABEL_SEM1="2026-27 Sem 1" \
SIS_TERM_LABEL_SEM2="2026-27 Sem 2" \
SIS_EXPECTED_COURSES_SEM1="COMP2119,COMP2121" \
SIS_EXPECTED_COURSES_SEM2="COMP2396" \
  ./sis-bot.sh start \
    "2026-08-18T10:00:00+08:00" \
    "2026-08-18T10:10:00+08:00"
```

之后可独立执行：

```bash
./sis-bot.sh status
./sis-bot.sh result
./sis-bot.sh logs
./sis-bot.sh stop
```

## 运行状态

| 状态 | 含义 | 建议操作 |
|---|---|---|
| `running` | 正在等待、准备或提交 | 保持页面前台，不要重复 start |
| `completed` | 每轮结果均严格核验为成功 | 保存结果，并人工复核 Enrollment Status |
| `completed_with_errors` | 合法结果页包含失败、警告或候补 | 按结果逐门处理，不自动重交 |
| `failed` | 提交前或 Proceed 阶段出现明确错误 | 阅读错误并重新检查页面 |
| `unknown` | 请求可能已经到达服务器，但结果无法确认 | **禁止重交，先查询 Enrollment Status** |
| `stopped` | 等待或非提交阶段成功停止 | 核对页面与时间后再决定是否重启 |

## 计时与请求策略

| 参数 | 默认值 | 作用 |
|---|---:|---|
| `prepareBeforeMs` | `60000` | 开窗前选择并核验学期 |
| `syncBeforeMs` | `30000` | 开窗前重新估算 SIS 时钟偏差 |
| `warmBeforeMs` | `3000` | 开窗前进行同源 HEAD 连接预热 |
| `leadMs` | `0` | 默认不提前提交 |
| `requestTimeoutMs` | `240000` | 单次 POST 的等待上限 |
| `retryWindowMs` | `120000` | 明确 blocked 状态的重试窗口 |
| `retryDelayMs` | `1000` | blocked 状态之间的最短等待 |

HTTP `Date` 只有一秒粒度，因此时钟估算的不确定度至少约为 ±500ms，再加网络 RTT。预热无法缩短 SIS 自身的排队和处理时间。

## 开发与测试

项目不依赖第三方 npm 运行库。测试使用合成、脱敏的 PeopleSoft 状态，不连接真实 SIS，也不会发送选课请求。

```bash
npm test
npm run check
```

CI 在 Node.js 18 和 22 上运行相同检查。

## 文档索引

- [`docs/RUNBOOK.md`](docs/RUNBOOK.md)：正式运行当天的逐步清单与异常处置。
- [`docs/ARCHITECTURE.md`](docs/ARCHITECTURE.md)：PeopleSoft 表单、状态机、网络和安全模型。
- [`docs/VALIDATION.md`](docs/VALIDATION.md)：已验证项目、未验证项目和上线门槛。
- [`docs/SAFARI_EXTENSION_HANDOFF.md`](docs/SAFARI_EXTENSION_HANDOFF.md)：iPad Safari 扩展的设计范围与交接约束。

## 仓库结构

```text
enroll-bot.js                 浏览器内核心与公开 API
sis-bot.sh                   可选的 WebBridge 启动器
test/                        状态机与 Shell 集成测试
docs/                        运行、架构、验证和扩展设计文档
.github/workflows/ci.yml     GitHub Actions CI
```

iPad Safari Web Extension 仍是独立开发阶段；浏览器核心 v10 不承诺在 iPad 锁屏或后台状态下可靠运行。

## 许可证与署名

原仓库当前没有明确的 LICENSE 文件。本仓库因此在 `package.json` 中标记为 `UNLICENSED`；这不是新增开源授权。使用、再分发或提交上游前，请自行确认相关权利和原作者意愿。

再次感谢 [@randyxian08](https://github.com/randyxian08) 提供最初项目和 PeopleSoft 自动化探索。本 fork 的后续问题、文档和安全设计请以当前仓库为准。
