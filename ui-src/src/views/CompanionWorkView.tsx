import { TicketImagePreview } from '../components/TicketImagePreview';
import { useEffect, useState } from 'react';
import type { AppSnapshot, MediaEvidencePage, Page } from '../types';
import { rpc } from '../lib/bridge';
import { formatRelativeTime } from '../lib/format';
import { InsetRow, MacButton, MacSegmented, Pill, SectionTitle } from '../components/ui';
import { Dropdown } from '../components/Dropdown';

const panels = {
  knowledge: {label:'知识卡',method:'knowledge.list'},
  diary: {label:'生活日记',method:'diary.list'},
  evolution: {label:'迭代提案',method:'evolution.list'},
  jobs: {label:'工作任务',method:'jobs.list'},
  deliveries: {label:'外发回执',method:'deliveries.list'},
} as const;
type Panel = keyof typeof panels;
type Row = {
  id?: string; day?: string; kind?: string; revision?: number; title?: string; claim?: string; text?: string; problem?: string;
  metric?: string; before?: number | null; after?: number | null; status?: string; state?: string; progress?: number | null;
  jobId?: string; at?: number; updatedAt?: number; publicConclusion?: string; messageIds?: string[];
  sources?: {url:string}[]; proposal?: Row;
};
const labels: Record<string,string> = {
  draft:'草稿',verified:'已核验',disputed:'有冲突',expired:'已失效',
  proposed:'已提出',isolated:'已隔离',tested:'已测试',reviewed:'已审查',approved:'已批准',deployed:'已部署',
  measured:'已复测',rejected:'已拒绝',rolled_back:'已回滚',
  pending_review:'待批准',submitted:'宿主已受理',running:'进行中',cancel_requested:'等待取消确认',cancelled:'已取消',failed:'失败',delivered:'已送达',
  reserved:'发送已预留',accepted:'已收到 QQ 回执',not_sent:'确认未发出',unknown:'结果待对账',
  self:'自记', 'for-owner':'给主人',work:'工作',song:'歌曲',draw:'绘图',selfie:'自拍',video:'视频',ocr:'OCR',
};

const mediaStatus: Record<string,string> = {
  queued:'排队中', running:'分析中', completed:'已完成', partial:'部分完成', failed:'分析失败', cancelled:'已取消', expired:'分析超时',
};
const missingLabels: Record<string,string> = {
  audio_track_missing:'缺少音轨',audio_silent:'该段静音',audio_coverage_gap:'音轨覆盖不完整',audio_decode_failed:'音轨读取失败',
  speaker_unknown:'说话人未知',visual_analysis_unavailable:'缺少画面语义分析',transcription_unavailable:'缺少转写',
  frame_decode_failed:'有帧无法读取',frames_unavailable:'未取得画面帧',video_adapter_failed:'视频分析暂不可用',
  coverage_limit:'视频超过分析上限',page_limit:'文档超过页数上限',text_limit:'部分文字已截取',low_confidence:'置信度偏低',
  ocr_engine_unavailable:'OCR 引擎不可用',ocr_adapter_failed:'OCR 识别失败',text_unavailable:'未取得文字',
  pdf_renderer_unavailable:'PDF 页面渲染不可用',pdftotext_unavailable:'PDF 取字工具不可用',pdftotext_failed:'无法读取 PDF',
  ffmpeg_unavailable:'FFmpeg 不可用',ffprobe_unavailable:'FFprobe 不可用',ffprobe_failed:'无法读取视频容器',
  video_probe_invalid:'视频信息无效',video_frames_unreadable:'无法解码视频画面',tool_timeout:'解码工具超时',
  deadline_exceeded:'任务超时',authorization_changed:'授权已失效',evidence_incomplete:'部分证据缺失',
};

function timecode(ms: number): string {
  const seconds = Math.floor(ms / 1000);
  return [Math.floor(seconds/60),seconds%60].map(value=>String(value).padStart(2,'0')).join(':') +
    '.' + String(ms%1000).padStart(3,'0');
}

