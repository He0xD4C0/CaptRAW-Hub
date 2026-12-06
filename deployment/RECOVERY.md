# 无 GUI 时的整栈恢复

此入口供宿主机损坏或应用无法启动时使用，不依赖 Misskey 登录、备份管理数据库或 Docker socket。日常备份、校验和演练仍通过 `/admin/backups` 或 `backup/backup-db.mjs`。恢复可先使用独立保管的官方 restic0.19.1 Windows 二进制，不依赖加密仓库中的 manager 镜像。提取镜像后再使用归档镜像中的 rclone、pg_restore 和 redis-check-rdb。必须在另一台设备或独立凭据保管库保留 restic 可执行文件、官方校验清单及仓库密码；不要只放在这台宿主机或该加密仓库里。

## 恢复前

1. 若生产仍有新增写入，先 `node scripts/stack.mjs production stop`，保存当前 Compose、配置、files、Redis 状态及一个新的数据库检查点。当前状态不能被旧备份覆盖。旧SQL服务已经退役；管理服务可用时执行 `$env:BACKUP_ENV='production'; node backup/backup-db.mjs --once`，确认 history 中本地快照 ID 后再继续。
2. 整机损坏时从独立凭据保管库取得仓库地址、加密密码和桶凭据。加密密码不能只保存在它加密的仓库内。先核对备份清单的环境是 production，选择完整快照，不用 `latest` 跨环境猜测。
3. 在 `C:\Service\CaptRAW\rehearsal\operator-recovery\<UUID>` 建立新的空目录。以下示例的 `$restoreRoot`、`$repository`、`$passwordFile`、`$toolImage` 都必须是操作者核对后的绝对路径或固定镜像 ID。不要把输出目录指向 production、旧数据或原仓库。

## 独立恢复工具包（Windows amd64）

本机公开工具包位于 `C:\Service\CaptRAW\backup\data\bootstrap\restic-0.19.1`。将此目录单独复制到另一设备或独立保管库；宿主机上的这份副本不能独自承担灾难恢复。仓库密码、S3 凭据应放在独立的私密保管项中，**不要写入这个工具包目录**。提取仓库需要的程序不能只放在该加密仓库内部。

