# DSH Chat Mode · Windows Web Chat 受限版社区源码预览（基于 DSH 0.1.2-rc.1）

本次提供 Windows 11 x64 本机单用户 Web Chat 的源码差异，供开发者自行构建。项目基于 DeepSeek Harness 0.1.2-rc.1 与 dsh-plugin-no-workspace 1.0.1，由社区独立修改。**非 DSH 官方稳定版，非完整 Chat/Coding 版本。** 不提供 Windows 安装包、Node 运行时、预编译依赖或服务密钥。

### 下载与核验

请从本页 **Assets** 下载 `DSH-Web-Chat-Restricted-0.1.2-rc.1-source-overlay.zip` 和 `SHA256SUMS.txt`。使用这两个指定附件完成校验。构建说明 `SOURCE-BUILD.md` 也可单独下载，内容与差异包内一致。GitHub 自动生成的 Source code 归档不能代替指定附件。

```text
2c54c81dcdb184ea9a2645f95e78b3b443a29aa96b9e0e01ae86164dd6b70aa3  DSH-Web-Chat-Restricted-0.1.2-rc.1-source-overlay.zip
```

在下载目录执行 `Get-FileHash .\DSH-Web-Chat-Restricted-0.1.2-rc.1-source-overlay.zip -Algorithm SHA256`，核对上面的摘要后解压。先阅读 `SOURCE-RELEASE.md` 和 `SOURCE-BUILD.md`。每个源码文件的 SHA256 见 `SOURCE-MANIFEST.json`。

### 构建与使用

本差异包依赖公开预览基础提交 `b5058784e3c860f6812aab83286654bec50dcc6a`。

1. 准备 PowerShell 7、Git for Windows、Node.js 24.14.1、npm 11.11.0 与 pnpm 11.7.0。使用[指定公开预览提交](https://github.com/xjxlabs/dsh-chat-mode-preview/commit/b5058784e3c860f6812aab83286654bec50dcc6a) 的 harness 与 plugin 两个子树。旧版 README 和启动脚本仅对应原预览。
2. 按构建指南覆盖 123 个文件，设置基础提交变量，分别执行冻结锁文件安装、编译和插件检查，建立本地目录联接。依赖由构建者从上游自行获取，需要联网。不要直接运行旧预览的插件产物。
3. 使用独立数据目录运行 `Start-Web-Chat.cmd --port 3080 --no-open`，在本机浏览器打开终端显示的认证链接。请勿分享链接或令牌。

### 支持范围与限制

- 固定入口支持认证、Chat、模型配置、可信 web_search、取消和原路径会话恢复。使用真实模型及搜索需自行取得服务授权。
- 仅限本机。固定入口不开放 Coding、shell、SDK、子代理、原生打开器或自定义启动配置。工程仍含通用模块，其他入口及自行修改后的运行环境不在验证范围。
- 停服后备份完整数据目录，只支持恢复到原 DSH_HOME 绝对路径。不支持跨路径迁移。完整 Coding、SDK 初始化兼容和其他平台安全移植不在本次范围。
- 已验证源码还原、按锁安装、构建、本机启动、认证和会话列表读取。没有对自行构建的版本重新执行完整外部服务验收，也不承诺复现任何二进制安装包。
- 请保留 Harness、no-workspace、Cordis Loader 的 MIT 许可及版权声明。来源、品牌规范和第三方说明见包内文档。构建依赖各自适用原许可，另行分发构建结果需单独审查。
