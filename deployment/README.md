# CaptRAW 容器部署

统一根目录为 C:\Service\CaptRAW：source 保存源码与部署工具；production、development 保存各自的配置、PostgreSQL、Redis 和 files；rehearsal 用于临时演练及简短验证记录；backup/data 保存日常备份和当前发布集合。

## 当前环境

生产网关发布2999:8080，监听所有网卡，转发 app:3000；远端 Nginx upstream 保持 http://10.126.126.168:2999。开发入口为127.0.0.1:3000；备份恢复演练入口生产为127.0.0.1:3001，开发为127.0.0.1:3002。数据库和Redis不发布宿主机端口。网关日志写stdout/stderr，Docker按20MB×5轮换，不记录查询参数。

应用运行固定镜像ID，不挂载源码；PostgreSQL17、Redis8和基础镜像保持固定摘要。生产/开发网络、数据、密钥、配置、备份仓库完全独立。开发禁用真实邮件、QQ、短信与联邦外发，演练没有默认外网路由。

## 操作入口

在source执行 node scripts/stack.mjs <production|development> <infrastructure|migrate|start|stop|status|logs|backup|archive-release>。命令固定Compose项目和环境文件；stop只停止该环境的入口与应用。不使用旧宿主机supervisor、全局端口清理或Docker prune。

先构建应用镜像，在目标.env中显式设置APP_IMAGE为已验证ID，再启动基础设施、显式迁移、启动应用。生产应用不会因修改源码自动改变。备份runner构建时用APP_IMAGE参数指定同版应用；若Docker无法将裸sha256作为FROM，给该镜像建立按内容ID命名的本地build标签再传入，核对标签仍对应原ID。

每次发布执行archive-release，保留源码（含未提交改动）、当前全部运行镜像和SHA256清单。运行配置、密钥、上传和宿主机构建产物不进入源码归档或镜像。构建后的文档、部署工具调整需要在实施记录说明，不能当作已部署业务代码。

## 备份与保留策略

/admin/backups是日常入口，独立backup-manager通过restic、resticprofile、rclone每15分钟备份。GUI、CLI和自动任务共用持久队列和互斥锁。本地快照默认采用7天全量、30个每日版本和12个每月版本的分层保留，始终保留最新一份；最近24小时无受管理快照时清理暂停。生产仓库为backup/data/v2/repository，开发为backup/data/development/v2/repository。不得因环境清理删除仓库密码。

2026-10-24用户明确要求清理环境、不保留升级回退，并确认保留新备份系统的日常历史。旧宿主机栈、迁移回退检查点、旧SQL备份、旧镜像、失效发布集合和测试资源因此退役；不再等待原先24小时观察窗口，也没有旧栈回退入口。仅当前版本发布集合继续供manager只读挂载；日常加密快照中已有的历史内容保持不变。清理记录见 [CLEANUP_20261024.json](../../rehearsal/CLEANUP_20261024.json)。

开发模拟S3容器已退役。其加密备份历史迁入backup/data/development/v2/offsite-history，密码独立保留在该环境私密state/secrets/offline-history-password；这是本机测试历史，不是实际异地灾备。开发实时remote/media配置已解除，不再把测试HTTP端点当作可用存储。

真实R2只读备份源和独立异地S3桶仍待管理员配置与完整恢复验证；缺失时保持partial/未就绪，不能宣称完整灾备。不要复制生产对象存储写凭据到开发，也不要因旧SQL服务已退役而重新启动它。

CLI示例（PowerShell）：先设置 $env:BACKUP_ENV='production'，再执行 node backup/backup-db.mjs --status、--history、--once 或 --check。未配置backup.compose.yml时backup命令明确报错，无旧服务后备入口。独立灾难恢复见 [RECOVERY.md](RECOVERY.md)，恢复日常快照不代表预留了旧版本栈。

真实私密配置位于各环境config/、database.env及数据库中；OIDC私钥在files/oidc/keys.json，必须进入备份且不公开。当前版本与验证记录见 [实施状态](../../rehearsal/IMPLEMENTATION_STATUS.md)。

## 已知限制与人工验收

短信和强制手机号注册保持关闭。错误验证码成功提示已修复，但新手机号验证码存储、注册手机号表单与SDK仍有既有限制，启用前必须完整修复验证。临时customId已按2026-08-31期限拒绝新创建，既有账号不变。

真实ARW、NEF、CR2、CR3、DNG已验证转换、上传和原文件下载哈希；转换JPEG/WebP可正常预览，保留原RAW时仍按通用附件展示，没有新增原RAW站内解码能力。

- [ ] QQ网页登录与密码绑定：使用本人QQ返回正确原账号，不能串号或生成重复身份。
- [ ] 未绑定QQ注册：与普通注册执行相同密码、条件邮箱、邀请码、验证码和条款规则；验证等待邮件与确认完成。
- [ ] Android：当前签名APK验证原生QQ SSO、浏览器App Links回跳、冷启动及重复/过期邮箱链接。
- [ ] 真实Turnstile、邮件投递和已有OIDC客户端往返；模拟测试不计真实供应商验收。
- [ ] 日常文字/图片发帖、设置、后台、附件及原图；RAW压缩开启时预览，关闭时下载原文件核对SHA256。
- [ ] 持续检查15分钟备份产出、各完整性状态及日志。生产发生问题时先停写并保存新状态，不用旧快照直接覆盖新增数据。
