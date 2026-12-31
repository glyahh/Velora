import { checkArtwork, createArtwork, prepareContinuity, readContinuity, sha256, type Board, type Options, type Request } from './creationIpc';
import type { Version } from './drafts';
import { CandidateError, type NativeSettings } from './nativeAgent';
import type { useGeneration } from './generation';

type Job = NonNullable<ReturnType<ReturnType<typeof useGeneration>['begin']>>;
type Input = Omit<Request, 'provider' | 'effort' | 'source' | 'examples'> & {provider:string; effort?:string};
export const methods = ['直接创作','按需复看','完成后复看','先试作'] as const;
export function methodsFor(provider:string, editing:boolean){
  return methods.slice(0,!["native","codex"].includes(provider)?1:editing?3:4);
}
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
function isCanvasFailure(reason:string) {
  return ['观察作品超时','无法在隔离画布中观察作品','画板实测尺寸不符','作品观察已结束'].includes(reason);
}

export async function createSession(input:Input, native:NativeSettings|undefined, job:Job, board:Board,
    slot:string, active:Version|undefined, method:string, share:boolean, anchor:Version|undefined=active){
  const {base} = await readContinuity(anchor ? slot : null);
  if(anchor && (base?.versionId!==anchor.id || base.sourceSha256!==await sha256(anchor.html)))
    throw Error('采用稿已变化，请重新打开');
  const replay=active && base && active.id!==base.versionId
    ? {...base,versionId:active.id,sourceSha256:await sha256(active.html)} : undefined;
  const continuity={base,replay};
  const sourceHash=replay?.sourceSha256 ?? base?.sourceSha256;
  const materials=await prepareContinuity(continuity);
  const options=optionsFor(board,method,share,sourceHash);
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
  if(result.status==='failed'){
    // Retry only an isolated local preview. Never rerun the provider or accept a failed check.
    const attempt=result.attempts.find(a=>a.tag==='draft' && !a.study);
    if(!active || !attempt || attempt.usable || attempt.html===active.html ||
       result.reason!=='没有可确认的完整稿件，已保留本轮尝试') throw Error(result.reason || '未取得可用稿件');
    const empty=attempt.views.some(v=>v.findings.includes('empty'));
    const transient=attempt.error ? isCanvasFailure(attempt.error) : empty;
    if(!transient) throw new CandidateError(attempt.error || '草稿未通过试开，原稿已保留');
    if(attempt.sha256!==await sha256(attempt.html)) throw new CandidateError('草稿内容不一致，原稿已保留');
    job.signal.throwIfAborted();
    job.progress('recheck');
    const check=await checkArtwork(input.id,attempt.html,board).catch(error=>{
      job.signal.throwIfAborted();
      // Persist only known local diagnostics, never arbitrary IPC payloads or document data.
      const reason=error instanceof Error ? error.message : String(error);
      throw new CandidateError(isCanvasFailure(reason) ? reason : '本机复查未完成，原稿已保留');
    });
    job.signal.throwIfAborted();
    if(check.id!==input.id || check.sha256!==attempt.sha256)
      throw new CandidateError('复查结果与草稿不一致，原稿已保留');
    if(!check.usable)
      throw new CandidateError(check.error || '草稿复查未通过，原稿已保留');
    // The local retry verifies rendering only. Keep the original adopted until manual review.
    result.status='pending';
    result.selected='draft';
    result.reason='已重新试开，交互待确认';
    result.attempts=result.attempts.map(a=>a===attempt ? {...a,...check,note:result.reason} : a);
  }
  if(base){
    const latest=(await readContinuity(slot)).base;
    if(result.baseSha256!==sourceHash || latest?.versionId!==base.versionId ||
       latest.sourceSha256!==base.sourceSha256 || latest.rootSha256!==base.rootSha256)throw Error('采用稿已更新，未覆盖原稿');
  }
  const work=result.attempts.find(a=>a.tag===result.selected && a.usable && !a.study);
  if(result.status!=='answer' && result.status!=='unchanged' && (!work||work.sha256!==await sha256(work.html)))
    throw Error('未获得可核对的成品稿');
  return {result,work};
}
