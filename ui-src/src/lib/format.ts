import type { GroupPolicyMode, ModelRoute, TicketStatus, VisibilityScope } from '../types';

export function formatRelativeTime(ts?: number | null): string {
  if (!ts) return '暂无';
  const diff = Date.now() - ts;
  if (diff < 60_000) return '刚刚';
  if (diff < 3600_000) return `${Math.floor(diff / 60_000)} 分钟前`;
  if (diff < 86400_000) return `${Math.floor(diff / 3600_000)} 小时前`;
  const days = Math.floor(diff / 86400_000);
  if (days < 7) return `${days} 天前`;
  const d = new Date(ts);
  return `${d.getMonth() + 1}月${d.getDate()}日`;
}

export function formatClockTime(ts?: number | null): string {
  if (!ts) return '--:--';
  const d = new Date(ts);
  return `${String(d.getHours()).padStart(2, '0')}:${String(d.getMinutes()).padStart(2, '0')}`;
}

export function formatMs(ms?: number | null): string {
  if (ms === null || ms === undefined || Number.isNaN(ms)) return '—';
  if (ms < 1000) return `${Math.round(ms)} ms`;
  return `${(ms / 1000).toFixed(2)} s`;
}

const connectionId = /(?:\b(?:byok|share)[-:][\w-]{16,}|\b[\da-f]{8}(?:-[\da-f]{4}){3}-[\da-f]{12}|\b[\da-f]{20,})\b/giu;

export function modelDisplayName(value: string, providerId?: string): string {
  return value.split(' · ').map(part=>part.trim()).filter(part=>part!==providerId)
    .map(part=>part.replace(connectionId,'').trim()).filter(Boolean).join(' · ');
}

export function formatModelName(route?: ModelRoute | null, fallback = '跟随默认模型'): string {
  if (!route) return fallback;
  const base = modelDisplayName(route.label || route.model || route.modelGroup || '', route.providerId);
  if (!base) return fallback;
  const plugin = route.providerId?.startsWith('acp-plugin:') ? route.providerId.slice('acp-plugin:'.length) : '';
  const source = route.agentDeviceId?.startsWith('share:') ? '共享来源' : route.agentDeviceId ? '远程设备' : '';
  return [base, modelDisplayName(plugin), route.effort, source].filter(Boolean).join(' · ');
}

export const GROUP_MODE_META: Record<GroupPolicyMode, { label: string; desc: string; dot: string; tone: 'blue' | 'violet' | 'amber' | 'neutral' }> = {
  ignore: { label: '忽略', desc: '完全静默，不记录也不回复', dot: '#a1a1aa', tone: 'neutral' },
  observe: { label: '旁听', desc: '只记录本群已授权的语境与表情，不自动回复', dot: '#d97706', tone: 'amber' },
  mention: { label: '仅 @', desc: '只回应 QQ 真实 @ 本号或直接引用本号消息', dot: '#7c5cff', tone: 'violet' },
  smart: { label: '智能', desc: '按群语境判断是否接话，遵守冷却时间', dot: '#007aff', tone: 'blue' },
};

export const VISIBILITY_META: Record<VisibilityScope, { label: string; tone: 'neutral' | 'blue' | 'green' | 'amber' }> = {
  private: { label: '仅私密可见', tone: 'neutral' },
  group: { label: '仅本群可见', tone: 'blue' },
  public: { label: '已显式公开', tone: 'green' },
  legacy_unscoped: { label: '未归属 · 默认不公开', tone: 'amber' },
};

export const TICKET_STATUS_META: Record<TicketStatus, { label: string; tone: 'amber' | 'blue' | 'violet' | 'green' | 'neutral' | 'red' }> = {
  review_pending: {label:'待验收',tone:'amber'},
  pending_review: { label: '待你拍板', tone: 'amber' },
  approved: { label: '已放行', tone: 'blue' },
  in_progress: { label: '主脑处理中', tone: 'violet' },
  verified: { label: '已验证待发', tone: 'blue' },
  delivered: { label: '已回群', tone: 'green' },
  dismissed: { label: '已忽略', tone: 'neutral' },
  failed: { label: '需复核', tone: 'red' },
};

export function avatarGradient(seed: string): string {
  const palettes = [
    'linear-gradient(135deg, #38bdf8 0%, #2563eb 100%)',
    'linear-gradient(135deg, #a78bfa 0%, #6366f1 100%)',
    'linear-gradient(135deg, #34d399 0%, #059669 100%)',
    'linear-gradient(135deg, #fbbf24 0%, #ea580c 100%)',
    'linear-gradient(135deg, #f472b6 0%, #db2777 100%)',
    'linear-gradient(135deg, #2dd4bf 0%, #0284c7 100%)',
  ];
  let hash = 0;
  for (let i = 0; i < seed.length; i += 1) hash = (hash * 31 + seed.charCodeAt(i)) >>> 0;
  return palettes[hash % palettes.length];
}
