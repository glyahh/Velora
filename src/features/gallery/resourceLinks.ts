export type LinkTask = { url:string; kind:string; more?:string[] };

export function resource(raw:string) {
  const u=URL.parse(raw);
  if(!u || !["https:","http:"].includes(u.protocol) || u.username || u.password) return;
  const host=u.hostname.replace(/^www\./,"");
  const post=/(^|\.)(x\.com|twitter\.com)$/i.test(host) &&
    u.pathname.match(/^\/([\w]+|i\/web)\/status\/(\d+)/);
  if(post) return {
    url:"https://x.com/"+post[1]+"/status/"+post[2],key:"x:"+post[2],post:post[2],
    label:post[1]==="i/web" ? "X · "+post[2].slice(-6) : "X · @"+post[1]
  };
  const tail=u.pathname.split("/").filter(Boolean).at(-1);
  return {url:u.href,key:u.href,label:host+(tail?" · "+tail.slice(0,30):"")};
}
const urlPattern=/https?:\/\/[^\s，。；！？、（）【】「」“”<>"]+/gi;

export function inlineLinks(text:string, existing:string[] = []) {
  const seen=new Set(existing.map(url=>resource(url)?.key));
  return text.replace(urlPattern, raw=>{
    const url=raw.replace(/[.,;!]+$/,"");
    const item=resource(url);
    if(!item) return raw;
    const value=seen.has(item.key) ? "" : item.url;
    seen.add(item.key);
    return value+raw.slice(url.length);
  });
}

export function linkParts(text:string) {
  return text.split(new RegExp("("+urlPattern.source+")","gi"));
}

export function separateLinks(text:string, initial:string[] = []) {
  const links=new Map<string,string>();
  function take(raw:string) {
    const item=resource(raw);
    if(item) links.set(item.key,item.url);
    return !!item;
  }
  initial.forEach(take);
  const brief=text.replace(urlPattern,raw=>{
    const url=raw.replace(/[.,;!]+$/,"");
    return take(url) ? raw.slice(url.length) : raw;
  });
  return {brief:brief===text?text:brief.trim(),urls:Array.from(links.values())};
}
export function taskUrls(task?:LinkTask) {
  return task ? [task.url,...(task.more??[])] : [];
}
export function taskFrom(urls:string[],kind:string):LinkTask|undefined {
  return urls.length?{url:urls[0],kind,more:urls.slice(1)}:undefined;
}
export function displayTitle(name:string,urls:string[]) {
  const label=name.trim();
  return !label || URL.parse(label) || urls.some(raw=>URL.parse(raw)?.hostname===label.toLowerCase()) ? "" : label;
}