function missingLabel(value: string) {
  if (value.startsWith('silence:')) {
    const times=value.slice(8).split('-').map(Number);
    if (times.length===2&&times.every(Number.isSafeInteger)) return '静音 '+times.map(timecode).join('–');
  }
  return missingLabels[value] ?? '证据不可用';
}

function MediaJobEvidence({jobId,groupId}: {jobId:string;groupId:string}) {
  const [result,setResult] = useState<MediaEvidencePage | null>(null);
  const [query,setQuery] = useState<{cursor?:string}>({});
  const [busy,setBusy] = useState(true);
  const [error,setError] = useState('');
  useEffect(()=>{
    let current=true;
    setBusy(true); setError('');
    rpc<MediaEvidencePage>('media.results',{jobId,limit:12,...(groupId?{groupId}:{}),...(query.cursor?{cursor:query.cursor}:{})})
      .then(next=>{if(current)setResult(previous=>query.cursor&&previous?{...next,items:[...previous.items,...next.items]}:next);})
      .catch(()=>{if(current)setError('无法读取当前任务的证据');})
      .finally(()=>{if(current)setBusy(false);});
    return ()=>{current=false;};
  },[groupId,jobId,query]);
  const coverage=result?.coverage;
  return <div className="border-t border-[var(--c-hairline)] px-4 py-3 text-[12px] space-y-2">
    <div className="flex flex-wrap items-center gap-2">
      {result&&<Pill tone={result.status==='partial'||result.status==='expired'?'amber':'neutral'}>{mediaStatus[result.status]}</Pill>}
      {result?.reason&&<span>{missingLabel(result.reason)}</span>}
      {coverage?.coveredMs!=null&&<span>覆盖至 {timecode(coverage.coveredMs)}{coverage.durationMs!=null?' / '+timecode(coverage.durationMs):''}</span>}
      {coverage?.processedPages!=null&&<span>已分析 {coverage.processedPages} 页{coverage.sourcePages!=null?' / '+coverage.sourcePages+' 页':''}</span>}
      <MacButton size="sm" disabled={busy} onClick={()=>setQuery({})}>刷新证据</MacButton>
    </div>
    {busy&&<p role="status">正在读取证据</p>}
    {error&&<p role="alert">{error}</p>}
    {result?.items.map(item=>{
      const segment='fromMs' in item ? item : null;
      const label=segment?timecode(segment.fromMs)+'–'+timecode(segment.toMs):'第 '+('page' in item?item.page:0)+' 页';
      const evidence='text' in item ? item.text : [item.summary,item.transcript].filter(Boolean).join('\n');
      return <section key={segment?.id??('page' in item?item.page:label)} className="border-t border-[var(--c-hairline)] pt-2">
        <p className="font-medium">{label}</p>
        {!!segment?.frameMs.length&&<p>画面帧 {segment.frameMs.map(timecode).join('、')}</p>}
        {'boxes' in item&&item.boxes.length>0&&<p>识别区域 {item.boxes.length} 个</p>}
        {item.confidence>0&&<p>置信度 {Math.round(item.confidence*100)}%</p>}
        {item.missing.length>0&&<p>{[...new Set(item.missing.map(missingLabel))].join('、')}</p>}
        {evidence&&<p className="whitespace-pre-wrap break-words">{evidence}</p>}
      </section>;
    })}
    {result?.nextCursor&&<MacButton size="sm" disabled={busy} onClick={()=>setQuery({cursor:result.nextCursor!})}>更多证据</MacButton>}
  </div>;
}

