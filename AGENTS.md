# AGENTS.md — dsh-better-ptc

单例 PTC deadline 豁免服务（无浏览器半边、无设置页）。版本与依赖以 `package.json` 为准。

## 常用命令

- `pnpm typecheck` — TypeScript 检查
- `pnpm build` — 构建 `lib/`
- `pnpm test` — 构建并运行单测（含真实 Node worker 回归）

## 规则

- **单例与契约**：保持稳定行单例与 `ctx.betterPtc.register(...)` 契约，保留宿主 `run(spec)` 与 numeric/null timeout 语义，不叠加额外包装层。
- **默认豁免**：服务默认注册 `exit_plan_mode`，不设超时、不自动批准，且不受普通问题默认超时影响。
- **发版顺序**：作为底层依赖，发版必须先于依赖它的子包（`ask-user`、`subagent`）及主仓。
- **产物与许可**：不提交 `lib/`；保留 `LICENSE`。

## 文档目录

- [README.md](README.md) — 服务契约与使用说明
- 主仓共享规范：`docs/RELEASE.md`（多仓发版顺序与验证）
