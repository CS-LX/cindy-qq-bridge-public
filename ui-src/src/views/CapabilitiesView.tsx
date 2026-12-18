import { Pill } from '../components/ui';
import type { Availability, CompanionSnapshot, IntegrationName } from '../types';

const qqCapabilities = [
  ['oneBotConnection', 'OneBot 连接与登录', '回环握手与只读状态查询'],
  ['ownerPrivate', '主人私聊', '配对校验、私聊路由与回包'],
  ['nativeFace', 'QQ 自带表情', '原生表情段与发送回执'],
  ['superFace', 'QQ 超级表情', '会话隔离、段格式与发送回执'],
  ['longForward', '长文合并转发', '原会话授权、转发与不确定回执'],
  ['poke', '群戳一戳', '来源事件、目标与回戳回执'],
  ['reaction', '群点赞或比心', '原消息绑定与反应回执'],
] as const;

const hostCapabilities = [
  ['nativeToolProgress', '宿主工具调用前进度', '派发前回执、钩子关联与超时边界'],
  ['remoteRoutes', '普通任务跨设备路由', '宿主声明与选模回执'],
  ['imRemoteRoutes', 'QQ 会话跨设备路由', 'IM 独立声明、权限与路由拒绝'],
  ['oneshotRoutes', '快问快答单次选模', '缺少单次路由时的状态与回退规则'],
] as const;

const integrations = [
  ['harness', '宿主工单', '任务派发、结果校验与取消'],
  ['creative', '创作', '授权引用、预算与产物回执校验'],
  ['media', '视频与文档识别', '本机媒体提取与分析证据校验'],
  ['search', '自动网页探索', '调度授权、预算与失败处理'],
  ['orca', 'Orca 调度', '适配器缺失时的工单拒绝'],
  ['evolution', '插件自我迭代', '提案、审查与发布门槛'],
  ['schedule', '外部调度', '本地周期调度与防重'],
] as const satisfies readonly (readonly [IntegrationName, string, string])[];

const statuses = {
  supported: { label: '已支持', tone: 'green' },
  pending_real_host: { label: '待实机验证', tone: 'amber' },
  unavailable: { label: '不可用', tone: 'neutral' },
} as const;

export function CapabilitiesView({ companion }: { companion?: CompanionSnapshot }) {
  const cap = companion?.capabilities;
  const sections = [
    { title: 'QQ 通道', rows: qqCapabilities.map(([id, label, check]) => ({ id, label, check, status: cap?.[id] })) },
    { title: '宿主与模型', rows: hostCapabilities.map(([id, label, check]) => ({ id, label, check, status: cap?.[id] })) },
    { title: '工单与扩展', rows: [
      ...integrations.map(([id, label, check]) => ({ id, label, check, status: companion?.integrations?.[id] })),
      { id: 'approvedSearch', label: '获准工单公开搜索', check: '原消息授权、查询范围与来源过滤', status: cap?.approvedSearch },
    ] },
  ];

  return (
    <div className="animate-view flex flex-col gap-5 pb-5">
      <div>
        <h2 className="m-0 text-[16px] font-semibold">已支持的能力</h2>
        <p className="mt-1 text-[12px] text-[var(--c-ink-2)]">
          状态依据当前连接、授权和真实回执。本机回归覆盖单独列出。
        </p>
      </div>
      {sections.map(({ title, rows }) => (
        <section key={title} aria-label={title}>
          <h3 className="mb-2 px-0.5 text-[13px] font-semibold">{title}</h3>
          <ul className="mac-inset-group m-0 list-none p-0">
            {rows.map(({ id, label, check, status }) => (
              <CapabilityRow key={id} label={label} check={check} status={status} />
            ))}
          </ul>
        </section>
      ))}
    </div>
  );
}

function CapabilityRow({ label, check, status }: { label: string; check: string; status?: Availability }) {
  const { label: stateLabel, tone } = statuses[status?.state ?? 'pending_real_host'];
  return (
    <li className="mac-inset-row">
      <div className="min-w-0 [overflow-wrap:anywhere]">
        <h4 className="m-0 text-[13px] font-semibold">{label}</h4>
        <p className="mt-1 text-[12px] leading-snug text-[var(--c-ink-2)]">{status?.reason ?? '当前宿主尚未提供状态说明。'}</p>
        <p className="mt-1 text-[12px] leading-snug text-[var(--c-ink-2)]">本机回归 · {check}</p>
      </div>
      <div className="mac-inset-controls">
        <Pill tone={tone}>{stateLabel}</Pill>
      </div>
    </li>
  );
}
