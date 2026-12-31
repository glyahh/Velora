import {useState,useRef,useLayoutEffect} from 'react'
import {ArrowLeft,ArrowUpRight,ArrowDownToLine,Check,ChevronRight,ChevronsLeftRight,Columns2,Copy,Feather,X,CodeXml,Plus} from 'lucide-react'
import {previewText} from './localTaste'
import {packHtml} from './packages'
import {openDraftPreview,releasePreview} from './preview'
import {exportArtwork,sha256} from './creationIpc'
import {methods as allMethods} from './createSession'
import {reportFailure,reportSuccess} from '@/components/studio/StudioNotice'

import './web.css'
function Action({icon:I,label,action,...props}){
 return <button type="button" aria-label={label} title={label} onClick={action} {...props}><I size={17}/></button>
}
function Mark({index}){
 return <svg className="w-mark" viewBox="0 0 58 36" fill="none" stroke="currentColor" strokeWidth="1.2" aria-hidden="true">
 {[0,1,2,3].map(i=><ellipse key={i} cx={29+(i-1.5)*[0,3,4,1.2][index]} cy="18" rx={index===0?10+i*2.5:16} ry={index===3?6:10} transform={'rotate('+(-23+(i-1.5)*[0,12,0,32][index])+' 29 18)'} opacity={.24+.23*i}/>)}
 <circle cx={index===0?44:29} cy={index===0?12:18} r="2.3" fill="currentColor" stroke="none"/></svg>
}
function CompareFrame({version,index,pos}){
 const [url,setUrl]=useState('')
 useLayoutEffect(()=>{
  let active=true, ticket
  packHtml(version.html).then(openDraftPreview).then(value=>{
   if(!active)return releasePreview(value)
   ticket=value;setUrl(value.url)
  }).catch(e=>{if(active)reportFailure('无法打开对照稿',e)})
  return ()=>{active=false;if(ticket)void releasePreview(ticket)}
 },[version])
 return url?<iframe inert title={'稿件 v'+version.number} sandbox="allow-scripts" style={{clipPath:index?'inset(0 0 0 '+pos+'%)':'none'}} src={url}/>:null
}
function Compare({list,close}){
 const [pos,set]=useState(53)
 const ref=useRef()
 useLayoutEffect(()=>{const el=ref.current;el.showModal();return()=>el.close()},[])
 return <dialog className="w-compare" aria-label="拖动对照" ref={ref} onCancel={close}>
 <div className="w-row"><Action label="返回编辑" icon={ArrowLeft} action={close}/><strong>对照</strong><span/></div>
 <div className="w-art">{list.map((v,i)=><CompareFrame key={v.id} version={v} index={i} pos={pos}/>)}
 <i style={{left:pos+'%'}}><ChevronsLeftRight/></i><input type="range" aria-label="对照当前稿" value={pos} onChange={e=>set(+e.target.value)}/></div>
 <div className="w-row"><span>v{list[0].number}</span><span>v{list[1].number}</span></div></dialog>
}
export function ImportWork({open,file}){

 async function load(file){
 if(!file)return
 try{
 if(file.size>24*1024*1024)throw Error('文件过大')
 const raw=await file.text(),t=document.createElement('template');t.innerHTML=raw
 const inner=t.content.querySelector('iframe[data-velora-artwork="1"]')?.getAttribute('srcdoc')
 const html=inner??raw
 await packHtml(html)
 const id=crypto.randomUUID()
 await open({name:file.name.replace(/\.html?$/i,''),versions:[{id,number:1,brief:'导入',html}],selectedVersionId:id})
 }catch(e){reportFailure('请导入独立 HTML',e)}
 }


 return <input ref={file} hidden type="file" aria-label="导入 HTML" accept=".html,.htm" onChange={e=>{load(e.target.files[0]);e.target.value=''}}/>
}
function Lens({share,toggle}){
 const [quiet,fold]=useState(false)
 useLayoutEffect(()=>{
  if(!share){fold(false);return}
  const id=setTimeout(()=>fold(true),1100)
  return ()=>clearTimeout(id)
 },[share])
 return <button type="button" role="switch" className="w-lens" aria-label="允许回传实拍" title={share?'关闭实拍回传':'允许回传实拍'} aria-checked={share} data-quiet={quiet&&share} onClick={()=>toggle(!share)}>
 <svg width="35" height="35" viewBox="-24 -24 48 48" aria-hidden="true"><circle r="22" fill="#151111" stroke="#ffffff43"/><g>{Array.from({length:6},(_,i)=><path key={i} transform={'rotate('+i*60+')'} d="M0 -18.8 A18.8 18.8 0 0 1 15.8 -10 L6 -1 L-6 -10Z" stroke="#211d1e"/>)}</g></svg>
 <span>{share?'已允许回传':'允许回传实拍'}</span><b>{share?<Check size={16}/>:<Plus size={16}/>}</b></button>
}
function TrayHeader({tab,active,leave}){
 const labels={'方式':'创作方式','编辑':'局部编辑','导出':'署名导出'}
 const version=(tab==='编辑'||tab==='导出')&&active?.number
 return <header className="w-row"><strong>{labels[tab]}</strong>
 {version&&<span>v{version}</span>}
 <Action icon={X} label="收起" action={leave}/></header>
}
function TrayActions({apply,label,icon:Icon=Check,disabled=false,tools}){
 return <footer className="w-row">{tools}<button className="w-apply" disabled={disabled} onClick={apply}><Icon size={16}/>{label}</button></footer>
}
export function WebStudio({start:tab,set,close,confirmSend,receipt,active,draft,edit,source,engine,composer,field,home,review,mode,share,toggle}){
 const [sign,signature]=useState(''),[name,rename]=useState(draft.name||'我的作品')
 const tray=useRef(null)
 const [find,query]=useState(''),[change,replace]=useState('')
 const done=()=>{close();field.current?.focus({preventScroll:true})}
 const leave=done
 useLayoutEffect(()=>{
  if(!tray.current)return
  const t=tray.current,c=composer.current
  function layout(){
   if(!home)return
   if(!c||!c.isConnected)return
   const rect=c.getBoundingClientRect()
   const below=home&&innerHeight-rect.bottom>=115
   t.dataset.below=String(below)
   const width=Math.min(rect.width,tab==='发送预演'?700:560,innerWidth-24)
   Object.assign(t.style,{width:width+'px',left:Math.min(innerWidth-width-12,Math.max(12,rect.x+(rect.width-width)/2))+'px',top:below?rect.bottom+10+'px':'auto',bottom:below?'auto':innerHeight-rect.top+10+'px',maxHeight:Math.max(86,below?innerHeight-rect.bottom-24:rect.top-24)+'px'})
  }
  function outside(e){if(!t.contains(e.target)&&!e.target.closest('[data-web-handle]'))close()}
  function escape(e){if(e.key==='Escape'&&!e.isComposing){e.preventDefault();e.stopPropagation();leave()}}
  layout()
  const observer=new ResizeObserver(layout)
  observer.observe(c);window.addEventListener('resize',layout)
  document.addEventListener('pointerdown',outside,true)
  window.addEventListener('keydown',escape,true)
  if(tab!=='发送预演')t.querySelector('button')?.focus({preventScroll:true})
  return()=>{observer.disconnect();window.removeEventListener('resize',layout);document.removeEventListener('pointerdown',outside,true);window.removeEventListener('keydown',escape,true)}
 },[tab,home])
 const earlier=draft.versions.find(v=>v.id===active?.parentId)||draft.versions.find(v=>v.id!==active?.id)
 const taking=useRef(false)
 async function take(){
 if(!active || taking.current)return
 taking.current=true
 try{
 const html=active.html,sourceSha256=await sha256(html)
 const saved=await exportArtwork({versionId:active.id,sourceSha256,html,name:name.trim(),signature:sign.trim()})
 if(saved.sourceSha256!==sourceSha256||saved.versionId!==active.id)throw Error('导出的版本不一致')
 reportSuccess('已导出到下载目录',saved.path);close()
 }catch(e){reportFailure('导出失败',e)}finally{taking.current=false}
 }
 const methods=allMethods.slice(0,!['native','codex'].includes(engine.provider)?1:active?3:4)
 async function copy(){
 try{
 const material=previewText(draft.brief)
 if(!material)return reportFailure('还没有可复制的文字')
 await navigator.clipboard.writeText(material);reportSuccess('已复制文字')
 }catch(e){reportFailure('浏览器未允许复制',e)}
 }
 async function modify(){
 try{
 if(!find||change===find||active.html.split(find).length!==2)throw Error('请填写只出现一次的原文和新内容')
 const next=active.html.replace(find,()=>change);await packHtml(next);edit(next)
 }catch(e){reportFailure('请检查原文是否唯一',e)}
 }
 if(tab==='对照'&&earlier)return <Compare list={[earlier,active]} close={()=>set('编辑')}/>
 return <section ref={tray} className="w-tray" aria-label={tab} key={tab}>
 {tab==='发送预演'?<div className="w-row w-receipt">
 <span role="status"><span className="w-dot"/>{receipt}</span>
 <div><button type="button" className="w-apply" onClick={confirmSend}>确认发送</button><button type="button" onClick={copy} title="复制要求和已启用的创作偏好" aria-label="复制要求"><Copy size={15}/></button><Action icon={X} label="返回输入" action={done}/></div>
 </div>:<>
 <TrayHeader tab={tab} active={active} leave={leave}/>
 {tab==='方式'&&<>
 <div className="w-methods">{methods.map((k,i)=><button key={k} onClick={()=>{mode(k);if(!i)toggle(false)}} aria-pressed={review===k}><Mark index={i}/>{k}</button>)}</div>
 <TrayActions apply={done} label="完成" tools={review!=='直接创作'&&<Lens share={share} toggle={toggle}/>}/>
 </>}
 {tab==='编辑'&&active&&<>
 <div className="w-inputs"><input aria-label="原文" placeholder="查找原文" value={find} onChange={e=>query(e.target.value)}/><ChevronRight size={16}/><input aria-label="新内容" placeholder="替换为" value={change} onChange={e=>replace(e.target.value)}/></div>
 <TrayActions apply={modify} disabled={!find||change===find} label="另建修订稿" icon={ArrowUpRight} tools={<div>{earlier&&<button onClick={()=>set('对照')}><Columns2 size={16}/>对照</button>}<Action icon={CodeXml} label="编辑 HTML" action={()=>source(active.html)}/></div>}/>
 </>}
 {tab==='导出'&&active&&<>
 <div className="w-inputs"><input aria-label="作品名称" maxLength={80} value={name} onChange={e=>rename(e.target.value)}/><Feather size={16}/><input placeholder="署名（可选）" aria-label="署名" maxLength={80} value={sign} onChange={e=>signature(e.target.value)}/></div>
 <TrayActions apply={take} disabled={!name.trim()} label="下载 HTML" icon={ArrowDownToLine}/>
 </>}
 </>}
 </section>
}
