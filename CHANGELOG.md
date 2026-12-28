# Changelog

## 0.2.1

- The client refresh no longer goes through `sessions.refreshProjections` (a one-shot loader that returns immediately once the child's projections are `ready`; after the first refresh the child chip froze on its previous value). It now calls the `session.projections` Remote for each open child and seeds the returned baseline into the child's projection store, with bounded retries until the child matches the parent.

## 0.2.0

- Children are pinned to their parent instead of keeping independent permissions: `permission/preset` identity, `sandbox` and `approval` are compared against the preset spec instead of the derived `current()` name.
- Auto children now get the delegated `approval/policy=never` rewritten to `ask`, so Auto review denials reach the approval bridge instead of being final.
- Resumed children re-align to the live parent; child drift is pulled back on the next pass; an unreachable parent fails closed to the tightest available preset.
- The client refreshes child projections through `refreshProjections` after a parent permission change (bounded retries until convergent) instead of calling `resync`.

## 0.1.8

- 兼容 DSH 0.4.0-rc.1：`engines.dsh` 更新为 `^0.4.0-rc.1`。
- 在 0.4.0-rc.1 上核对了插件使用的 approval/agent/permission/session 服务与客户端 sessions API，未发现需要迁移的调用点；本版本只改版本声明与文档。

## 0.1.7

- 父会话权限变化时，已经结束的冷子会话也会写入持久会话日志，不再只在子会话恢复时更新。
- 子会话恢复（resume）不再重新套用父预设，保留用户或父 agent 单独设置的权限；只有新建子会话才继承父预设。
- 客户端改为监听父会话 `permissions` 投影变化，对已打开的子会话触发 `resync`，移除每秒调用 `refreshProjections` 的无效轮询。
- 覆盖 `auto`（自动审查）预设；父会话为等价 auto 的自定义状态时，子会话也归到 auto。

## 0.1.6

- Injected the client `sessions` service before reading session projections.

## 0.1.5

- Fixed the client bundle loader registration so the DSH client can mount the child-projection refresh helper.

## 0.1.4

- Added the client-side child projection refresher so permission chips update without another message.
- Documented the native approval boundary and the `dsh-ops` caveat.

## 0.1.3

- Added the host-side real-time parent preset synchronizer.

## 0.1.2

- Propagated parent permission changes to existing live children.

## 0.1.1

- Inherit the parent's native permission preset instead of only setting approval to `ask`.

## 0.1.0

- Initial parent-mediated approval bridge.
