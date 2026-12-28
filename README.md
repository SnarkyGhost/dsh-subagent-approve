# dsh-subagent-approve

[中文](./README.md) | [English](./README.en.md)

**让本地 DSH 子代理拥有层层转交的审批通道。**

DSH 启动子代理时会把权限范围固定下来，并把审批策略钉死在 `never`。子代理遇到需要审批的工具时只能 fail-closed，无法询问启动它的人。`dsh-subagent-approve` 只补上这条缺失的决策链，不替换 DSH 沙箱，也不自动放行：

```text
子代理工具请求
  -> DSH 原生 approval/request
  -> 根会话 user question
  -> 允许一次 / 本会话持续允许 / 拒绝
  -> DSH 执行或 fail-closed
```

这不是沙箱，也不绕过 DSH 的权限系统。

## 为什么需要它

子代理的价值在于能实际做事。默认的 fail-closed 策略是安全的，但它让被委派的子代理无法把权限决定交给真正负责这次任务的人。这个插件只增加这一条缺失的路径：

- 子代理继续在自己的 DSH 沙箱里运行；
- 用户通过根会话看到子代理的审批请求；
- 用户可以选择允许一次、同一子代理的同一工具在本会话内持续允许，或拒绝；
- 父会话不存在、UI 不可用、超时、取消或返回格式错误时，一律按拒绝处理。

## 插件改变了什么

| 层级 | 行为 |
|---|---|
| 权限预设 | 子代理继承父会话的原生预设：`read-only`、`workspace-write`、`danger-full-access` 或 `auto`。父会话是 `custom` 时，按底层沙箱模式归一到最接近的原生预设，避免子代理停在 `Custom`。 |
| 审批策略 | `read-only`、`workspace-write` 和 `auto` 子代理使用 `ask`；`danger-full-access` 子代理保持 `never`，因为全权限没有需要审批的边界。`auto` 子会话必须把 `approval/policy` 从委派固定的 `never` 补写成 `ask`，否则自动审查的拒绝是终局、审批桥接不到。 |
| 父会话实时变化 | 父会话权限改变后，通过 `session/event` 同步到已存在的子代理并级联到其后代；子会话的权限偏离父会话时会被拉回，从持久化恢复也按父会话重新对齐。 |
| UI 刷新 | 客户端监听父会话的 `permissions` 投影；变化时对已打开的子会话直连 `session.projections` Remote 重新读取投影并写入子会话的投影 store，未与父会话一致时有界重试，让子对话的权限 chip 更新。 |
| 审批传输 | 子代理的 `approval/request` 通过根会话的 `ctx.userQuestions.ask` 转交用户。 |
| 缺失/取消 | 一律拒绝，绝不让 unavailable 变成允许。 |

插件**不会**修改 `dsh-subagent` 的宿主源码，也不会改写 DSH 的沙箱实现。

## 权限模型

### 预设继承

子代理拿到与父会话相同的原生预设：

```text
read-only          -> read-only
workspace-write    -> workspace-write
danger-full-access -> danger-full-access
auto               -> auto
```

如果父会话的有效状态是 `custom`，插件会读取底层 sandbox/approval 状态，映射到最接近的原生预设，再写入子代理。这样 UI 里不会再出现子代理一直显示 `Custom` 的情况。

`auto`（自动审查）也按整 preset 继承：父会话是 `auto`，或自定义但等价于 `auto`（完全权限 + `ask`）时，子代理归到 `auto`，自动审查继续生效。

父会话权限变化时，正在运行和已经结束的子会话都会同步；已结束的子会话通过持久会话写入，不需要等下一次恢复。

子会话不保留独立权限：它始终被钉在父会话当前的权限状态上，`permission/preset` 身份、`sandbox`、`approval` 三者都与父会话对齐（不能只看 `current()` 派生出的名字——官方会把 `auto` + `never` 也算成 `auto`）。子会话被外部改写（子代理自身、旧入口、恢复旧日志）时，会在下一拍被拉回父会话状态；子会话从持久化恢复时同样按父会话对齐；父会话不可达时收紧到最紧的可用预设（优先 `read-only`），不允许放大。

### 审批桥

只有真正会触发 DSH 原生 `approval/request` 的操作才会经过审批桥。这个边界是刻意的：

- DSH 原生 `pwsh`、`bash`、CUA 等会请求升权的工具可以走审批；
- 自己实现私有沙箱、直接返回硬拒绝、完全不调用 `approval/request` 的工具，无法被这个插件放行。

`dsh-ops` 就是后者的例子。如果当前只有 `ops_bash`，请改用 DSH 原生 shell 验证审批，不要用 `ops_bash`。

### 本会话持续批准

三个选项：

- **允许一次**：只对当前请求返回 `allowed-once`；
- **本会话持续允许**：同一根会话、同一子代理、同一工具，在根会话存活期间不再重复询问；
- **拒绝**：当前请求最终拒绝。

授权范围是“根会话 + 子代理 + 工具名”。根会话或子代理销毁、插件卸载时清除。

## 安装

要求 DSH `0.4.0-rc.1`，或仍提供 `dsh-subagent`、`dsh-user-approval`、`dsh-permission-presets`、`dsh-user-questions`、session-event 服务的后续兼容版本。0.3.x 请使用 0.1.7。

```powershell
# 下载 release 附件后，安装到目标 profile：
dsh plugin --profile desktop add .\dsh-subagent-approve-0.2.1.tgz
```

安装后刷新 DSH 客户端页面。普通插件更新不需要重启整个桌面应用；宿主插件可以热重载，客户端只需要页面刷新。只有客户端 bundle 没有被加载时，才需要重启 DSH。

## 验证

```powershell
cd dsh-subagent-approve
npm test
```

测试覆盖：

- 预设与审批策略判断；
- fail-closed、拒绝和非法回答；
- 会话级授权与拒绝；
- 父会话权限变化时对运行中和已结束子会话的同步；
- 子会话恢复也按父会话对齐；子会话偏离父会话会被拉回；父会话不可达时 fail-closed；
- `auto` 子会话补写 `approval=ask`；
- 客户端在父权限变化时刷新子会话投影并有界重试；
- 插件卸载时清理子代理状态。

## 运行边界

- 这是审批通道，不是新的安全边界；DSH 沙箱仍然是执行层。
- 审批请求只暴露工具名和调用方提供的 reason，不重放工具参数。
- 只覆盖 DSH 进程内的本地子代理；ACP 等外部 provider 有自己的审批系统。
- 全权限子代理没有受限操作需要审批；普通全权限写入不会弹窗。

## 设计目标

1. 保持 DSH 原生沙箱和审批词汇。
2. 永不自动批准，永不静默扩权。
3. 让子代理的权限状态与父会话一致，包括 UI 可见的 preset。
4. 父会话/用户不可用时 fail-closed。
5. 保持小而可审计，不引入另一层权限补丁。

## 许可证

MIT，详见 [LICENSE](./LICENSE)。