export function CompanionWorkView({snap,onTicketAction}: {snap:AppSnapshot;onTicketAction:(id:string,action:'accept_review'|'return_review'|'retry_deliver',batchId?:string)=>Promise<void>}) {
  const [panel,setPanel] = useState<Panel|'work'|'history'>('work');
  const [groupId,setGroupId] = useState('');
  const [data,setData] = useState<Page<Row> | null>(null);
  const [loading,setLoading] = useState(false);
  const [error,setError] = useState('');
  const [cursor,setCursor] = useState<string | null>(null);
  const [refresh,setRefresh] = useState(0);
  const [expanded,setExpanded] = useState<string | null>(null);
  const [working,setWorking] = useState<string | null>(null);
  useEffect(()=>{
    if(panel==='work'||panel==='history')return;
    let current=true;
    setLoading(true);
    setError('');
    rpc<Page<Row>>(panels[panel].method,{limit:15,...(cursor?{cursor}:{}),...(groupId?{groupId}:{})})
      .then(result=>{
        if (current) setData(previous=>cursor&&previous?{...result,items:[...previous.items,...result.items]}:result);
      })
      .catch(reason=>{if(current) setError(reason instanceof Error?reason.message:'读取失败');})
      .finally(()=>{if(current) setLoading(false);});
    return ()=>{current=false;};
  },[panel,groupId,cursor,refresh]);

  function switchPanel(value:Panel|'work'|'history') {
    setPanel(value);
    setGroupId('');
    setCursor(null);
    setData(null);
    setLoading(false);
    setExpanded(null);
  }
  const [seenImages,setSeenImages]=useState<Record<string,boolean>>({});
  const groupsAllowed = ['knowledge','jobs','deliveries'].includes(panel);
  const ticketRows=[...new Map(snap.tickets.map(item=>[item.id,item])).values()]
    .filter(item=>panel==='history'?['delivered','dismissed'].includes(item.status):
      ['approved','in_progress','review_pending','verified','failed'].includes(item.status));
  const labelsForTicket={approved:'待交接',in_progress:'处理中',review_pending:'待验收',verified:'发布或送达待处理',failed:'交接异常',delivered:'完成归档',dismissed:'已忽略'};
  async function resolve(id:string,action:'accept_review'|'return_review'|'retry_deliver'){
    setWorking(id);
    try{await onTicketAction(id,action,ticketRows.find(row=>row.id===id)?.imageReview?.id);}finally{setWorking(null);}
  }
  return <div className="animate-view flex flex-col gap-4 pb-5">
    <SectionTitle title="伙伴工作台" />
    <div className="flex flex-wrap items-center justify-between gap-2">
      <MacSegmented<Panel|'work'|'history'> value={panel} options={[{value:'work',label:'待办与异常'},{value:'history',label:'工单历史'},
        ...(Object.keys(panels) as Panel[]).map(value=>({value,label:panels[value].label}))]} onChange={switchPanel} className="max-w-full flex-wrap" />
      <div className="flex min-w-0 max-w-full flex-wrap items-center gap-2">
        {groupsAllowed&&<Dropdown label="查看会话" value={groupId}
          options={[{value:'',label:'主人侧档案'}, ...snap.groups.map(group=>({value:group.groupId,label:group.groupName}))]}
          onChange={value=>{setData(null);setCursor(null);setGroupId(value);}} />}
        <MacButton size="sm" disabled={loading} onClick={()=>{setData(null);setCursor(null);setRefresh(refresh+1);}}>刷新</MacButton>
      </div>
    </div>
    {(panel==='work'||panel==='history')&&<div className="mac-inset-group">
      {!ticketRows.length&&<p className="px-4 py-3 text-[12px]">暂无{panel==='work'?'待办或需处理的异常':'已归档记录'}</p>}
      {ticketRows.map(item=><div key={item.id}>
        <InsetRow label={item.summary} description={[item.groupName,formatRelativeTime(item.updatedAt),item.jobStatus&&labels[item.jobStatus]].filter(Boolean).join(' · ')}>
          <Pill tone={item.deliveryPending?'amber':'neutral'}>{item.deliveryPending?'送达待核对':labelsForTicket[item.status as keyof typeof labelsForTicket]}</Pill>
        </InsetRow>
        <div className="px-4 pb-3 text-[12px] space-y-2">
          {item.reviewMethod&&<p>{item.reviewMethod}。按原请求和所有限制核对后再确认。</p>}
          {item.publicConclusion&&<p className="break-words whitespace-pre-wrap">{item.publicConclusion}</p>}
          {item.publishedAt&&<p>已发布公开结论{item.deliveryState==='accepted'?'，QQ 已接受':''}</p>}
          {item.deliveryPending&&<p>送达结果未知，请先核对原群回执。</p>}
          {item.imageReview&&['review_pending','verified'].includes(item.status)&&<TicketImagePreview
            key={item.imageReview.id} id={item.id} batch={item.imageReview}
            onReady={ready=>setSeenImages(previous=>({...previous,[item.imageReview!.id]:ready}))} />}
          {item.status==='review_pending'&&<div className="flex flex-wrap gap-2">
            <MacButton size="sm" disabled={working===item.id} onClick={()=>void resolve(item.id,'return_review')}>退回处理</MacButton>
            <MacButton size="sm" variant="primary" disabled={working===item.id||!!item.imageReview&&!seenImages[item.imageReview.id]} onClick={()=>void resolve(item.id,'accept_review')}>验收通过并回群</MacButton>
          </div>}
          {item.status==='verified'&&!item.deliveryPending&&(item.deliveryState==='not_sent'||item.imageReview?.delivery?.every(state=>state!=='unknown'))&&
            <MacButton size="sm" disabled={working===item.id} onClick={()=>void resolve(item.id,'retry_deliver')}>重试回群</MacButton>}
        </div>
      </div>)}
    </div>}
    {error&&<p role="alert" className="text-[12px] text-[var(--c-red)]">{error}</p>}
    {loading&&<p role="status" className="text-[12px]">正在读取记录</p>}
    {panel!=='work'&&panel!=='history'&&data&&!data.items.length&&<p className="text-[12px]">暂无{panels[panel].label}记录</p>}
    {!!data?.items.length&&<div className="mac-inset-group">
      {data.items.map(item=>{
        const row=item.proposal??item;
        const key=row.id??[row.day,row.kind].join('-');
        const state=row.status??row.state;
        const title=row.title??row.day??row.problem??(panel==='jobs'?[row.kind&&labels[row.kind],row.id].filter(Boolean).join(' · '):row.jobId??key);
        const time=row.at??row.updatedAt;
        const showEvidence=panel==='jobs'&&Boolean(row.id)&&['video','ocr'].includes(row.kind??'')&&row.status!=='pending_review';
        const details=[row.claim,row.text,row.publicConclusion,row.metric?[row.metric,row.before??'—','→',row.after??'—'].join(' '):null,
          row.sources?.length?'公开来源 '+row.sources.length:null,
          row.messageIds?.length?'QQ 回执 '+row.messageIds.length:null].filter(Boolean);
        return <div key={key}>
          <InsetRow label={title} description={[row.kind&&labels[row.kind],time?formatRelativeTime(time):null,item.revision!=null?'版本 '+item.revision:null,
            row.progress!=null?row.progress+'%':null].filter(Boolean).join(' · ')}>
            <div className="flex items-center gap-2">
              {state&&<Pill tone={['unknown','disputed'].includes(state)?'amber':state==='failed'?'red':'neutral'}>{labels[state]??state}</Pill>}
              {(!!details.length||showEvidence)&&<MacButton size="sm" aria-expanded={expanded===key} onClick={()=>setExpanded(expanded===key?null:key)}>
                {expanded===key?'收起':'详情'}
              </MacButton>}
            </div>
          </InsetRow>
          {expanded===key&&!!details.length&&<p className="whitespace-pre-wrap break-words px-4 pb-3 text-[12px]">{details.join('\n')}</p>}
          {expanded===key&&showEvidence&&<MediaJobEvidence key={groupId+':'+row.id} jobId={row.id!} groupId={groupId}/> }
        </div>;
      })}
    </div>}
    {data?.nextCursor&&<div><MacButton size="sm" disabled={loading} onClick={()=>setCursor(data.nextCursor)}>加载更多</MacButton></div>}
  </div>;
}
