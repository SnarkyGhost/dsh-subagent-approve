# dsh-subagent-approve

[中文](./README.md) | **English**

**Parent-mediated approval for local DSH subagents.**

DSH doesn't give a spawned subagent an interactive approval channel. A child is created with a fixed permission scope and its approval policy is pinned to `never`; a tool that needs approval fails closed instead of asking the person who started the work. `dsh-subagent-approve` restores that missing control plane without weakening the sandbox:

```text
child tool request
  -> DSH approval/request
  -> root session user question
  -> allow once / allow this tool for this session / reject
  -> DSH executes or fails closed
```

It is not a sandbox replacement and it does not auto-approve anything.

## Why it exists

Subagents are useful precisely when they can do real work. The default fail-closed policy is safe, but it makes a delegated worker unable to surface a permission decision to the person who owns the task. This plugin adds only the missing decision path:

- the subagent keeps its own DSH sandbox;
- the user sees the child's request through the root conversation;
- the user can decide once, remember the same child/tool for the current root session, or reject;
- a missing parent, missing UI, timeout, abort, or malformed answer becomes a rejection.

## What it changes

| Layer | Behavior |
|---|---|
| Permission preset | The child inherits the parent's native preset: `read-only`, `workspace-write`, `danger-full-access`, or `auto`. A parent in `custom` is normalized to the nearest native preset, so the child does not remain `custom`. |
| Approval policy | Confined children (`read-only`, `workspace-write`) and `auto` children get `ask`. A full-access child keeps `never` because there is no confined boundary to approve. An `auto` child must have its delegated `approval/policy=never` rewritten to `ask`, otherwise Auto review denials are final and the bridge never hears them. |
| Live parent changes | A parent permission change is propagated through `session/event` to existing children and their descendants; a child that drifts from its parent is pulled back, and a resumed child re-aligns to the parent too. |
| UI freshness | The client watches the parent `permissions` projection; on change it re-reads each open child's projections through the `session.projections` Remote and seeds the child's projection store, with bounded retries until the child matches the parent. |
| Approval transport | Child `approval/request` is answered through the root session's `ctx.userQuestions.ask`. |
| Missing/aborted UI | Rejects; never converts an unavailable answer into access. |

The plugin deliberately does **not** patch `dsh-subagent` source code and does not modify DSH's sandbox implementation.

## Permission model

### Preset inheritance

The child gets the same native preset as its parent:

```text
read-only          -> read-only
workspace-write    -> workspace-write
danger-full-access -> danger-full-access
auto               -> auto
```

If the parent's effective state is `custom`, the plugin maps the underlying sandbox mode to the closest native preset and asks the permission-preset service to write that preset into the child. This is what removes the confusing `Custom` label from child sessions.

`auto` is inherited as a whole preset too: a parent on `auto`, or on a custom state equivalent to `auto` (`danger-full-access` + `ask`), gives the child `auto`, so Auto review stays active.

When the parent permission changes, both running and finished children are synchronized; finished children are written through their persisted session log instead of waiting for a resume.

A child keeps no independent permission: it is pinned to its parent's current state, with the `permission/preset` identity, `sandbox` and `approval` all aligned (the derived `current()` name alone is not enough — official DSH reports `auto` + `never` as `auto`). A child rewritten from elsewhere (the child agent itself, an old entry point, an old log on resume) is pulled back on the next pass; a resumed child re-aligns to its parent too; an unreachable parent tightens the child to the tightest available preset (`read-only` first) instead of letting it widen.

### Approval bridge

Only operations that actually raise DSH's native `approval/request` are bridged. This is a deliberate boundary:

- native `pwsh`, `bash`, CUA, and other DSH tools that request escalation can be approved;
- a tool with its own private sandbox that returns a hard denial without calling `approval/request` cannot be approved by this plugin.

`dsh-ops` is one example of the latter. If `ops_bash` is the active shell, test the bridge with a native DSH shell, not with `ops_bash`.

### Session grant

The three answers are:

- **Allow once**: one `allowed-once` outcome for the current request;
- **Allow this session**: the same root session + child + tool can proceed without another question while that root session remains live;
- **Reject**: a final rejection.

The grant is keyed by root session, child session, and tool name. It is cleared when the root or child is disposed or the plugin unloads.

## Install

Requirements: DSH `0.4.0-rc.1`, or a later release that still provides the `dsh-subagent`, `dsh-user-approval`, `dsh-permission-presets`, `dsh-user-questions`, and session-event services. Use 0.1.7 for DSH 0.3.x.

```powershell
# Download the release tarball, then install it into a profile:
dsh plugin --profile desktop add .\dsh-subagent-approve-0.2.1.tgz
```

Then refresh the DSH client page. A normal plugin update does not require a full desktop restart; the host plugin is hot-reloadable and the client refresh is a page refresh. A restart is only needed when the client bundle itself was not picked up.

## Verify

```powershell
cd dsh-subagent-approve
npm test
```

The test suite covers:

- preset/approval policy decisions;
- fail-closed answers and malformed answers;
- session grants and rejection;
- live and cold parent-preset propagation;
- resumed children re-align to the parent; drifting children are pulled back; an orphaned child fails closed;
- `auto` children get `approval=ask`;
- the client refreshes child projections after a parent permission change, with bounded retries;
- child cleanup on unload.

## Operational notes

- This is an authorization bridge, not a security boundary. The DSH sandbox remains the enforcement layer.
- Approval requests intentionally expose the tool name and the caller-provided reason; they do not replay tool arguments.
- The bridge only covers local in-process DSH subagents. External providers such as ACP own their own approval systems.
- A full-access child has no confined operation to approve; do not expect a popup for ordinary full-access writes.

## Design goals

1. Keep DSH's native sandbox and approval vocabulary.
2. Never auto-approve, never widen a scope silently.
3. Make the child's permission state match the parent's, including UI-visible presets.
4. Fail closed when the user or parent is unavailable.
5. Stay a small, auditable plugin rather than another permission patch layer.

## License

MIT. See [LICENSE](./LICENSE).
