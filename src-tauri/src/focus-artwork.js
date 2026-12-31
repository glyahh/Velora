// Presentation changes apply only to a copy. The caller must verify the result.
// Never change the drawing program or infer intent from this transformation.
function focusArtwork(){
  const plates=[...document.querySelectorAll('canvas,img,svg')].filter(x=>!x.closest('button,a')&&x.getBoundingClientRect().width>innerWidth*.24)
  if(plates.length!==1)return
  const plate=plates[0]
  let outer=plate
  const metadata='figcaption,.caption,.art-caption,.artwork-caption,.credit,.credits,footer,[data-v-caption]'
  let caption
  while(outer.parentElement){
    const neighbors=[...outer.parentElement.children].filter(x=>x!==outer&&!x.matches('style,script,template,noscript'))
    if(neighbors.length){
      if(neighbors.length!==1||!neighbors[0].matches(metadata))return
      caption=neighbors[0]
      break
    }
    outer=outer.parentElement
  }
  if(!caption||!caption.innerText.trim()||caption.querySelector('input,textarea,select,a,form,progress,meter,output,[role=alert],[role=timer],[aria-live],[contenteditable],time,[data-v-one-signature],[data-v-preserve]'))return
  const buttons=caption.querySelectorAll('button')
  if(buttons.length>1)return
  const zoom=buttons[0]
  if(zoom&&(!zoom.querySelector('svg')||!/(细看|放大|zoom|全幅|查看细节)/i.test(zoom.innerText+' '+zoom.getAttribute('aria-label'))))return
  const rect=plate.getBoundingClientRect(),box=outer.getBoundingClientRect()
  if(!rect.height||!rect.width||!box.height||!box.width)return
  const ratio=rect.width/rect.height
  const dx=box.width-rect.width,dy=box.height-rect.height
  const rest=caption.cloneNode(true)
  rest.querySelector('button')?.remove()
  if(!rest.textContent.trim()||rest.textContent.length>180)return
  if(zoom){
    const name=zoom.innerText.trim()
    if(!zoom.getAttribute('aria-label')&&name){
      zoom.setAttribute('aria-label',name)
      new MutationObserver(()=>{
        const s=zoom.textContent.trim()
        if(s)zoom.setAttribute('aria-label',s)
      }).observe(zoom,{childList:true,characterData:true,subtree:true})
    }
    zoom.dataset.vLens=''
    document.body.append(zoom)
  }
  const info=document.createElement('button')
  info.type='button'
  info.dataset.vInfo=''
  info.title='作品信息'
  info.setAttribute('aria-label','作品信息')
  info.innerHTML='<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.65"><circle cx="12" cy="12" r="9"/><path d="M10 11h2v5h2M12 7v2"/></svg>'
  caption.setAttribute('popover','auto')
  caption.dataset.vCredit=''
  info.popoverTargetElement=caption
  document.body.append(info)
  const style=document.createElement('style')
  style.textContent=[
    'html,body{margin:0!important;padding:0!important;height:100%!important}',
    '[data-v-plate]{position:fixed!important;inset:0!important;margin:auto!important;box-sizing:border-box!important;max-width:none!important;max-height:none!important}',
    '[data-v-credit]:not(:popover-open){display:none!important}',
    '[data-v-credit]:popover-open{display:block!important;position:fixed!important;inset:62px auto auto 12px!important;max-width:calc(100vw - 24px);margin:0!important;width:max-content!important;background:#fffaf0;color:#372c1d;box-shadow:0 8px 34px #24190430;border:0;border-radius:14px;padding:20px!important}',
    '[data-v-credit] :is(p,small,span,.credit){font:16px/1.6 system-ui!important;color:inherit!important;letter-spacing:normal!important}',
    'button:is([data-v-lens],[data-v-info]){position:fixed!important;top:12px!important;z-index:100!important;background:#fffaf0eb!important;color:#382e20!important;display:grid!important;place-items:center!important;gap:0!important;box-shadow:0 2px 12px #32180024;width:44px!important;height:44px!important;padding:0!important;border:none!important;border-radius:50%!important;font-size:0!important}',
    '[data-v-info]{left:12px!important}[data-v-lens]{right:12px!important}',
    'button:is([data-v-lens],[data-v-info]) svg{width:23px!important;height:23px!important}',
    '[data-v-lens] span{position:absolute!important;clip-path:inset(50%);width:1px;height:1px;overflow:hidden}',
    '[data-v-lens][aria-pressed=true] svg{display:none!important}',
    '[data-v-lens][aria-pressed=true]::after{content:"";width:18px;height:18px;background:linear-gradient(currentColor,currentColor) center/100% 2px no-repeat}'
  ].join('\n')
  outer.dataset.vPlate=''
  const sheet=new CSSStyleSheet()
  sheet.replaceSync(style.textContent)
  document.adoptedStyleSheets=[...document.adoptedStyleSheets,sheet]
  function resize(){
    const available=innerWidth-28
    const safeHeight=innerHeight-32
    const roomBetweenButtons=innerWidth-128-dx
    const withSides=Math.min(roomBetweenButtons,(safeHeight-dy)*ratio)
    const belowButtons=Math.min(available-dx,(innerHeight-dy-124)*ratio)
    const w=Math.max(withSides,belowButtons)
    outer.style.setProperty('width',(w+dx)+'px','important')
    outer.style.setProperty('height',(w/ratio+dy)+'px','important')
  }
  resize()
  window.addEventListener('resize',resize,{capture:true})
}
// Fit a single static, uncaptioned picture only. Preserve the artwork's own
// frame and natural aspect ratio. Do not make overflow disappear by clipping.
function fitArtwork(){
  const canvas=document.querySelector('canvas')
  if(!canvas)return
  const outer=canvas.closest('figure,.frame')||canvas
  const r=canvas.getBoundingClientRect(),box=outer.getBoundingClientRect()
  if(!r.width||!r.height||!box.width||!box.height)return
  const ratio=r.width/r.height
  const dx=box.width-r.width,dy=box.height-r.height
  const css=document.createElement('style')
  css.textContent='html,body{margin:0!important;padding:0!important;height:100%!important} [data-v-plate]{position:fixed!important;inset:0!important;margin:auto!important;box-sizing:border-box!important;max-width:none!important;max-height:none!important}'
  const sheet=new CSSStyleSheet()
  sheet.replaceSync(css.textContent)
  document.adoptedStyleSheets=[...document.adoptedStyleSheets,sheet]
  outer.dataset.vPlate=''
  function fit(){
    const w=Math.min(innerWidth-24-dx,(innerHeight-24-dy)*ratio)
    outer.style.setProperty('width',(w+dx)+'px','important')
    outer.style.setProperty('height',(w/ratio+dy)+'px','important')
    if(outer!==canvas){
      canvas.style.setProperty('width','100%','important')
      canvas.style.setProperty('height','auto','important')
    }
  }
  fit()
  window.addEventListener('resize',fit)
}

/*mode*/();