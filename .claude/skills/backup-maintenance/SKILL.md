---
name: backup-maintenance
description: Maintain CaptRAW backup-manager scheduling, encrypted snapshots, integrity checks, isolated restore rehearsals, recovery materials, and retained daily snapshots. Use for CaptRAW backup or recovery operations and related maintenance documentation.
---

# CaptRAW 备份维护

日常备份统一由 `packages/backup-manager` 管理，通过管理员页面 `/admin/backups` 操作；无 GUI 时仅使用现有代理 CLI 或 [整栈恢复手册](../../../deployment/RECOVERY.md)。此技能描述现有方案，不新增功能或恢复旧宿主机任务。

## 必须保持的边界

- 先确定 `production`、`development` 或 `rehearsal` 及对应配置。持久数据只能写入 `C:\Service\CaptRAW\backup\data` 下该环境的目录；开发、演练不复用生产凭据和数据路径。
- 默认周期 15 分钟，手动和定时任务共用同一个 manager 队列、持久租约和仓库锁。本地快照 keep-all；新restic日常历史不自动删除或去重；2026-10-24用户已明确授权清除旧SQL和升级回退材料，此次清理不涉及新日常历史。
- 只在既有授权范围操作。日常维护不包含生产覆盖恢复；固定演练仅使用隔离 runner。生产恢复须按手册先停写并保存当前状态，开放写入后不能直接用旧备份覆盖新增数据。
- 任务 `partial`、未验证的异地仓库或缺少发布档案不能计为完整恢复成功。真实恢复检查包括数据库、Redis、文件、对象媒体、签名密钥和归档同版镜像。
- 旧 Windows 宿主机 daemon、计划任务及直接数据库恢复入口已废弃，不按历史 XML、PID 文件或旧容器名启动它们。旧Compose SQL服务已按用户2026-10-24清理指令退役，不再补位或重建。真实异地未验证的状态仍必须如实显示。

## 按任务读取

- 服务部署、单实例和退役：[管理服务生命周期](references/tasks/daemon-lifecycle.md)
- 状态、校验、隔离演练和无 GUI 恢复：[验证与恢复](references/tasks/verify-and-restore.md)
- 环境、仓库、清单与发布档案：[存储设计](references/knowledge/backup-design.md)

具体命令与界面契约以 [备份说明](../../../backup/README.md) 和 [管理服务说明](../../../packages/backup-manager/README.md) 为准。修改可执行脚本时仍须检查语法和对应测试；文档修正不要求重启任何运行服务。
