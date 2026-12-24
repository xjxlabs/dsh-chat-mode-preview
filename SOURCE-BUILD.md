# Windows Web Chat 受限版源码构建指南

目标为本机单用户开发副本。准备 Windows 11 x64、NTFS、PowerShell 7、Git for Windows、Node.js 24.14.1、npm 11.11.0 和 pnpm 11.7.0。使用专用的普通用户环境与较短的空白路径，确保可建立本地目录联接。需要访问 GitHub 和 npm 仓库。构建会下载第三方依赖，执行安装脚本，可能包含原生工具、其他平台或 SDK 的可选包。先检查来源。请勿带入生产密钥、旧配置、历史数据或全局 Node 注入设置。

下列命令在**同一个新 PowerShell 7 窗口**按节执行。任一步出错即停。源码身份由基础提交和差异包 SHA256 共同确定。已有同名文件时请另选空目录。

## 1. 校验发布附件

把指定的差异 ZIP 和 SHA256SUMS.txt 放入空目录并在该目录打开终端。先与 GitHub Release 正文中的 SHA256 比对。自动生成的 Source code 归档不能替代这两个附件。

```powershell
$ErrorActionPreference = 'Stop'
$root = (Get-Location).Path
$zip = 'DSH-Web-Chat-Restricted-0.1.2-rc.1-source-overlay.zip'
$expect = (Get-Content -LiteralPath SHA256SUMS.txt -Raw).Trim()
if ("$((Get-FileHash -LiteralPath $zip -Algorithm SHA256).Hash.ToLowerInvariant())  $zip" -cne $expect) {throw 'Bad ZIP checksum'}
foreach ($path in 'src','preview','base.zip','work','data','store') {
  if (Test-Path -LiteralPath $path) {throw "Use a new directory. Found $path"}
}
[IO.Compression.ZipFile]::ExtractToDirectory("$root\$zip","$root\src")
$m = Get-Content -LiteralPath .\src\SOURCE-MANIFEST.json -Raw | ConvertFrom-Json -AsHashtable
foreach ($key in $m.files.Keys) {
  if ((Get-FileHash -LiteralPath "$root\src\$key").Hash -ne $m.files[$key]) {throw $key}
}
```

## 2. 准备公开基线

