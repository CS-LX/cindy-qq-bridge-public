import { useEffect, useRef, useState } from 'react';
import { rpc } from '../lib/bridge';
import type { TicketItem } from '../types';
import { MacButton } from './ui';

type Batch = NonNullable<TicketItem['imageReview']>;
type Part = {mime:'image/png'|'image/jpeg';base64:string;nextOffset:number|null};
const delivery = {pending:'未发送',accepted:'QQ 已接受',not_sent:'明确未发',unknown:'送达未知'};

export function TicketImagePreview({id,batch,onReady}:{id:string;batch:Batch;onReady:(ready:boolean)=>void}){
  const [open,setOpen]=useState(false),[images,setImages]=useState<Array<string|null>>([]),[state,setState]=useState(''),
    [loaded,setLoaded]=useState<number[]>([]),[selected,setSelected]=useState<number>();
  const dialog=useRef<HTMLDialogElement>(null);
  const zoomTrigger=useRef<HTMLButtonElement>(null);
  const srcs=useRef<string[]>([]);
  useEffect(()=>{
    if(!open)return;
    let current=true;
    setState('loading');setLoaded([]);onReady(false);
    (async()=>{
      const next:Array<string|null>=[];
      for(let index=0;index<batch.count&&current;index++){
        try{
          const bytes:Uint8Array<ArrayBuffer>[]=[];
          let offset=0,mime:string='';
          for(let part=0;part<33;part++){
            const result:Part=await rpc<Part>('tickets.image_preview',{id,batchId:batch.id,index,offset});
            if(!current)return;
            mime=result.mime;
            if(!['image/png','image/jpeg'].includes(mime))throw Error('图片不可读');
            const text=atob(result.base64),out=new Uint8Array(text.length);
            for(let n=0;n<text.length;n++)out[n]=text.charCodeAt(n);
            bytes.push(out);
            if(result.nextOffset===null){
              if(offset+out.byteLength>2*1024*1024)throw Error('图片超过上限');
              const url=URL.createObjectURL(new Blob(bytes,{type:mime}));
              srcs.current.push(url);next.push(url);break;
            }
            if(result.nextOffset!==offset+out.byteLength||!out.byteLength||result.nextOffset>=2*1024*1024)throw Error('图片不完整');
            offset=result.nextOffset;
          }
          if(next.length!==index+1)next.push(null);
        }catch{next.push(null);}
      }
      if(current){setImages(next);setState(next.some(x=>!x)?'failed':'ready');}
    })();
    return ()=>{current=false;for(const url of srcs.current)URL.revokeObjectURL(url);srcs.current=[];};
  },[open,id,batch.id,batch.count]);
  useEffect(()=>{
    onReady(open&&state==='ready'&&loaded.length===batch.count);
  },[loaded,state,open,batch.count]);
  function close(){
    dialog.current?.close();setSelected(undefined);zoomTrigger.current?.focus();
  }
  function zoom(index:number,trigger:HTMLButtonElement){
    zoomTrigger.current=trigger;
    setSelected(index);dialog.current?.showModal();
  }
  return <div className="space-y-2">
    <MacButton size="sm" onClick={()=>{setOpen(!open);if(open){setLoaded([]);setImages([]);onReady(false);}}}>
      {open?'收起图片':'预览图片'} · {batch.count} 张
    </MacButton>
    {batch.delivery&&<ul className="flex flex-wrap gap-x-3 gap-y-1" aria-label="逐项送达">
      {batch.delivery.map((value,index)=><li key={index}>{index===batch.count?'公开结论':'图 '+(index+1)} · {delivery[value]}</li>)}
    </ul>}
    {open&&state==='loading'&&<p role="status">正在核对图片…</p>}
    {open&&state==='failed'&&<p role="alert">部分图片缺失、已过期或不可读取。请退回并重新交接。</p>}
    {open&&<div className="grid grid-cols-2 sm:grid-cols-4 gap-2">
      {images.map((src,index)=>src?<button key={index} type="button" className="min-w-0 rounded-lg overflow-hidden border border-[var(--c-hairline)]"
          aria-label={'查看大图 '+(index+1)} onClick={event=>zoom(index,event.currentTarget)}>
          <img className="w-full aspect-square object-contain" src={src} alt={'验收图片 '+(index+1)}
            onLoad={()=>setLoaded(previous=>previous.includes(index)?previous:[...previous,index])}
            onError={()=>{setState('failed');setLoaded(previous=>previous.filter(value=>value!==index));}}/>
        </button>:<div key={index} className="rounded-lg border border-[var(--c-hairline)] px-2 py-4">图 {index+1} 不可读取</div>)}
    </div>}
    <dialog ref={dialog} aria-label="验收图片大图" className="rounded-xl max-w-[94vw] bg-[var(--c-bg)] text-[var(--c-ink)] p-3"
      onKeyDown={event=>{if(event.key==='Escape'){event.preventDefault();close();}}}
      onClose={()=>setSelected(undefined)}>
      {selected!==undefined&&images[selected]&&<img className="max-h-[75vh] object-contain" src={images[selected]!} alt={'验收大图 '+(selected+1)} />}
      <div className="flex justify-end mt-2"><MacButton size="sm" onClick={close}>关闭大图</MacButton></div>
    </dialog>
  </div>;
}
