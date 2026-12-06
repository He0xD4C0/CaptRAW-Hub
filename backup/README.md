# CaptRAW 备份与恢复

本文更新现有运维说明，不新增备份功能。新备份统一由 `packages/backup-manager` 服务执行；管理员页面 `/admin/backups` 是日常操作入口。每个环境独立配置，开发不能持有生产凭据或挂载生产数据。未配置管理服务的环境应先完成部署验证，不能用旧宿主机任务替代。

管理服务默认每 **15 分钟**生成一批备份，手动和定时请求共用持久任务队列与互斥锁。批次包含 PostgreSQL17 custom dump、Redis8 RDB、上传文件、运行配置、签名密钥、自有对象媒体及同版发布档案，并写入加密 restic 仓库。本地快照默认采用分层保留：最近 7 天全部保留，之后保留 30 个每日版本和 12 个每月版本，并始终保留最新一份。最近 24 小时没有新的受管理快照时自动清理暂停。失败隔离目录超过 14 天且已有更新受管理快照时可自动删除。异地仓库未配置或未验证时必须显示未就绪。

## 操作入口

在管理页查看状态与历史、执行备份、选择本地或异地仓库校验、加密导出或固定隔离演练。敏感设置、导出、下载和演练要求管理员重新验证；密码和仓库凭据不应出现在聊天、日志或 Git。

无 GUI 但管理服务仍可用时，可在 `source` 使用现有 CLI。先明确环境，例如：

```powershell
$env:BACKUP_ENV = 'development'
node backup/backup-db.mjs --status
node backup/backup-db.mjs --history
node backup/backup-db.mjs --once
node backup/backup-db.mjs --check
```

这些命令代理该环境的管理服务，不直接操作 PostgreSQL。校验的 CLI 入口选择本地仓库，可追加经核对的完整本地快照 ID；异地操作请在管理页明确选择仓库。任务 `partial` 不能计为完整成功，CLI 对此返回退出码 2；失败返回 1。

旧SQL材料已清理，通用只读检查仍可用入口 `--list` 和 `--compare <文件A> <文件B>`。`--list` 使用 `BACKUP_DIR`，默认列出统一根目录 `backup/data` 的旧 SQL；它不随 `BACKUP_ENV` 自动切换，不能当作开发 manager 的历史。需要查看特定环境的旧材料时显式指定其 `BACKUP_DIR`，比较文件使用已核对的完整路径。旧直接整库覆盖、宿主机守护进程和 Windows 计划任务入口均已停用，不重新注册或运行旧任务文件。

## 存储与验证

新管理服务产物位于 `C:\Service\CaptRAW\backup\data` 内，由各环境 Compose 的 `BACKUP_DATA_DIR` 指定。开发管理仓库使用 `backup/data/development/v2`；生产与演练使用各自显式配置，不能互相替代。新仓库放在 `v2/repository`。本地快照按后台分层策略自动清理，清理前会记录 restic dry-run 候选；失败隔离只在存在更新受管理快照且超过保留期后删除。

文件存在或任务创建成功不代表可恢复。应核对批次环境、完整性状态、快照 ID、清单哈希、真实恢复结果及定时产出；数据库和 Redis 捕获并非全局原子事务，行数仅用于核对。固定演练只连接隔离目标，不直接恢复生产，也不允许浏览器回源生产媒体。

旧Compose SQL服务及宿主机任务已按2026-10-24用户清理指令退役，不再作为后备入口。R2和正式异地桶仍未配置，缺失项继续显示未就绪；退役不代表已完成异地灾备验收。开发模拟S3的加密历史保存在development/v2/offsite-history，保持其独立密码；它不是真正异地副本。

- [管理服务协议与部署材料](../packages/backup-manager/README.md)
- [无 GUI 的整栈恢复与独立工具包](../deployment/RECOVERY.md)
- [统一容器环境与切换边界](../deployment/README.md)
