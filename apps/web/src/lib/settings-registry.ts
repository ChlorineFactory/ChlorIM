import {
  Activity, Bell, Bot, Clock, Coins, KeyRound, Palette, Server, Share2, Shield,
  ShieldCheck, Sparkles, Terminal, UserRound,
} from 'lucide-svelte'

export type SettingsGroupId = 'account' | 'ai' | 'admin' | 'integrations'
export type SettingsTab =
  | 'profile' | 'security' | 'appearance' | 'notifications'
  | 'bots' | 'providers' | 'skills' | 'automations'
  | 'members' | 'roles' | 'usage'
  | 'im_bridges' | 'bridge' | 'ops'

export type SettingsEntry = {
  id: SettingsTab
  group: SettingsGroupId
  label: string
  description: string
  icon: typeof UserRound
  adminOnly?: boolean
  scope: 'personal' | 'workspace'
  keywords: string[]
}

export const SETTINGS_GROUPS: { id: SettingsGroupId; label: string; adminOnly?: boolean }[] = [
  { id: 'account', label: '我的账号' },
  { id: 'ai', label: 'AI 与自动化' },
  { id: 'admin', label: '工作区管理', adminOnly: true },
  { id: 'integrations', label: '集成与运维', adminOnly: true },
]

export const SETTINGS: SettingsEntry[] = [
  { id: 'profile', group: 'account', label: '个人资料', description: '修改头像、显示名称和在线状态', icon: UserRound, scope: 'personal', keywords: ['头像', '签名', '简介'] },
  { id: 'security', group: 'account', label: '账号与安全', description: '更改密码，管理已登录的设备', icon: Shield, scope: 'personal', keywords: ['密码', '登录', '会话'] },
  { id: 'appearance', group: 'account', label: '外观', description: '选择界面主题和聊天布局', icon: Palette, scope: 'personal', keywords: ['主题', '深色', '气泡'] },
  { id: 'notifications', group: 'account', label: '通知', description: '设置免打扰、消息提醒和后台推送', icon: Bell, scope: 'personal', keywords: ['推送', '提示音', '免打扰'] },
  { id: 'bots', group: 'ai', label: 'Bots 与 Agents', description: '创建和管理 Bot 与 Agent', icon: Bot, scope: 'workspace', keywords: ['助手', '机器人', '会话', 'Pi', 'Codex', 'Claude', 'Hermes', 'Antigravity', 'CLI', '本机', '远程', 'Bridge'] },
  { id: 'providers', group: 'ai', label: '模型服务', description: '查看模型服务和可用模型', icon: Server, scope: 'workspace', keywords: ['Provider', '服务商', '模型'] },
  { id: 'skills', group: 'ai', label: 'Skill 模板', description: '管理可复用的提示词模板', icon: Sparkles, scope: 'workspace', keywords: ['技能', '提示词', '斜杠'] },
  { id: 'automations', group: 'ai', label: '自动化任务', description: '管理定时任务和 Webhook 触发规则', icon: Clock, scope: 'workspace', keywords: ['定时', 'Cron', 'Webhook'] },
  { id: 'members', group: 'admin', label: '成员与邀请', description: '管理成员和邀请码', icon: KeyRound, adminOnly: true, scope: 'workspace', keywords: ['成员', '邀请码', '注册'] },
  { id: 'roles', group: 'admin', label: '角色与权限', description: '配置角色、频道覆盖和命令策略', icon: ShieldCheck, adminOnly: true, scope: 'workspace', keywords: ['权限', '频道覆盖', '命令策略'] },
  { id: 'usage', group: 'admin', label: '用量与预算', description: '查看模型调用用量、费用和预算', icon: Coins, adminOnly: true, scope: 'workspace', keywords: ['预算', '账单', 'Token'] },
  { id: 'im_bridges', group: 'integrations', label: '外部 IM 桥接', description: '将频道与外部聊天平台连接', icon: Share2, adminOnly: true, scope: 'workspace', keywords: ['Telegram', '飞书', 'Discord'] },
  { id: 'bridge', group: 'integrations', label: 'Bridge 与 MCP 接入', description: '查看远程 Agent 和 MCP 的接入步骤', icon: Terminal, adminOnly: true, scope: 'workspace', keywords: ['Hermes', '远程设备', '接入'] },
  { id: 'ops', group: 'integrations', label: '运维与备份', description: '查看运行状态、审计日志和数据备份', icon: Activity, adminOnly: true, scope: 'workspace', keywords: ['监控', '日志', '备份'] },
]

export function settingsTabFromHash(hash: string): SettingsTab | undefined {
  return SETTINGS.find(entry => hash === `#settings/${entry.id}`)?.id
}
