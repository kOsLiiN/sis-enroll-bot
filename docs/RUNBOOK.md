# 正式运行手册

本文面向实际操作人员。目标是在不泄露凭证、不并发提交、不误报成功的前提下运行 SIS Enroll Bot v10。

> 自动化可能受到学校规章、系统条款或公平使用政策限制。运行前应确认获准使用。脚本不会绕过验证码、二次认证、课程限制或服务器排队。

## 1. 运行条件

- Mac 开机并接电，Chrome 保持运行。
- 网络稳定；不要切换 Wi-Fi、VPN 或代理。
- SIS 已登录，两个学期的 Temporary Course List 已人工核对。
- SIS 标签页保持前台，不关闭、不刷新、不导航。
- 不在 iPad、手机或另一浏览器同时提交同一账户。
- macOS 可在独立终端运行 `caffeinate -dimsu` 防止休眠；结束后按 `Control+C`。

脚本在 Chrome 页面内运行，不是云端任务。关闭页面、Chrome 崩溃、电脑休眠或登录过期都会中断任务。

## 2. 建议时间线

以 Sem 1 10:00、Sem 2 10:10（香港时间）为例：

| 时间 | 操作 |
|---|---|
| 09:35–09:40 | 接电、确认网络，运行 `caffeinate -dimsu`。 |
| 09:40–09:45 | 重新登录 SIS，人工核对 Sem 1 与 Sem 2 的课程、section 和 class number。 |
| 09:45–09:50 | 注入当日仓库中的最新版 `enroll-bot.js`。 |
| 09:50 前 | 分别在两个学期完成只读 `preflight()`；记录课程清单。 |
| 09:50–09:55 | 回到 Sem 1 Temporary Course List，启动双学期任务一次。 |
| 09:55–结束 | SIS 标签页保持前台；不点击、不刷新、不在其他设备提交。 |
| 任务结束 | 查看 `getResult()` 与 `getLogs()`；再人工打开 Enrollment Status 核对。 |

不要提前数小时或数天启动；脚本不负责长期维持 SIS 登录态。

## 3. Chrome Console 注入

本机没有 Agent WebBridge 时，使用此方式。

在终端运行：

```bash
cd /Users/apple/Documents/SING/sis-enroll-bot
pbcopy < enroll-bot.js
```

回到 SIS 顶层页面，按 `Option+Command+J` 打开 Console，粘贴并回车。若 Chrome 显示防粘贴警告，手工输入 `allow pasting` 后再粘贴。成功提示应为：

```text
[enroll-bot] enroll-bot v10 已加载；先运行 preflight()，它不会发送请求
```

不要把密码、Cookie、完整 HTML 或敏感 Network 内容复制给他人。

## 4. 只读核验

Sem 1 示例：

```js
window.__enrollBot.preflight({
  termLabel: "2026-27 Sem 1",
  expectedCourses: ["REPLACE_WITH_SEM1_COURSE_1", "REPLACE_WITH_SEM1_COURSE_2"]
})
```

只有下面条件同时成立才可以继续：

```js
{
  ok: true,
  noRequestsSent: true,
  pageKind: "cart",
  currentTerm: "2026-27 Sem 1",
  issues: []
}
```

还要人工展开并核对 `visibleCourses`。脚本按课程代码比较集合，不区分同一课程的 section/class number；页面上的班别仍须人工确认。

切换到 Sem 2 Temporary Course List 后，用 Sem 2 的完整、非空课程清单重复检查。不要点击 `Proceed`。

## 5. 正式启动

以下仅为模板。必须把 Sem 2 示例课程替换为实际清单：

```js
window.__enrollBot.start({
  rounds: [
    {
      openTime: "2026-08-18T10:00:00+08:00",
      termLabel: "2026-27 Sem 1",
      expectedCourses: ["REPLACE_WITH_SEM1_COURSE_1", "REPLACE_WITH_SEM1_COURSE_2"]
    },
    {
      openTime: "2026-08-18T10:10:00+08:00",
      termLabel: "2026-27 Sem 2",
      expectedCourses: ["REPLACE_WITH_REAL_SEM2_COURSE"]
    }
  ]
})
```

预期立即返回：

```js
{ started: true, status: "running", rounds: 2, runId: "..." }
```

如果 `started` 不是 `true`，不要反复调用；先阅读 `error`。

运行中可查看：

```js
window.__enrollBot.getStatus()
window.__enrollBot.getLogs()
```

任务结束后查看：

```js
window.__enrollBot.getResult()
```

`start()` 只能调用一次。页面刷新后内存任务即丢失；不要刷新来“查看进度”。

## 6. 状态与处置

| 状态 | 含义 | 处置 |
|---|---|---|
| `running` | 正在等待、准备或提交 | 保持页面前台；只读查看 status/logs。 |
| `completed` | 每轮结果均严格核验为成功 | 保存结果，仍建议人工查 Enrollment Status。 |
| `completed_with_errors` | 合法结果页含失败、警告、候补，或窗口结束 | 按结果逐门处理，不自动重交。 |
| `failed` | 提交前或 Proceed 阶段明确失败 | 阅读错误；确认没有未知提交后再决定人工操作。 |
| `unknown` | 请求可能已送达，但结果无法确认 | **禁止再次 start 或手动重复提交；先查 Enrollment Status。** |
| `stopped` | 等待或非提交阶段成功停止 | 核对页面和时间后再决定是否重启。 |

任何 `unknown` 都优先人工查询 Enrollment Status。网络超时并不等于服务器没有处理请求。

## 7. 停止任务

```js
window.__enrollBot.stop()
```

等待阶段停止通常安全。若正在发送 Proceed 或 Finish，浏览器只能取消客户端等待，不能撤回服务器已收到的请求，因此状态会按 `unknown` 处理。

## 8. WebBridge 方式

仅在已安装并启动兼容的 Agent WebBridge 时使用：

```bash
cd /Users/apple/Documents/SING/sis-enroll-bot
export SIS_WEBBRIDGE_PROFILE="你的 Chrome Profile 名称"

./sis-bot.sh inject
./sis-bot.sh preflight REPLACE_WITH_SEM1_COURSE_1 REPLACE_WITH_SEM1_COURSE_2

SIS_EXPECTED_COURSES_SEM1="替换为真实 Sem 1 清单" \
SIS_EXPECTED_COURSES_SEM2="替换为真实 Sem 2 清单" \
SIS_TERM_LABEL_SEM1="2026-27 Sem 1" \
SIS_TERM_LABEL_SEM2="2026-27 Sem 2" \
  ./sis-bot.sh start \
    "2026-08-18T10:00:00+08:00" \
    "2026-08-18T10:10:00+08:00"
```

启动器会先验证课程清单，再连接 WebBridge；配置无效时不会接触浏览器。

## 9. 当天最终检查表

- [ ] 学校允许该自动化及当前请求频率。
- [ ] 仓库版本、Console 日志均显示 v10。
- [ ] Mac 接电且已防止休眠。
- [ ] SIS 登录刚刷新且当前有效。
- [ ] Sem 1/2 的课程、section、class number 已人工核对。
- [ ] 两个学期 `preflight()` 都是 `ok: true`、`noRequestsSent: true`。
- [ ] `expectedCourses` 与各自 `visibleCourses` 的课程代码集合完全一致。
- [ ] 时间带 `+08:00`，学年和学期标签无误。
- [ ] 只调用一次 `start()`。
- [ ] 不在其他设备或标签页并发提交。
- [ ] 遇到 `unknown` 时先查 Enrollment Status。
