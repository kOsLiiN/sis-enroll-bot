# SIS Enroll Bot v10（安全加固版）

在香港大学 PeopleSoft SIS 的选课开放时间，按官方页面流程提交 Temporary Course List：

```text
Temporary Course List → Proceed → Confirm Classes → Finish Enrolling → View Results
```

这个版本优先保证 PeopleSoft 状态正确、结果可核验和异常可恢复。它不会承诺“必抢到”，也不把收到一段 HTML 等同于成功。

> 使用自动化工具可能受到学校规章、系统条款或公平使用政策限制。请先确认你获准使用，并控制请求频率。任何验证码、二次认证或人工确认都不会被绕过。

## 关键安全行为

- 每次 POST 都从服务器刚返回的最新 document 构造下一次请求，持续携带新的 `ICStateNum` 等 PeopleSoft 隐藏状态。
- 区分 cart、confirm、results、blocked、login、busy 和 unknown 页面。只有严格识别为 View Results 且至少解析到一条合法结果，才算已核验完成。
- `start()` 强制要求每轮提供非空 `expectedCourses`；提交前，选课车中的课程代码集合必须与配置完全一致，缺少或多出课程都会停止。
- 结果页必须覆盖这些课程。错误、warning 或 wait list 不会被算成成功。
- `Finish Enrolling` 请求超时、网络中断、HTTP 错误或返回无法识别页面时，状态变为 `unknown`。程序停止自动提交，并要求人工查询 Enrollment Status，避免重复提交。
- POST 默认超时 240 秒，因为官方说明高峰期确认可能耗时 2–3 分钟。
- `preflight()`（兼容别名 `dryRun()`）完全只读：不切换学期、不 POST，只检查当前 iframe、登录态、表单、隐藏字段、学期、按钮和选课车课程。
- 注入后会在当前页面及最多五层同源 frame 中识别真正带 PeopleSoft 状态的内容文档，不依赖单一 iframe ID。
- `start()` 立即返回，在页面后台运行；可随时调用 `getStatus()`、`getResult()` 或 `stop()`。停止会取消等待和浏览器侧的在途 fetch；若在提交阶段停止，服务器状态仍会标为 `unknown`。
- 默认 `leadMs=0`，不再提前投机提交。每轮开窗前重新读取页面并校时；HTTP `Date` 只有一秒粒度，日志会如实报告约 ±500ms 加网络 RTT 的不确定度。
- 不访问第三方服务、不含遥测，表单只允许向当前 `https://sis-main.hku.hk` 同源地址发送。

## 运行前准备

1. 在 Chrome 登录 SIS，打开 Enrollment Add Classes 对应学期的 Temporary Course List。
2. 把课程提前加入选课车，确认勾选状态正确。
3. 保持该标签页前台可见、电脑不休眠。
4. 选择 Chrome Console 注入；若已安装 Agent WebBridge，也可使用启动器并明确 Chrome profile。

WebBridge 启动器不会打开新 SIS 页面，也不会输入或读取凭证。每次命令都会先检查 `http://127.0.0.1:10086/status`，然后用 `find_tab` 绑定已打开的 `https://sis-main.hku.hk/*` 标签页。必须显式设置 `SIS_WEBBRIDGE_PROFILE`，避免命令路由到错误 profile。

若本机没有 Agent WebBridge，使用 Chrome Console 注入即可；参见 [`docs/RUNBOOK.md`](docs/RUNBOOK.md)。

## 推荐用法

```bash
cd /path/to/sis-enroll-bot
export SIS_WEBBRIDGE_PROFILE="你的 Chrome Profile 名称"

# 注入脚本
./sis-bot.sh inject

# 完全只读的检查
./sis-bot.sh preflight COMP2119 COMP2121

# 单学期：时间必须带时区
SIS_EXPECTED_COURSES="COMP2119,COMP2121" \
SIS_TERM_LABEL="2026-27 Sem 1" \
  ./sis-bot.sh start "2026-08-18T10:00:00+08:00"

# start 立即返回，之后独立查看状态/结果/日志或停止
./sis-bot.sh status
./sis-bot.sh result
./sis-bot.sh logs
./sis-bot.sh stop
```

两学期任务必须分别给出课程清单，避免把 Sem 1 的课程拿去核验 Sem 2：

```bash
SIS_EXPECTED_COURSES_SEM1="COMP2119,COMP2121" \
SIS_EXPECTED_COURSES_SEM2="COMP2396" \
SIS_TERM_LABEL_SEM1="2026-27 Sem 1" \
SIS_TERM_LABEL_SEM2="2026-27 Sem 2" \
  ./sis-bot.sh start \
    "2026-08-18T10:00:00+08:00" \
    "2026-08-18T10:10:00+08:00"
```

## 控制台 API

也可以把 `enroll-bot.js` 全文粘贴到 SIS 顶层页面的控制台：

