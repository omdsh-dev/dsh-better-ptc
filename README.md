<p align="center">
  <picture>
    <source media="(prefers-color-scheme: dark)" srcset="https://raw.githubusercontent.com/omdsh-dev/dsh-better-ptc/main/docs/assets/hero-dark.svg">
    <img src="https://raw.githubusercontent.com/omdsh-dev/dsh-better-ptc/main/docs/assets/hero-light.svg" width="100%" alt="dsh-better-ptc — 让 PTC 脚本等子代理、等人工时不再超时挂掉">
  </picture>
</p>

<h1 align="center">dsh-better-ptc</h1>

<p align="center">
  <strong>让 PTC 脚本在等待人类回复、等待子代理或等待审批时，不再白白耗光 <code>run_code</code> 超时预算。</strong><br>
  一个零配置、共享单例的 PTC 耗时豁免服务，由 <code>dsh-better-ask-user</code> 与 <code>dsh-better-subagent</code> 共同复用。
</p>

<p align="center">
  <a href="https://www.npmjs.com/package/dsh-better-ptc"><img src="https://img.shields.io/npm/v/dsh-better-ptc.svg" alt="npm 版本"></a>
  <a href="LICENSE"><img alt="Apache-2.0" src="https://img.shields.io/github/license/omdsh-dev/dsh-better-ptc?color=blue"></a>
  <a href="package.json"><img alt="DSH 0.3.0-rc.1" src="https://img.shields.io/badge/DSH-0.3.0--rc.1-0E7490"></a>
  <a href="https://github.com/omdsh-dev/dsh-better-dsh"><img alt="Part of Better DSH" src="https://img.shields.io/badge/part%20of-dsh--better--dsh-246FA3"></a>
</p>

<p align="center">
  <a href="#它解决了什么问题">痛点对比</a> ·
  <a href="#核心机制与覆盖范围">覆盖范围</a> ·
  <a href="#快速开始">快速开始</a> ·
  <a href="#安全边界">安全边界</a> ·
  <a href="#开发">开发</a>
</p>

---

## 它解决了什么问题

在 DSH 的 **PTC（Programmatic Tool Calling）模式** 里，`run_code` 会给整段脚本设置一个总耗时上限。但只要脚本里调用了**需要阻塞等待**的工具——比如等子代理跑完测试（`wait_agent`）、等你回答问题（`ask_user_question`）或等你批准计划（`exit_plan_mode`）——等待时间会被原封不动地算进 `run_code` 的耗时，脚本常常还没等到结果就被超时强杀。

**`dsh-better-ptc` 把这部分“纯等待时间”从计时器里精准暂停出来**：

<p align="center">
  <picture>
    <source media="(prefers-color-scheme: dark)" srcset="https://raw.githubusercontent.com/omdsh-dev/dsh-better-ptc/main/docs/assets/exemption-dark.svg">
    <img src="https://raw.githubusercontent.com/omdsh-dev/dsh-better-ptc/main/docs/assets/exemption-light.svg" width="100%" alt="安装 dsh-better-ptc 前后的 PTC 超时计时对比">
  </picture>
</p>

## 核心机制与覆盖范围

- **精准冻结计时**：进入已注册的阻塞工具时暂停 `run_code` 计时器；工具返回后立即用剩余预算恢复计时。
- **开箱覆盖三类等待场景**：
  - `exit_plan_mode`：由本插件自身默认注册，确保计划审批无限期等待人工拍板；
  - `ask_user_question`：安装 [dsh-better-ask-user](https://github.com/omdsh-dev/dsh-better-ask-user) 时自动注册；
  - `wait_agent`：安装 [@oh-my-dsh/dsh-better-subagent](https://github.com/omdsh-dev/dsh-better-subagent) 时自动注册。
- **零配置单例共享**：没有多余设置页；多个插件共用同一个宿主服务实例（`ctx.betterPtc.register(toolName)`），绝不重复包装运行时，卸载时无痕恢复原始方法。

## 快速开始

验收基线为 **DSH `0.3.0-rc.1`**。当你安装 `dsh-better-dsh`、`dsh-better-ask-user` 或 `@oh-my-dsh/dsh-better-subagent` 时，本插件会自动作为依赖一起装入；若你只想单独为 `exit_plan_mode` 开启 PTC 豁免，也可以直接安装：

```sh
# 单独安装本插件
dsh plugin --profile <profile> add dsh-better-ptc

# 或安装 Better DSH 全家桶（已包含本插件）
dsh plugin --profile <profile> add dsh-better-dsh
```

> 安装或升级后请**重启对应 profile**；不要同时显式添加本插件与 `dsh-better-dsh`。

## 安全边界

- **不放松普通工具预算**：未注册的普通嵌套工具（读文件、执行命令、网络请求等）依然照常消耗 `run_code` 预算，死循环或卡死脚本仍会按原时限超时。
- **取消与中断始终有效**：外部取消信号、会话中断或插件卸载都会立刻中止正在运行的程序，不会造成泄漏。

## 开发

```sh
npm test        # 单元测试
npm run smoke   # 运行时冒烟（如环境提供真实宿主）
```

实现与测试说明见 [docs/DEVELOPMENT.md](docs/DEVELOPMENT.md)。

## 许可

[Apache License 2.0](LICENSE)。