[公开预览提交](https://github.com/xjxlabs/dsh-chat-mode-preview/commit/b5058784e3c860f6812aab83286654bec50dcc6a) 的 Git 对象必须在本目录的 preview 子目录中可用。可在此步骤复制一份包含该提交的可信 Git 仓库到 preview，保留 .git 并跳过下面的克隆命令。首次联网获取可执行下列命令。

```powershell
git clone --no-checkout --depth 1 --branch v0.1.0-preview.1 https://github.com/xjxlabs/dsh-chat-mode-preview.git preview
if ($LASTEXITCODE) {throw 'Clone failed'}
```

始终按完整 SHA 导出两个子树。只覆盖新建的 work 目录。Git 归档里的 11 个文档、辅助目录或测试链接按普通目标文本解压，此流程不适用于验证这些链接的测试。

```powershell
$rev = 'b5058784e3c860f6812aab83286654bec50dcc6a'
if ((git -C preview rev-parse "$rev^{commit}") -ne $rev) {throw 'Missing base'}
git -C preview archive --format=zip -o "$root\base.zip" $rev harness plugin
if ($LASTEXITCODE) {throw 'Archive failed'}
if ($m.baseCommit -ne $rev) {throw 'Source mismatch'}
$w = Join-Path $root 'work'
[IO.Compression.ZipFile]::ExtractToDirectory("$root\base.zip",$w)
$count = 0
foreach ($key in $m.files.Keys) {
  if (!$key.StartsWith('overlay/')) {continue}
  $dest = Join-Path $w $key.Substring(8)
  [IO.Directory]::CreateDirectory([IO.Path]::GetDirectoryName($dest)) | Out-Null
  [IO.File]::Copy("$root\src\$key",$dest,$true)
  if ((Get-FileHash -LiteralPath $dest).Hash -ne $m.files[$key]) {throw $key}
  $count++
}
if ($count -ne 123) {throw 'Incomplete overlay'}
```

## 3. 安装锁定依赖并编译

导出目录没有 .git，需显式传入基础提交供客户端构建记录使用。这个值单独不能标识应用过差异的工程。插件必须从 plugin.client.js 重新生成 lib/client.js，勿沿用预览版的旧文件。不要改写锁文件、另行升级依赖或跳过安装脚本。

```powershell
$env:CI = 'true'
$env:DSH_CLIENT_COMMIT_HASH = $rev
$env:DSH_HOME = Join-Path $root 'data'
$env:NODE_PATH = $null
$env:NODE_OPTIONS = $null
Set-Location "$w\harness"
if ((node --version) -ne 'v24.14.1' -or (pnpm.cmd --version) -ne '11.7.0' -or (npm.cmd --version) -ne '11.11.0') {throw 'Check tools'}
pnpm.cmd install --frozen-lockfile --store-dir "$root\store" --package-import-method=copy --reporter=append-only --fetch-retries=1
if ($LASTEXITCODE) {throw 'Harness install failed'}
pnpm.cmd run build
if ($LASTEXITCODE) {throw 'Harness build failed'}
Set-Location "$w\plugin"
npm.cmd ci --no-audit --no-fund
if ($LASTEXITCODE) {throw 'Plugin install failed'}
npm.cmd run build
if ($LASTEXITCODE) {throw 'Plugin build failed'}
node .\scripts\build-client.mjs --check
if ($LASTEXITCODE) {throw 'Plugin check failed'}
foreach ($key in 'harness/pnpm-lock.yaml','plugin/package-lock.json') {
  if ((Get-FileHash -LiteralPath "$w\$key").Hash -ne $m.files["overlay/$key"]) {throw $key}
}
```

构建时可能出现工作区循环依赖、其他平台、SDK 的 dsh 命令链接和前端分块体积警告。这里只验证固定 Web 入口。遇到 spawn EPERM 请检查本地构建环境是否允许子进程。遇到 git rev-parse 错误请检查当前终端的 DSH_CLIENT_COMMIT_HASH。

## 4. 建立本地模块映射

两个包管理器完成安装后执行。固定 web-chat 配置目录不是独立的 pnpm 工程。它需要两个 bundle 直接声明的 @deepseek-ai 模块，还需要 CLI 到插件、插件到搜索工具的映射。下面的命令只向新工程的 node_modules 建立目录联接，核对已有目标。当前基线共 155 项。缺失映射时可能看到 ERR_MODULE_NOT_FOUND 或 dsh-agent-presets 错误。若重装依赖请重新执行本节。

```powershell
Set-Location $w
@'
const fs = require('node:fs'), p = require('node:path')
const cli = 'harness/apps/cli'
const links = new Map()
function link(name, target) {
  const dst = p.resolve(name), src = fs.realpathSync(target)
  if (!src.startsWith(process.cwd() + p.sep)) throw Error('External target ' + src)
  if (links.has(dst) && links.get(dst) !== src) throw Error('Conflict ' + dst)
  links.set(dst, src)
}
link(cli + '/node_modules/dsh-plugin-no-workspace', 'plugin')
link('plugin/node_modules/@deepseek-ai/dsh-tool-web', 'harness/packages/web/tool-web')
for (const bundle of ['base','web-app']) {
  const dir = './harness/packages/bundle/' + bundle
  for (const dep of Object.keys(require(dir + '/package.json').dependencies)) {
    if (dep.startsWith('@deepseek-ai/'))
      link(cli + '/web-chat/node_modules/' + dep, dir + '/node_modules/' + dep)
  }
}
for (const [dst, src] of links) {
  if (!fs.existsSync(dst)) {
    fs.mkdirSync(p.dirname(dst), {recursive:true})
    fs.symlinkSync(src, dst, 'junction')
  }
  if (fs.realpathSync(dst) !== src) throw Error('Wrong target ' + dst)
}
console.log('Verified local links', links.size)
'@ | node -
if ($LASTEXITCODE) {throw 'Mapping failed'}
```

## 5. 运行与退出

继续使用上文设置的独立 DSH_HOME。端口占用时可更换为 1024 至 65535 的空闲端口。仅限本机，不做代理转发。

```powershell
Set-Location $w
.\Start-Web-Chat.cmd --port 3080 --no-open
```

在本机浏览器打开终端给出的完整 127.0.0.1 链接。链接含认证令牌，请勿分享或贴到问题报告。认证后可在 Web 界面配置已授权的模型与搜索服务。按 Ctrl+C 停止，若出现批处理终止提示请选择 Y。批处理可能返回非零值，确认监听端口已关闭后再备份或重启。再次启动时请在同一工作根目录还原相同的 DSH_HOME 绝对路径并从 work 启动。

备份时停服并完整复制 data 目录，保密保存。只支持按原绝对路径恢复，勿跨目录迁移。工作区联接含本机路径，移动后应重新创建独立副本。不要上传 work、data、store、缓存、构建结果或日志。此流程不生成 Windows 安装包，也不覆盖上游所有测试。