官方来源固定为 [restic v0.19.1 release](https://github.com/restic/restic/releases/tag/v0.19.1)：

- [Windows amd64 ZIP](https://github.com/restic/restic/releases/download/v0.19.1/restic_0.19.1_windows_amd64.zip)
- [SHA256SUMS](https://github.com/restic/restic/releases/download/v0.19.1/SHA256SUMS) 与 [SHA256SUMS.asc](https://github.com/restic/restic/releases/download/v0.19.1/SHA256SUMS.asc)
- [官方签名公钥](https://restic.net/gpg-key-alex.asc)；可信指纹依据 [restic 官方安装说明](https://restic.readthedocs.io/en/stable/020_installation.html#stable-releases)，完整指纹为 `CF8F18F2844575973F79D4E191A6868BD3F7A907`。

ZIP 的 SHA256 必须为 `da948ad707ed690426473aaba2046cd61f8f90f6f0e7dab6be0d5796531de67d`。2026-10-24 已在独立 GNUPGHOME 中导入公钥、核对完整指纹，并得到该指纹对 SHA256SUMS 的 `VALIDSIG`；实际 ZIP 与已签名清单的哈希一致。`manifest.json` 保存来源、大小、文件哈希及验证结果，`gpg-verification.json` 保存验签诊断；未使用用户原有 keyring，也未执行下载的程序。后续复制或取回工具包时仍需重新核对 ZIP 哈希和签名。

在冷机上先取回工具包并完成核对，然后用 Windows 自带解压能力提取程序（以下仅是人工恢复命令，不会由部署自动运行）：

```powershell
$bootstrap = 'C:\Service\CaptRAW\backup\data\bootstrap\restic-0.19.1'
$zip = Join-Path $bootstrap 'restic_0.19.1_windows_amd64.zip'
$expected = 'da948ad707ed690426473aaba2046cd61f8f90f6f0e7dab6be0d5796531de67d'
if ((Get-FileHash -LiteralPath $zip -Algorithm SHA256).Hash -ne $expected) { throw 'restic ZIP checksum mismatch' }
# bin 使用尚未存在的新目录；不要覆盖已有工具。
Expand-Archive -LiteralPath $zip -DestinationPath (Join-Path $bootstrap 'bin')
$resticExe = Join-Path $bootstrap 'bin\restic_0.19.1_windows_amd64.exe'
```

取回的工具包不需要 manager 镜像、manager.sqlite、应用登录或仓库内的源码。下一节使用 `$resticExe` 提取归档，再按 release.json 导入同版容器镜像。

## 不依赖管理服务提取快照

冷机尚未导入工具镜像时，先使用独立保管并核对官方SHA256的 `$resticExe`：设置 `$env:RESTIC_REPOSITORY=$repository` 与 `$env:RESTIC_PASSWORD_FILE=$passwordFile`，执行 `& $resticExe --no-lock snapshots --json`，再执行 `& $resticExe --no-lock restore $snapshotId --target $restoreRoot --verify`。S3凭据通过进程环境读取私密配置，不在命令行明文填写。这个入口只需要标准restic仓库及密码；无需manager.sqlite、管理服务或Misskey启动。

本地仓库示例（PowerShell，路径变量需先明确赋值；密码文件不在命令行写明文）。此只读运维入口使用 --no-lock：先确认所选快照已完成，仓库没有 prune/forget 或其他删除任务；需要删除维护时必须先结束本次恢复。不要给只读工具增加仓库写权限。

```powershell
docker run --rm --network none --entrypoint restic `
  --mount "type=bind,source=$repository,target=/repository,readonly" `
  --mount "type=bind,source=$passwordFile,target=/recovery-password,readonly" `
  --mount "type=bind,source=$restoreRoot,target=/restore" `
  -e RESTIC_REPOSITORY=/repository -e RESTIC_PASSWORD_FILE=/recovery-password `
  $toolImage --no-lock snapshots --json
# 将已人工核对的完整快照 ID 赋给 $snapshotId。
docker run --rm --network none --entrypoint restic `
  --mount "type=bind,source=$repository,target=/repository,readonly" `
  --mount "type=bind,source=$passwordFile,target=/recovery-password,readonly" `
  --mount "type=bind,source=$restoreRoot,target=/restore" `
  -e RESTIC_REPOSITORY=/repository -e RESTIC_PASSWORD_FILE=/recovery-password `
  $toolImage --no-lock restore $snapshotId --target /restore --verify
```

异地恢复使用相同 restic 命令，将 RESTIC_REPOSITORY 改为凭据库中记录的 `s3:https://<endpoint>/<bucket>/<prefix>`，通过只读 `--env-file` 传入 AWS_ACCESS_KEY_ID、AWS_SECRET_ACCESS_KEY、AWS_DEFAULT_REGION，并给工具容器正常出口网络。不得把凭据打印到控制台、聊天或工单。加密导出的 tar 解包后也是独立 restic 仓库，使用导出时单独设置的密码，不能使用原仓库密码。

快照保留输入路径：数据库、Redis、files、配置与 manifest 位于 `state/jobs/<任务UUID>/bundle`，自有对象媒体位于 `state/media`，发布镜像与源码位于 `release`。以快照中的 manifest 为准，不猜任务目录。校验 manifest 的环境、全部文件 SHA256、媒体清单，以及 release.json 中 image.tar/source.tar.gz 的哈希。`pg_restore --list postgres.dump` 和 `redis-check-rdb redis.rdb` 还必须成功；它们不能代替真实恢复。

## 在新目录真实恢复

- 用 `docker image load --input <release/image.tar>` 导入本次发布的全部固定镜像。release.json 的 images 按服务记录真实 sha256 镜像ID，imageReferences 保留原始引用；Docker离线导入不保证重建 repo@digest 引用。归档同时保存以内容ID命名的专用标签，release.json 的 recoveryImages 按服务列出这些离线恢复引用。恢复时为每个服务生成仅含 image 的 Compose override，使用 recoveryImages 中对应标签（含PG、Redis、网关和备份工具）并设置 pull_policy: never；导入后核对实际镜像与归档清单，不要为找不到的原摘要联网隐式换版本。恢复项目名必须显式设为唯一 recovery-UUID，不直接运行固定项目名的 stack.mjs production 命令。将 source.tar.gz 解到新的 source 目录，保留未提交源码。运行配置来自 bundle/runtime，上传文件来自 bundle/files；OIDC 密钥 `files/oidc/keys.json` 必须与清单一致。不要将私密配置放入源码或镜像。
- 将 runtime 中的 Compose、database.env、.env、config 复制到新的隔离运行目录。人工将项目名/STACK_NAME 改为唯一 recovery 名称；入口限定回环空闲端口，默认网络 internal=true；禁用所有短信、邮件、QQ、OIDC 第三方调用和联邦外发后，才运行应用。不要启动manager或外部入口。数据库和 Redis 不发布端口。
- 新建空 PostgreSQL17 数据目录，仅启动该恢复项目的 postgres。使用其 database.env 中的账号，在目标库内执行 `pg_restore --exit-on-error --no-owner --no-acl --single-transaction --username=<该库用户> --dbname=misskey <postgres.dump>`。通过 `docker cp` 将 dump 复制到容器后执行，避免 PowerShell 二进制管道。不要直接复制 PostgreSQL 数据目录，不使用 `--clean` 覆盖现有库。
- Redis8 尚未启动时，将 redis.rdb 复制为新目录的 dump.rdb。若配置启用了 AOF，必须使用全新 Redis 数据目录并在首次恢复启动暂时关闭 AOF，确认 RDB 加载、键数量及队列后再显式启用 AOF；旧 AOF 会优先于 RDB，不能混用。备份 ACL 文件来自 config/redis 配置，需要与该恢复环境的设置一致。
- 使用归档的同版应用，先显式迁移并执行 check-migrations，再启动应用。核对账号、帖子、附件、QQ 身份字段/关联、迁移记录和 OIDC 密钥；对自有对象媒体逐项核对并映射到隔离存储，禁止测试浏览器回源生产媒体。固定 GUI runner 已自动实现这组演练步骤，优先通过它验证。
- 只有完成真实恢复及入口检查，才评估生产切换。整栈生产恢复由运维在停写状态人工实施：先为当前 production 的配置与数据目录建立独立不可覆盖副本，再将已验证的新数据目录配置为生产目标，恢复正式域名、2999 入口及必要外发配置。本环境已按用户要求清除升级旧栈；事故恢复必须妥善隔离当前状态，避免覆盖新数据。开放写入后不得直接恢复旧快照。

本次开发 S3 服务只用于协议、加密复制和恢复测试，不能证明真实异地耐久性、桶 IAM 最小权限或灾难恢复条件。旧SQL服务已按用户2026-10-24清理指令退役；新日常快照历史与当前发布集合继续保留，正式异地尚未配置的状态保持未就绪。
