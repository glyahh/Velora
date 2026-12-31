import { createArtwork, prepareContinuity, readContinuity, sha256, type Board, type Options, type Request } from './creationIpc';
import type { Version } from './drafts';
import type { NativeSettings } from './nativeAgent';
import type { useGeneration } from './generation';

type Job = NonNullable<ReturnType<ReturnType<typeof useGeneration>['begin']>>;
type Input = Omit<Request, 'provider' | 'effort' | 'source' | 'examples'> & {provider:string; effort?:string};
export const methods = ['直接创作','按需复看','完成后复看','先试作'] as const;
export function optionsFor(board:Board, method:string, shareFrames:boolean, baseSha256?:string):Options {
  const origin = baseSha256 ? {scope:'edit' as const, baseSha256} : {scope:'fresh' as const};
  switch(method){
    case '直接创作': return {...origin, board, review:'direct', maxCalls:1, shareFrames:false};
    case '按需复看':
    case '完成后复看': return {...origin,board,review:method==='按需复看'?'auto':'inspect',maxCalls:2,shareFrames};
    case '先试作': if(!baseSha256)return {scope:'fresh',board,review:'study',maxCalls:2,shareFrames};
  }
  throw Error('请重新选择创作方式');
}
export function measure(el:HTMLElement|null):Board {
  if(!el || el.clientWidth<96 || el.clientHeight<96)throw Error('画板尚未就绪');
  return {width:el.clientWidth,height:el.clientHeight};
}
export async function createSession(input:Input, native:NativeSettings|undefined, job:Job, board:Board,
    slot:string, active:Version|undefined, method:string, share:boolean){
  const {base} = await readContinuity(active ? slot : null);
  if(active && (base?.versionId!==active.id || base.sourceSha256!==await sha256(active.html)))
    throw Error('采用稿已变化，请重新打开');
  const continuity={base};
  const materials=await prepareContinuity(continuity);
  const options=optionsFor(board,method,share,base?.sourceSha256);
  const request:Request={...input,provider:input.provider as Request['provider'],effort:input.effort as Request['effort'],...materials,continuity};
  job.signal.throwIfAborted();
  job.startModel();
  const result=await createArtwork(request,options,native?{endpoint:native.endpoint,useKey:native.useKey,history:''}:null,e=>{
    if(e.id!==input.id || !job.current() || job.signal.aborted) return;
    if(e.phase==='draft')job.progress('work');
    if(e.phase==='testing')job.progress(e.detail.tag==='draft'?'check':'recheck');
    if(e.phase==='review'||e.phase==='baseline')job.progress('observe');
    if(e.phase==='correcting'||e.phase==='finish')job.progress('refine');
  });
  job.signal.throwIfAborted();
  if(result.id!==input.id || result.calls.length>options.maxCalls)throw Error('创作回执不一致');
  if(result.status==='failed') throw Error(result.reason || '未取得可用稿件');
  if(base){
    const latest=(await readContinuity(slot)).base;
    if(result.baseSha256!==base.sourceSha256 || latest?.versionId!==base.versionId ||
       latest.sourceSha256!==base.sourceSha256 || latest.rootSha256!==base.rootSha256)throw Error('采用稿已更新，未覆盖原稿');
  }
  const work=result.attempts.find(a=>a.tag===result.selected && a.usable && !a.study);
  if(result.status!=='answer' && result.status!=='unchanged' && (!work||work.sha256!==await sha256(work.html)))
    throw Error('未获得可核对的成品稿');
  return {result,work};
}
