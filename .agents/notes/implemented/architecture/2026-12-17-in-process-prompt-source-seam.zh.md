# Agent Note: 为 Session-lab 消息提供进程内生产者自有 prompt 来源

Status: implemented

[English](2026-12-17-in-process-prompt-source-seam.md) | 中文

## Problem

插件若通过 `SessionController.prompt()` 向 Session 投递 agent 撰写或机制消息，只会产生持久的 `user` 消息：`prompt()` 把 source 固定为 `user` 或 `retry`，并由自身拥有 request id。按 `source.kind === 'user'` 识别人工输入的消费方——聊天 UI、steering 历史、标题选择、列表最近活动时间与后台 job 等待——便把这些投递当成了人类 prompt。插件自有的 source kind 不能声明在宿主的 `MessageSourceMap` 中，因为它们属于另一个仓库，可能在宿主发布之后才安装。

## Decision

`SessionController.promptWithSource(request, source: unknown, signal)` 与 `prompt()` 共用 inbox、认领与回合归属，但接收生产者自有的持久 source。它是不带 `@Remote` 的进程内方法，API Gateway 永远不会暴露它。校验按顺序执行：取消、非空 content、与 `prompt()` 相同的非空白文本或附件检查、然后是 source 检查。空 content 被拒绝，因为空 prompt 的续跑路径仍专属于 `retry`。source 必须是非数组对象，`kind` 为非空字符串，且不得是 `user`、`retry`、`plugin` 或以 `plugin:` 开头。Host 把 `request.requestId` 写入 `source.rpcId`，并丢弃调用方自带的 `rpcId` 与 `principal`；其他生产者字段全部保留。请求身份仍由调用方铸造；宿主不另铸新 id。

插件 kind 刻意不并入宿主 `MessageSourceMap`：宿主针对自己发布的 kind 编译，仓外生产者不得改变宿主的类型并集。该方法改为在运行时校验传入值，并对生成的持久对象只做一次 `MessageSource` 断言。核心读取方按已知 kind 分支、对未知 kind 落空，因此未声明的 kind 对每个消费方仍可读。`hasPromptRequest` 与队列移除接受任意字符串 `source.rpcId` 而非固定 kind 表，让稳定 requestId 的重试保持幂等，并让生产者自有消息的上传绑定在移除时退还；sweep 按 prompt 锚定配对回执也依赖同一个 rpcId。

`session-title` 保留一个小的 `TITLE_MESSAGE_SOURCE_KINDS` 集合，包含 `user` 与 `session-lab-message`；`session-lab-notice` 与未知 kind 不在其中。该集合是宿主拥有的「哪些 kind 可提供标题」白名单，而不是所有生产者 kind 的声明，因此新的消息生产者不会悄然成为标题来源。`titleInput` 递增其 state version，按旧 kind 规则折叠出的缓存标题输入会被丢弃并重折。

聊天客户端不需要特例：source kind 不是 `user` 的 `user/message` 归类为 context，并把生产者 kind 显示为标签；它从不派发 `conversation.chat.user.before`，也不会成为用户或 steering 行。该行为依赖[生产者归属消息源](2026-09-09-producer-owned-message-sources.zh.md)约定。

## Alternatives considered

**在宿主 `MessageSourceMap` 中声明插件 kind。** 这会让宿主发布与另一个仓库的插件耦合，并使未安装生产者的 kind 进入宿主类型面。运行时校验加一次有注释的断言让宿主并集保持封闭、生产者保持独立；未知 kind 本来就能在日志中存活。

**复用 `prompt()` 并在 `SessionPromptRequest` 上接受可选 source 字段。** Remote 请求是线上输入，浏览器调用方届时可以冒充生产者身份；把 source 留在非 Remote 方法中让浏览器 prompt 路径固定为 `user`/`retry`，也避免改动公开请求类型。

**在每个消费方按 source kind 分别保留例外。** 逐消费方白名单会让新的消息生产者在一处产生人类行或标题文本，而在另一处被忽略。单一 prompt 接缝处的准入与标题白名单是拥有该决定的两个位置。

## Consequences

Session-lab 投递记录自己的持久 source kind，`source.rpcId` 携带调用方请求 id 以支持重试去重与回执配对。既有 `user` prompt 不变。未知生产者 kind 仍可读，但不提供标题，在客户端也不像人类 prompt。需要新标题来源的生产者必须加入 `TITLE_MESSAGE_SOURCE_KINDS`；只新增投递 kind 不会自动获得标题资格。
