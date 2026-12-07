# Baton

Baton 是一个面向 Windows 的多 Agent 编排工具。它在本地调用 Claude Code、Codex 和 Gemini CLI，让不同角色在同一个代码项目中交接任务、审查改动并汇总结果。

- 在团队画布上配置成员、模型、任务入口和交接关系。
- 在 Git 工作树中运行任务，检查文件改动范围，经确认后合并成果。
- 在会话和时间线中查看运行进度、工具调用、交接和结果。

Claude Code 和 Codex 已通过真实 CLI 联调。Gemini 已通过协议和桌面端测试，三家 CLI 的真实账号联跑仍待验证。

## 从源码运行

准备 Git、Node.js 24、pnpm 12，以及 [Tauri 的 Windows 开发环境](https://v2.tauri.app/start/prerequisites/#windows)，包括 Rust MSVC 工具链、Visual Studio C++ 生成工具和 WebView2。

```powershell
git clone https://github.com/fightingZane/baton.git
cd baton
pnpm install --frozen-lockfile
pnpm tauri dev
```

可以先在应用里打开示例项目，体验会话、团队画布和时间线。运行真实任务时，在本机安装并登录所用的 CLI，并在 Baton 中打开一个已有 Git 提交的目录。配置团队和交接关系后，从会话页提交任务。

## 测试与打包

```powershell
pnpm test
pnpm build
cargo test --locked --manifest-path src-tauri/Cargo.toml
pnpm tauri build
```

Windows NSIS 安装包会生成在 `src-tauri/target/release/bundle/nsis/`。项目实现和阶段验收见 [决策记录](docs/decisions.md)。

## 许可证

[MIT](LICENSE)
