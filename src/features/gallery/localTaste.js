import {readContinuity,saveContinuity} from './creationIpc'
let current={auto:false,custom:'',summary:[],options:{}}
let expected=null,loaded=false
// Private local settings are never granted as a whole. Only the opted-in
// text computed for the current submission can leave the device.
export async function loadTaste(){
 const {personal}=await readContinuity()
 if(personal.text){
   const data=JSON.parse(personal.text)
   if(personal.enabled||data.format!==1||!Array.isArray(data.summary)||typeof data.custom!=='string')throw Error('偏好数据无法识别')
   current=data
 }
 expected=personal.revision
 loaded=true
}
export function readTaste(){return structuredClone(current)}
async function store(data){
 if(!loaded)throw Error('偏好尚未读入，已保留原设置')
 const text=JSON.stringify({...data,format:1})
 if(new Blob([text]).size>4096)throw Error('请缩短自定义指令')
 const saved=await saveContinuity({scope:'personal',text,enabled:false,expected})
 current=data
 expected=saved.revision
}
export function saveTaste({auto,custom,options}){
 return store({auto,custom,options,summary:current.summary})
}
// Only learn explicit durable statements from the user's submitted text.
export async function learnTaste(text){
 const data=readTaste()
 if(!data.auto)return
 for(const sentence of text.split(/[。！？!?；;\n]/)){
  const s=sentence.trim()
  if(s.length>100||/这次|这张|本次|本作|这一|仅限|暂时|比如|例如|假设|[“”「」"'<>@]|https?:|密码|密钥|\d{7}/.test(s))continue
  const m=s.match(/^(?:我(?:一直|通常|平时|一向)(?:都)?|(?:以后|今后|往后)(?:我)?(?:都)?|我(?:以后|今后)(?:都)?)(更喜欢|偏好|喜欢|不喜欢|讨厌|不要|希望|想要)(.+)$/)
  if(!m)continue
  const what=m[2].trim()
  if(!what||/但|除非|如果/.test(what))continue
  const avoid=/^(不喜欢|讨厌|不要)$/.test(m[1])
  data.summary=data.summary.filter(x=>x.what!==what)
  data.summary.push({what,avoid})
 }
 data.summary=data.summary.slice(-8)
 if(JSON.stringify(current.summary)!==JSON.stringify(data.summary))await store(data)
}
export function previewText(brief){
 const {auto,custom,summary,options}=readTaste()
 const hints=auto&&options.preferences?summary.filter(x=>!brief.includes(x.what)).map(x=>(x.avoid?'避免':'偏好')+x.what):[]
 return [brief,custom.trim()&&'自定义指令\n'+custom.trim(),hints.length?'以本次要求为准，可参考\n'+hints.join('\n'):''].filter(Boolean).join('\n\n')
}
