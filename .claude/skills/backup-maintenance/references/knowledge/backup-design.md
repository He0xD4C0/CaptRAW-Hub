# 备份存储设计

完整协议和配置以 [backup-manager README](../../../../../packages/backup-manager/README.md) 为准；操作者入口见 [备份说明](../../../../../backup/README.md)。

## 环境和目录

Compose 项目 `captraw-production`、`captraw-development`、`captraw-rehearsal` 独立。每个 manager 指定明确的 environment 和 BACKUP_DATA_DIR，所有产物位于统一根目录 `backup/data` 内；开发使用其独立的 `development` 子目录，不读取生产凭据或生产数据目录。演练可以使用生产备份副本，启动前去除外发凭据并从网络限制外部访问。

- 旧SQL与升级checkpoints：已按用户2026-10-24清理指令删除，不再预留旧栈回退。
- `v2/repository`：加密本地 restic 仓库，keep-all，无自动删除。
- `v2/state`：管理服务任务记录、私密设置、缓存和临时导出；不递归作为备份输入。
- `v2/rehearsal-jobs`：固定隔离恢复副本，默认 1 小时到期。
- `v2/failed-checkpoints`：未形成本地快照的失败任务材料，保留唯一 dump，需排查容量和失败原因。

手动和定时请求共用单 manager 队列、持久租约和仓库锁，默认间隔 15 分钟。成功形成可验证本地快照后才清理工作副本；导出是使用独立密码的 restic 仓库 tar，默认 1 小时后过期。临时副本清理不等于删除仓库日常快照。开发模拟S3已退役，其加密历史迁入development/v2/offsite-history并单独保留密码。

## 批次与发布材料

每批使用 PostgreSQL17 custom dump、Redis8 RDB、files、完整运行 config、Compose 与环境文件。Redis ACL 位于 config/redis 并只读挂载，签名密钥位于 files；二者必须纳入清单。数据库和 Redis 分别捕获，计数不代表原子一致性。

自有对象媒体使用独立 list/get 凭据只读抓取，changed object 不能覆盖保留的不可变副本；异地备份使用独立桶和独立凭据。生产端点必须 HTTPS；开发测试 HTTP 只允许明确配置的精确 origin，模拟服务不证明真实 IAM 或异地持久性。

发布目录保存 release.json、source.tar.gz 和 image.tar，并核对 SHA256。清单同时记录应用 imageId、各服务 images ID、原始 imageReferences 和可离线导入的 recoveryImages 固定 tag；恢复不能依赖原 repo@digest 名称自行重建。源码包括已提交和未提交的必要文件，但排除运行密钥和宿主机构建数据。

仓库密码、外部凭据和独立已验签恢复工具不能只保存在该加密仓库或本宿主机。取得及使用步骤统一见 [RECOVERY.md](../../../../../deployment/RECOVERY.md)。
