# DSH Chat Mode · Windows Web Chat 受限版社区源码差异包

基于 DeepSeek Harness 0.1.2-rc.1 与 dsh-plugin-no-workspace 1.0.1 的社区修改。非 DSH 官方稳定版，非完整 Chat/Coding 版本。此包仅提供源码差异和构建说明，无独立可执行程序、安装包、预编译依赖或服务授权。

## 使用范围

面向 Windows 11 x64 本机单用户。固定 Web 入口支持浏览器认证、Chat、模型配置、可信 web_search、取消和原路径会话恢复。模型和搜索由用户自行配置并取得授权，向外部服务发送内容前请核对服务条款和隐私设置。

固定启动器仅接受端口、禁止自动打开浏览器及帮助选项。Coding、shell、SDK、子代理、原生打开器、自定义 profile、启动补丁及外部插件不在交付范围。通用工程仍含其他能力的模块、测试与依赖声明。该范围只适用于未改动的固定入口。本机有写权限的使用者可以修改源文件，切勿将开发工程用作多用户安全边界或公网服务。

## 获取与构建

请先阅读 [构建指南](SOURCE-BUILD.md)。使用[公开预览提交](https://github.com/xjxlabs/dsh-chat-mode-preview/tree/b5058784e3c860f6812aab83286654bec50dcc6a) 中的 harness 和 plugin，覆盖 overlay 内的 123 个文件，按锁文件安装并构建两部分，建立工作区映射，最后运行 Start-Web-Chat.cmd。旧预览根目录的说明、启动器、验收记录和功能描述仅适用于旧版。以本包的 SOURCE-MANIFEST.json 与外部 SHA256 为准。

## 已知限制

- 对源码的验证覆盖还原、按锁安装、编译、本机启动、拒绝无效认证、已认证页面与会话列表读取。未重复真实模型、搜索或完整端到端验收。无需用真实密钥进行构建。
- 仅支持停服后完整备份并恢复到相同的 DSH_HOME 绝对路径。跨路径迁移、完整 Coding、SDK 初始化兼容性及其他平台的安全移植均不在本版范围。
- 不保证历史测试夹具完备或生成与本地验收包逐字节一致的产物。请勿将旧安装包验收结果套用于自行构建的工程。

## 许可与来源

保留原 MIT 许可与版权声明，详见 [Harness · DeepSeek](overlay/harness/LICENSE)、[no-workspace · SpookySandwich](overlay/plugin/LICENSE)、[Cordis Loader · Shigma](overlay/harness/vendor/loader/LICENSE)。同时保留基础树中的其他许可。[第三方声明](overlay/harness/THIRD_PARTY_NOTICES.md)、[内置源码来源](overlay/harness/vendor/README.md) 和 [品牌规范](overlay/harness/BRAND_GUIDELINES.zh.md) 随附。上游文档中的相对链接可能需要在合并后的工程中打开。

锁文件和第三方声明描述工程依赖，不代表对应软件已打包或授予再分发权。第三方依赖由构建者自行获取并适用各自条款。如果另行分发构建产物，需独立核查相应义务。
