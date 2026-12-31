import {readContinuity,saveContinuity} from './creationIpc'
import {isTauri} from '@tauri-apps/api/core'
import {readSetting,setting} from './catalog'
const emptyTaste = () => ({ auto: false, custom: "", summary: [], options: {} });
let current = emptyTaste();
let expected = null;
let loaded = false;

function decodeTaste(text) {
  const data = JSON.parse(text);
  const options = data?.options;
  if (data?.format !== 1 || typeof data.auto !== "boolean" || typeof data.custom !== "string" ||
      !Array.isArray(data.summary) || !data.summary.every(entry =>
        typeof entry?.what === "string" && typeof entry.avoid === "boolean") ||
      !options || typeof options !== "object" || Array.isArray(options) ||
      !Object.entries(options).every(([key, value]) => {
        if (key === "language") return ["auto", "zh", "en"].includes(value);
        if (key === "detail") return ["auto", "brief", "long"].includes(value);
        return (key === "preferences" || key === "repair") && typeof value === "boolean";
      })) throw Error("偏好数据无法识别");
  return data;
}

// Private local settings are never granted as a whole. Only the opted-in
// text computed for the current submission can leave the device.
export async function loadTaste() {
  loaded = false;
  current = emptyTaste();
  expected = null;
  if (isTauri()) {
    const { personal } = await readContinuity();
    if (personal.enabled || typeof personal.text !== "string") throw Error("偏好数据无法识别");
    if (personal.text) current = decodeTaste(personal.text);
    expected = personal.revision;
  } else {
    const text = await readSetting("personal-creation");
    if (text) current = decodeTaste(text);
  }
  loaded = true;
}
export function readTaste() {
  return structuredClone(current);
}

export function prepareTaste({ auto, custom, options }, summary = current.summary) {
  if (!loaded) throw Error("偏好尚未读入，已保留原设置");
  const text = JSON.stringify({ auto, custom, options, summary, format: 1 });
  if (new Blob([text]).size > 4096) throw Error("请缩短自定义指令");
  return { text, expected };
}

export function acceptTaste(saved) {
  current = decodeTaste(saved.text);
  expected = saved.revision;
}

export async function saveTaste(data, summary = current.summary) {
  const change = prepareTaste(data, summary);
  if (isTauri()) {
    acceptTaste(await saveContinuity({ ...change, scope: "personal", enabled: false }));
  } else {
    await setting("personal-creation", change.text);
    acceptTaste({ text: change.text, revision: null });
  }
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
 if(JSON.stringify(current.summary)!==JSON.stringify(data.summary))await saveTaste(data, data.summary)
}
export function previewText(brief, sendPreferences = current.options.preferences === true){
 const {auto,custom,summary}=readTaste()
 const hints=auto&&sendPreferences?summary.filter(x=>!brief.includes(x.what)).map(x=>(x.avoid?'避免':'偏好')+x.what):[]
 return [brief,custom.trim()&&'自定义指令\n'+custom.trim(),hints.length?'以本次要求为准，可参考\n'+hints.join('\n'):''].filter(Boolean).join('\n\n')
}
