# 发布模型坐标

## 本地开发

本地判分环境面向 Windows x64，构建参考 Node 24.21.0。宿主和客户端分别打包，不包含运行时 npm 依赖或安装脚本。

```sh
npm ci --ignore-scripts
npm run typecheck
npm run build
npm test
```

`node scripts/preview.mjs` 在 `127.0.0.1` 提供合成数据预览。普通构建不启用开发校准启动器；开发校准的短探针、独立精度验证和产品测试分开记录，不能用来替代实际宿主验证。

## 从同一份源码构建

默认运行 `npm run pack:channel`，生成并校验 `dsh-model-coordinates` 包。另一发行渠道可传入 `.local/channels/` 下独立的 JSON 配置：`npm run pack:channel -- .local/channels/<profile>.json`。打包只在临时目录生成文件，不覆盖源码或根目录下的公版 `lib/`。产物写入 `.local/packages/` 下的独立目录；输出路径不等于已发布。

[公版配置](../channels/public.json) 给出字段和格式。`packageName` 同时确定安装包名、Cordis 注册名和客户端 ID；`apiPrefix` 由 Host 和 Client 共用。`dataDirectory`、`dataOwner`、`preferencePrefix` 是独立的兼容参数，不能随包改名而重置。`enginesDsh` 是该包声明的宿主兼容范围。非公版配置不提交到公版源码，也不需配置 registry、账号或凭据即可打包。

非公版配置可选填 `localeTitles`（同时提供 `en` 和 `zh-CN`），覆盖该安装包两种语言的 `meta.title` 与随包 README 的标题。未配置时沿用共享标题。打包会按渠道替换 README 的安装入口、宿主范围和默认数据目录；修改这些段落后，分别打包检查成品。

正式发布从固定、干净的源码提交构建。分别核对渠道包名、源码提交、包版本、宿主范围和 SHA-256；对各自的实包做隔离宿主验收。只在对应仓库和渠道记录发布结果，不把别的渠道的历史分支或旧标签同步进公版。

## GitHub Release

开发期间将用户可感知的新增、变更和修复归入 [CHANGELOG.md](../CHANGELOG.md) 顶部的 `Unreleased`。公开版本只列本次实际交付的内容，正文中的引用用可在 GitHub Release 上独立使用的链接。

1. 定版时将本次条目移到带 UTC 发布日期的新版本小节，保留顶部的 `Unreleased`。更新底部的版本链接，并让 `Unreleased` 从新标签比较到 `HEAD`。
2. 核对小节版本、`package.json`、安装包版本和 Git 标签一致。验证安装包后，将更新日志与对应源码一起提交和打标签。
3. 从已验收的发布标签导出该版本的条目正文，将导出的文件作为 GitHub Release 说明。使用发布包所在的实际路径。

```powershell
# 在已检出的发布标签源码目录执行；$publicTgz 是已验收公版包的实际路径
$version = node -p "require('./package.json').version"
$tag = "v$version"
$notes = New-TemporaryFile
try {
    node scripts/release-notes.mjs $version | Set-Content -LiteralPath $notes.FullName -Encoding utf8
    if ($LASTEXITCODE -ne 0) { throw '更新日志缺少对应版本的有效条目' }
    $asset = Join-Path (Split-Path -Parent $publicTgz) 'dsh-model-coordinates.tgz'
    Copy-Item -LiteralPath $publicTgz -Destination $asset
    gh release create $tag $asset --verify-tag --title "模型坐标 $version" --notes-file $notes.FullName
    if ($LASTEXITCODE -ne 0) { throw 'GitHub Release 发布失败' }
} finally {
    Remove-Item -LiteralPath $notes.FullName
}
```

发布后核对页面正文与该版本的更新日志一致，再验证安装包下载。
