# Agent Note: In-process producer-owned prompt source for Session-lab messages

Status: implemented

English | [中文](2026-12-17-in-process-prompt-source-seam.zh.md)

## Problem

A plugin that delivers agent-authored or mechanism messages into a Session through `SessionController.prompt()` produces durable `user` messages: `prompt()` fixes the source to `user` or `retry` and owns the request id. Consumers that identify human input by `source.kind === 'user'` — the chat UI, steering history, title selection, list recency, and background-job waits — then treat those deliveries as human prompts. The plugin's own source kinds cannot be declared in the host's `MessageSourceMap` because they belong to a separate repository that may be installed after the host ships.

## Decision

`SessionController.promptWithSource(request, source: unknown, signal)` admits a prompt through the same inbox, claim, and turn ownership as `prompt()` while taking a producer-owned durable source. It is an in-process method without `@Remote`, so the API Gateway never exposes it. Validation runs in order: cancellation, non-empty content, the same non-whitespace or attachment check as `prompt()`, then the source check. Empty content is refused because the empty-prompt continuation path remains reserved for `retry`. The source must be a non-array object with a non-empty string `kind` that is not `user`, `retry`, `plugin`, or `plugin:`-prefixed. The host writes `request.requestId` into `source.rpcId` and drops any caller-supplied `rpcId` and `principal`; every other producer field is retained. Request identity stays caller-minted; the host does not allocate a new id.

The plugin kind is deliberately not merged into the host `MessageSourceMap`: the host compiles against the kinds it ships, and an out-of-repo producer must not change the host's type union. The method validates the incoming value at runtime instead and performs exactly one `MessageSource` assertion on the resulting durable object. Core readers switch on known kinds and fall through unknown ones, so an undeclared kind remains readable by every consumer. `hasPromptRequest` and queue removal accept any string `source.rpcId` rather than a fixed kind list, keeping stable-requestId retries idempotent and upload bindings retired for producer-owned messages; the sweep's prompt-anchored receipt matching depends on that same rpcId.

`session-title` keeps a small `TITLE_MESSAGE_SOURCE_KINDS` set containing `user` and `session-lab-message`; `session-lab-notice` and unknown kinds stay out. The set is a host-owned allowlist of kinds that may supply a title, not a declaration of every producer kind, so a new messaging producer cannot silently become a title source. `titleInput` increments its state version so cached title inputs folded under the old kind rule are discarded and refolded.

The chat client needs no special case: a `user/message` whose source kind is not `user` classifies as context and renders the producer kind as its label; it never dispatches `conversation.chat.user.before` or becomes a user or steering row. The behaviour relies on the [producer-owned message sources](2026-09-09-producer-owned-message-sources.md) convention.

## Alternatives considered

**Declare the plugin kinds in the host `MessageSourceMap`.** That couples the host release to a plugin in another repository and makes an uninstalled producer's kind part of the host type surface. Runtime validation plus one documented assertion keeps the host union closed and the producer independent; unknown kinds already survive the log.

**Reuse `prompt()` and accept an optional source field on `SessionPromptRequest`.** The Remote request is wire input, so a browser caller could then claim a producer identity; keeping the source in a non-Remote method leaves the browser prompt path fixed to `user`/`retry`. It also avoids changing the public request type.

**Key reservations by source kind in each consumer instead of one admission check.** Per-consumer allowlists let a new message producer create human rows or title text in one place while another place ignores it. Admission at the single prompt seam and the title allowlist are the two places that own the decision.

## Consequences

A Session-lab delivery records its own durable source kind, and `source.rpcId` carries the caller's request id for retry deduplication and receipt pairing. Existing `user` prompts are unchanged. Unknown producer kinds remain readable but do not supply titles and do not look like human prompts in the client. A producer that needs a new title source must be added to `TITLE_MESSAGE_SOURCE_KINDS`; adding a messaging kind alone does not do so.
