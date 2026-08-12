# 验证记录与上线门槛

记录日期：2026-08-12（Asia/Shanghai）

稳定基线：v10，分支 `codex/harden-enrollment-state-machine`

## 1. 自动化验证

本地命令：

```bash
npm test
npm run check
git diff --check
```

当前覆盖：

- login、blocked、busy、cart、confirm、results、unknown 分类；
- 嵌套同源 PeopleSoft frame 定位与跨源排除；
- HKU 风格课程代码提取；
- 严格课程集合匹配，包含 missing 与 unexpected；
- 学期标签、term code 与歧义拒绝；
- 正式启动拒绝不含学年的 `term: 0/1` 或模糊学期标签；
- 明确时区校验与 round 时间顺序；
- 每轮非空 `expectedCourses`；
- blocked → confirm → results 时持续使用最新 document；
- 登录过期、繁忙、未知页面、空结果、部分失败；
- Finish 后禁止自动重放；
- stop 取消等待；
- `start()` 立即返回；
- WebBridge 健康检查、profile、SIS tab 绑定、JSON 转义与无效配置不接触浏览器。

测试使用合成且脱敏的内存状态，不连接真实 SIS，也不发送选课表单。

## 2. 已在真实 SIS 只读验证

2026-08-12 使用 Chrome、已登录 HKU SIS 完成：

- Select Term 页面正确识别为 `select_term`；
- `2026-27 Sem 1` 标签正确识别；
- Sem 1 Temporary Course List 正确识别为 `cart`；
- 实际课程代码可从选课车提取；
- 表单状态和 Proceed 动作可识别；
- `preflight()` 返回 `ok: true`、`noRequestsSent: true`。

实测过程中发现旧 v8 只依赖固定 iframe ID，当前页面曾被识别为 `unknown`。v9 起改为同源 frame 遍历；随后真实只读验证通过。v10 在此基础上增加严格课程集合与非空清单门槛。

## 3. 尚未在真实 SIS 验证

- Proceed POST 的真实响应结构；
- Confirm Classes 页的真实分类与最新 `ICStateNum` 解析；
- Finish Enrolling POST；
- View Results 的真实成功/error/warning/waitlist 行解析；
- 高峰负载、系统繁忙和网络超时下的真实行为；
- 明确 blocked 页的请求频率是否符合学校政策；
- Sem 1 结果后自动 Change Term → Sem 2；
- 双学期端到端流程；
- Safari/iPad 生命周期下的可靠性。

因此 v10 是“经过离线状态机测试和真实只读页面验证的候选稳定基线”，不是经过真实报名端到端验证的成品。

## 4. 已知风险

| 风险 | 缓解措施 | 剩余风险 |
|---|---|---|
| 陈旧 PeopleSoft 状态 | 每次使用最新响应 document | 真实响应结构尚未端到端验证 |
| 误提交额外课程 | 课程代码集合双向严格匹配 | 不区分 section/class number |
| 网络超时后重复提交 | 进入 `unknown`，禁止自动重放 | 需要用户正确执行人工核验 |
| 登录过期 | preflight 与页面分类 | 开窗前仍可能突然过期 |
| 后台节流/休眠 | 漂移告警、建议前台与 caffeinate | 浏览器或系统仍可能冻结 |
| SIS 改版 | 未知页面失败关闭 | 当天可能因此无法自动化 |
| 双设备并发 | 文档明确禁止 | 无法技术阻止另一设备操作 |
| 学校政策 | 使用前要求确认 | 仓库无法证明获得授权 |

## 5. 正式运行前验收门槛

- [ ] `npm test`、`npm run check`、`git diff --check` 全部通过。
- [ ] 当天重新注入，Console 明确显示 v10。
- [ ] Sem 1 与 Sem 2 均在真实 Temporary Course List 上执行 preflight。
- [ ] 两轮均为 `ok: true`、`noRequestsSent: true`、`pageKind: "cart"`。
- [ ] 每轮 `visibleCourses` 与配置课程代码集合完全一致。
- [ ] 人工核对每门 section/class number。
- [ ] 明确学校允许自动化和当前重试频率。
- [ ] 准备 `unknown` 时人工查询 Enrollment Status 的操作路径。

## 6. 推荐的后续真实验证策略

由于 Proceed/Finish 会改变真实选课状态，不应为了测试而随意触发。建议：

1. 在学校提供的测试环境或明确授权窗口验证完整流程；或
2. 正式运行当天将第一次真实执行视为受控上线，保持人在场监控；
3. 保存脱敏后的页面分类、阶段、HTTP 状态和耗时；
4. 不保存 Cookie、凭证或完整含个人信息的 HTML；
5. 若任何 Finish 后结果不明，立即停止并人工查 Enrollment Status。
