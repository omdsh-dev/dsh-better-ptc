<p align="center">
  <picture>
    <source media="(prefers-color-scheme: dark)" srcset="https://raw.githubusercontent.com/omdsh-dev/dsh-better-ptc/main/docs/assets/hero-dark.svg">
    <img src="https://raw.githubusercontent.com/omdsh-dev/dsh-better-ptc/main/docs/assets/hero-light.svg" width="100%" alt="dsh-better-ptc — 让 PTC 脚本等子代理、等人工时不再超时挂掉">
  </picture>
</p>

<h1 align="center">dsh-better-ptc</h1>

<p align="center">
  <strong>精准暂停 PTC <code>run_code</code> 阻塞等待计时，让脚本等人工、等子代理、等审批不再误超时。</strong>
</p>

<p align="center">
  <a href="https://www.npmjs.com/package/dsh-better-ptc"><img src="https://img.shields.io/npm/v/dsh-better-ptc.svg" alt="npm 版本"></a>
  <a href="LICENSE"><img alt="Apache-2.0" src="https://img.shields.io/github/license/omdsh-dev/dsh-better-ptc?color=blue"></a>
  <a href="package.json"><img alt="DSH 0.3.x" src="https://img.shields.io/badge/DSH-0.3.x-0E7490"></a>
  <a href="https://github.com/omdsh-dev/dsh-better-dsh"><img alt="Part of Better DSH" src="https://img.shields.io/badge/part%20of-dsh--better--dsh-246FA3"></a>
</p>

<p align="center">
  <a href="#快速开始">快速开始</a> · <a href="#工作机制">工作机制</a> · <a href="#关键接口与安全边界">接口与边界</a> · <a href="#许可">许可</a>
</p>

> [!TIP]
> 本插件是 **[Better DSH](https://github.com/omdsh-dev/dsh-better-dsh)（`dsh-better-dsh`）** 套件的共享底层服务。支持单独安装（也会随 `dsh-better-ask-user` / `@oh-my-dsh/dsh-better-subagent` 自动装入），**推荐安装完整 Better DSH 套件**（请勿同时显式安装本插件与 `dsh-better-dsh`）。

## 快速开始

```sh
# 推荐：安装 Better DSH 全家桶（已包含本插件）
dsh plugin --profile <profile> add dsh-better-dsh
# 或仅单独安装（为 exit_plan_mode 开启 PTC 计时豁免）
dsh plugin --profile <profile> add dsh-better-ptc
```

安装或升级后请**重启对应 profile**；本插件零配置、无多余设置页，开箱即生效。

## 工作机制

进入已注册的阻塞等待工具时冻结 `run_code` 计时器，工具返回后用剩余预算恢复计时，避免长等待耗尽脚本时限。

<p align="center">
  <picture>
    <source media="(prefers-color-scheme: dark)" srcset="https://raw.githubusercontent.com/omdsh-dev/dsh-better-ptc/main/docs/assets/exemption-dark.svg">
    <img src="https://raw.githubusercontent.com/omdsh-dev/dsh-better-ptc/main/docs/assets/exemption-light.svg" width="100%" alt="安装 dsh-better-ptc 前后的 PTC 超时计时对比">
  </picture>
</p>

| 豁免工具 | 注册来源 | 解决的场景 |
| --- | --- | --- |
| `exit_plan_mode` | 本插件默认注册 | 确保计划审批无限期等待人工拍板，不被脚本时限强杀 |
| `ask_user_question` | [dsh-better-ask-user](https://github.com/omdsh-dev/dsh-better-ask-user) | 在 `run_code` 中向用户提问时冻结计时，从容作答 |
| `wait_agent` | [@oh-my-dsh/dsh-better-subagent](https://github.com/omdsh-dev/dsh-better-subagent) | 在 `run_code` 中并发调度并等待子代理完成长任务 |

## 关键接口与安全边界

| 项目 | 行为保证 |
| --- | --- |
| **共享单例 API** | 通过 `ctx.betterPtc.register(toolName)` 复用同一宿主服务，绝不重复包装运行时 |
| **普通工具预算不变** | 未注册的嵌套工具（读文件、命令、网络等）照常消耗 `run_code` 预算，死循环仍按原时限超时 |
| **取消与无痕卸载** | 外部取消信号、会话中断或插件卸载均立即中止运行并无痕恢复原始方法 |

<details>
<summary><strong>开发与测试</strong></summary>

```sh
npm install && npm run typecheck && npm test   # pretest 自动构建宿主 ESM 与类型声明
```
</details>

## 许可

[Apache License 2.0](LICENSE)。