```js
// 只读；不发送任何请求
window.__enrollBot.preflight({
  termLabel: "2026-27 Sem 1",
  expectedCourses: ["COMP2119", "COMP2121"],
});

// 后台启动并立即返回 {started, runId, ...}
window.__enrollBot.start({
  rounds: [
    {
      openTime: "2026-08-18T10:00:00+08:00",
      termLabel: "2026-27 Sem 1",
      expectedCourses: ["COMP2119", "COMP2121"],
    },
    {
      openTime: "2026-08-18T10:10:00+08:00",
      termLabel: "2026-27 Sem 2",
      expectedCourses: ["COMP2396"],
    },
  ],
});

window.__enrollBot.getStatus();
window.__enrollBot.getResult();
window.__enrollBot.getLogs();
window.__enrollBot.stop();
```

只读工具仍可用 `term: 0` / `term: 1` 表示 Sem 1 / Sem 2；正式 `start()` 必须使用包含学年的完整 `termLabel` 或精确 `termCode`，避免匹配到错误学年。程序按页面标签匹配，不按 radio 的 DOM 顺序，也没有硬编码学年。

`expectedCourses` 是提交安全白名单。代码会比较课程代码集合，但目前不会比较 section（例如 `-1A`）或 class number；正式运行前仍须人工核对具体班别。

### 可调参数

全局或每个 round 都可设置：

| 参数 | 默认值 | 含义 |
|---|---:|---|
| `requestTimeoutMs` | `240000` | 单次 POST 超时。超时后结果未知，不重放。 |
| `retryWindowMs` | `120000` | 仅对明确的“选课期尚未开放”页面重试的时间窗。 |
| `retryDelayMs` | `1000` | blocked 重试间隔，最低 500ms。 |
| `prepareBeforeMs` | `60000` | 开窗前多久读取最新页面、切换并核验学期。 |
| `syncBeforeMs` | `30000` | 每轮开窗前多久重新对时。 |
| `warmBeforeMs` | `3000` | 开窗前多久进行同源 HEAD 连接预热。 |
| `leadMs` | `0` | 提前量；默认不提前，最大 2000ms，风险自负。 |

## 状态语义

| 状态 | 含义 | 建议动作 |
|---|---|---|
| `running` | 正在等待、准备或提交 | 用 `status` 查看 phase，不要重复 start。 |
| `completed` | 每轮结果页均已严格核验为成功 | 保存 `result` 和日志。 |
| `completed_with_errors` | 得到合法结果页，但至少一门失败、warning、wait list，或重试窗结束 | 按结果页处理，不自动重交。 |
| `failed` | 提交前或 Proceed 阶段发现明确错误，如登录过期、学期不符、未知页面 | 修复问题后重新做 preflight。 |
| `unknown` | Finish、网络超时、HTTP 异常或提交中 stop 导致服务器状态不确定 | **不要再次 start；先去 SIS 查询 Enrollment Status。** |
| `stopped` | 在等待或非报名提交阶段成功取消 | 确认当前页面和时间后再决定是否重启。 |

## 测试

测试只使用内存中的合成、脱敏 PeopleSoft 状态，不连接 SIS：

```bash
npm test
npm run check
```

覆盖页面分类、结果核验、严格课程集合、课程/学期匹配、blocked→confirm、最新状态续传、登录过期、繁忙/未知 HTML、空结果、部分失败、重试窗口和 stop 取消。

## 已知边界

- PeopleSoft 页面可能在未来改版；首次使用或改版后必须先跑只读 `preflight`，并人工核对输出。
- 无真实 SIS 凭证、测试环境和开放窗口，因此仓库内测试不能证明生产页面选择器或学校政策允许自动化。
- 已在真实 SIS 上只读验证 Select Term、Sem 1 Temporary Course List、课程识别和 `noRequestsSent: true`；尚未真实发送 Proceed、Finish 或验证 View Results。
- 课程安全门只比较规范化课程代码，不校验同一课程的 section/class number。
- 双学期任务串行执行；Sem 1 若进入 `unknown` 或硬失败，Sem 2 不会继续。
- 页面内存中的状态不会自动显示到可见 SIS 页面；任务运行时不得同时手动点击或在其他设备提交。
- 浏览器 `AbortController` 只能取消客户端等待，不能撤回服务器已经收到的 POST，所以提交中断一律按未知状态处理。
- 本项目当前没有上游明确 LICENSE；`package.json` 标记为 `UNLICENSED`，不是新增开源授权。

## 文档

- [`docs/RUNBOOK.md`](docs/RUNBOOK.md)：正式运行当天的逐步清单、控制台命令和异常处置。
- [`docs/ARCHITECTURE.md`](docs/ARCHITECTURE.md)：PeopleSoft 表单协议、状态机、计时与安全边界。
- [`docs/VALIDATION.md`](docs/VALIDATION.md)：已验证、未验证项目和上线前验收清单。
- [`docs/SAFARI_EXTENSION_HANDOFF.md`](docs/SAFARI_EXTENSION_HANDOFF.md)：iPad Safari Web Extension 的范围、架构与交接约束。

## 文件

- `enroll-bot.js`：可直接注入浏览器的机器人本体；Node 环境下也导出纯函数供离线测试。
- `sis-bot.sh`：带健康检查、profile 路由、标签页绑定、临时文件清理和响应校验的 WebBridge 启动器。
- `test/enroll-bot.test.js`：零外部依赖的离线状态机测试。
- `docs/`：运行、架构、验证与 Safari 扩展交接文档。
