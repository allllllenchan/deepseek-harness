# ai-loop / 20261215-home1 — 附件说明

- **M03 实 commit**：`6fd4a385e3bf33fc88dfa88890486a8d8c125e92`，已在远端分支 `ai-loop/20261215-home1`（base = fork `origin/master` `aa8262ec091698bae9a6b04773a6b5b06ad4aef2`）。
- **S16-F01 patch**：`ai-loop/20261215-home1/S16-F01.patch`，来自 `git -C D:\dev\dsh-023 format-patch -1 fed38490 --stdout` 原文；它基于 dsh 0.2.2-rc.5 的 `9c2670d3bce5275e0d1610272958121af87787bb`。
- **为什么放 patch**：fork master 仍是 0.1.x 结构（`packages/preset/agent-presets`，dsh-doc 在 `.agents/skills/dsh-doc`），没有 0.2.2 的 `packages/preset/agent-preset/skills/dsh-doc/` 路径；直接 cherry-pick `fed38490` 会 modify/delete 冲突。
- **回放方式**：等 fork master 同步到包含 0.2.2（`9c2670d3`）后，在 0.2.2 基线上执行 `git am ai-loop/20261215-home1/S16-F01.patch`（或 `git apply` 后提交）。
- **原 commit**：M03 原 commit `fbe510121078f49562d88f6209b6200ce7a37689`；S16-F01 原 commit `fed384900f566db0cbc17b198fb63633317c4d83`。
- **同步 fork master**：需要 `gh auth refresh -s workflow`（补 workflow scope），然后 `gh repo sync allllllenchan/deepseek-harness --branch master`；或用 GitHub 网页 Sync fork。