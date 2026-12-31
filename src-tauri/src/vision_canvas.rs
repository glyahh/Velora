//! One offscreen WebView2 controller per disposable preview. Only its own
//! compositor and virtual input stream are accessible through these commands.
use crate::{windows_preview::NO_DIRECT_NETWORK, Studio};
use serde::{Deserialize, Serialize};
use serde_json::{json, Value};
use std::{cell::RefCell, collections::HashMap, time::Duration};
use tauri::{Manager, State, Url, WebviewWindow};
use tokio::{
    sync::oneshot,
    time::{sleep, sleep_until, timeout, Instant},
};
use webview2_com::{
    take_pwstr, AddScriptToExecuteOnDocumentCreatedCompletedHandler,
    CallDevToolsProtocolMethodCompletedHandler, CreateCoreWebView2ControllerCompletedHandler,
    DownloadStartingEventHandler, Microsoft::Web::WebView2::Win32::*,
    MoveFocusRequestedEventHandler, NavigationCompletedEventHandler,
    NavigationStartingEventHandler, NewWindowRequestedEventHandler,
    PermissionRequestedEventHandler, WebResourceRequestedEventHandler,
};
use windows::Win32::Foundation::{HWND, RECT};
use windows_core::{Interface, HSTRING, PWSTR};

const HEIGHT: i32 = 690;
const CLOSED: &str = "作品观察已结束";
const FAILED: &str = "无法在隔离画布中观察作品";
type Result<T> = std::result::Result<T, String>;

#[derive(Deserialize)]
#[serde(tag = "kind", rename_all = "lowercase")]
pub enum Command {
    Open { url: String, width: i32 },
    Capture,
    Inspect,
    Act { action: Action },
    Close,
}

#[derive(Clone, Copy, Deserialize, Serialize)]
#[serde(rename_all = "lowercase")]
enum Gesture {
    Click,
    Hover,
    Drag,
    Scroll,
    Type,
    Key,
    Wait,
    Stop,
}

#[derive(Clone, Deserialize, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Action {
    kind: Gesture,
    target: Option<String>,
    pub(crate) expected: Option<String>,
    x: Option<f64>,
    y: Option<f64>,
    to_x: Option<f64>,
    to_y: Option<f64>,
    dy: Option<i32>,
    text: Option<String>,
    key: Option<String>,
    ms: Option<u64>,
}

// COM handles never cross the owning UI apartment. A reserved slot also
// allows cancellation to win if controller creation has not completed yet.
struct Canvas {
    size: (i32, i32),
    controller: Option<ICoreWebView2Controller>,
}

impl Drop for Canvas {
    fn drop(&mut self) {
        if let Some(c) = self.controller.take() {
            unsafe {
                let _ = c.Close();
            }
        }
    }
}

thread_local! {
    static CANVASES: RefCell<HashMap<String,Canvas>> = RefCell::default();
}

fn configure(
    env: ICoreWebView2Environment,
    controller: &ICoreWebView2Controller,
    url: String,
    size: (i32, i32),
    ready: oneshot::Sender<()>,
) -> windows_core::Result<()> {
    unsafe {
        let quality = controller.cast::<ICoreWebView2Controller3>()?;
        quality.SetShouldDetectMonitorScaleChanges(false)?;
        quality.SetRasterizationScale(1.0)?;
        controller.SetBounds(RECT {
            left: -size.0 - 5000,
            right: -5000,
            top: 0,
            bottom: size.1,
        })?;
        controller.SetIsVisible(true)?;
        controller.add_MoveFocusRequested(
            &MoveFocusRequestedEventHandler::create(Box::new(|_, args| {
                if let Some(args) = args {
                    args.SetHandled(true)?;
                }
                Ok(())
            })),
            &mut 0,
        )?;
        let web = controller.CoreWebView2()?;
        let settings = web.Settings()?;
        settings.SetAreHostObjectsAllowed(false)?;
        settings.SetIsWebMessageEnabled(false)?;
        settings.SetAreDefaultScriptDialogsEnabled(false)?;
        settings.SetAreDefaultContextMenusEnabled(false)?;
        settings.SetIsBuiltInErrorPageEnabled(false)?;
        settings.SetIsStatusBarEnabled(false)?;
        settings
            .cast::<ICoreWebView2Settings4>()?
            .SetIsGeneralAutofillEnabled(false)?;
        settings
            .cast::<ICoreWebView2Settings4>()?
            .SetIsPasswordAutosaveEnabled(false)?;
        web.cast::<ICoreWebView2_8>()?.SetIsMuted(true)?;

        let resource_prefix = Url::parse(&url)
            .and_then(|u| u.join("./"))
            .map_err(|_| windows_core::Error::empty())?
            .to_string();
        web.cast::<ICoreWebView2_22>()?
            .AddWebResourceRequestedFilterWithRequestSourceKinds(
                &HSTRING::from("*"),
                COREWEBVIEW2_WEB_RESOURCE_CONTEXT_ALL,
                COREWEBVIEW2_WEB_RESOURCE_REQUEST_SOURCE_KINDS_ALL,
            )?;
        web.add_WebResourceRequested(
            &WebResourceRequestedEventHandler::create(Box::new(move |_, args| {
                if let Some(args) = args {
                    let mut raw = PWSTR::null();
                    args.Request()?.Uri(&mut raw)?;
                    let uri = take_pwstr(raw);
                    if !uri.starts_with(&resource_prefix) && !uri.starts_with("data:image/") {
                        let deny = env.CreateWebResourceResponse(
                            None,
                            403,
                            &HSTRING::from("Forbidden"),
                            &HSTRING::from("Cache-Control: no-store"),
                        )?;
                        args.SetResponse(&deny)?;
                    }
                }
                Ok(())
            })),
            &mut 0,
        )?;
        let mut initial = true;
        web.add_NavigationStarting(
            &NavigationStartingEventHandler::create(Box::new(move |_, args| {
                if let Some(args) = args {
                    let mut raw = PWSTR::null();
                    args.Uri(&mut raw)?;
                    let uri = take_pwstr(raw);
                    if !initial || uri != url {
                        args.SetCancel(true)?;
                    } else {
                        initial = false;
                    }
                }
                Ok(())
            })),
            &mut 0,
        )?;
        web.add_FrameNavigationStarting(
            &NavigationStartingEventHandler::create(Box::new(|_, args| {
                if let Some(args) = args {
                    args.SetCancel(true)?;
                }
                Ok(())
            })),
            &mut 0,
        )?;
        web.add_NewWindowRequested(
            &NewWindowRequestedEventHandler::create(Box::new(|_, args| {
                if let Some(args) = args {
                    args.SetHandled(true)?;
                }
                Ok(())
            })),
            &mut 0,
        )?;
        web.add_PermissionRequested(
            &PermissionRequestedEventHandler::create(Box::new(|_, args| {
                if let Some(args) = args {
                    args.SetState(COREWEBVIEW2_PERMISSION_STATE_DENY)?;
                }
                Ok(())
            })),
            &mut 0,
        )?;
        web.cast::<ICoreWebView2_4>()?.add_DownloadStarting(
            &DownloadStartingEventHandler::create(Box::new(|_, args| {
                if let Some(args) = args {
                    args.SetHandled(true)?;
                    args.SetCancel(true)?;
                }
                Ok(())
            })),
            &mut 0,
        )?;
        web.AddScriptToExecuteOnDocumentCreated(
            &HSTRING::from(NO_DIRECT_NETWORK),
            &AddScriptToExecuteOnDocumentCreatedCompletedHandler::create(Box::new(
                move |result, _| {
                    result?;
                    let _ = ready.send(());
                    Ok(())
                },
            )),
        )?;
        Ok(())
    }
}

fn begin(
    env: ICoreWebView2Environment,
    parent: HWND,
    id: String,
    url: String,
    size: (i32, i32),
    ready: oneshot::Sender<()>,
) -> windows_core::Result<()> {
    unsafe {
        let env10 = env.cast::<ICoreWebView2Environment10>()?;
        let options = env10.CreateCoreWebView2ControllerOptions()?;
        options.SetProfileName(&HSTRING::from("VeloraObservation"))?;
        options.SetIsInPrivateModeEnabled(true)?;
        let completion =
            CreateCoreWebView2ControllerCompletedHandler::create(Box::new(move |result, child| {
                result?;
                if let Some(child) = child {
                    if !CANVASES.with(|slots| slots.borrow().contains_key(&id)) {
                        return child.Close();
                    }
                    if let Err(e) = configure(env, &child, url, size, ready) {
                        let _ = child.Close();
                        return Err(e);
                    }
                    CANVASES.with(|slots| {
                        if let Some(slot) = slots.borrow_mut().get_mut(&id) {
                            slot.controller = Some(child);
                        }
                    });
                }
                Ok(())
            }));
        env10.CreateCoreWebView2ControllerWithOptions(parent, &options, &completion)
    }
}

async fn receive<T>(rx: oneshot::Receiver<T>) -> Result<T> {
    timeout(Duration::from_secs(8), rx)
        .await
        .map_err(|_| "观察作品超时")?
        .map_err(|_| FAILED.to_owned())
}

struct Viewer<'a> {
    window: &'a WebviewWindow,
    session: &'a str,
}

const INSPECT: &str = r##"(async () => {
  const norm = s => (s || "").trim().replace(/\s+/g, " ").slice(0, 120);
  const label = el => norm(el.getAttribute("aria-label")) ||
    norm(Array.from(el.labels || [], node => node.innerText).join(" ")) ||
    norm(el.innerText) || norm(el.getAttribute("title"));
  const selector = "[data-v-check],button,input,textarea,select,summary,[role],[tabindex],canvas,svg,[aria-label]";
  const elements = Array.from(document.querySelectorAll(selector)).slice(0, 128);
  const ids = new Set(elements.map(el => el.getAttribute("data-v-check")?.trim().split(/\s+/)[1]?.replace(/^#/, "")).filter(Boolean));
  const visible = el => {
    const r = el.getBoundingClientRect();
    return r.width > 0 && r.height > 0 && r.bottom > 0 && r.right > 0 && r.top < innerHeight && r.left < innerWidth &&
      el.checkVisibility({opacityProperty:true, visibilityProperty:true});
  };
  const outputs = Array.from(document.querySelectorAll("output[for]"));
  const reading = el => {
    if (!el.id || !(el instanceof HTMLInputElement)) return;
    const linked = outputs.filter(out => out.htmlFor.contains(el.id));
    if (!linked.length) return;
    const value = norm(el.getAttribute("aria-valuetext"));
    const matches = linked.filter(out => visible(out) && (!value || norm(out.innerText) === value));
    return matches.length === 1 ? norm(matches[0].innerText) : null;
  };
  const items = elements.filter(el => visible(el) && !el.closest("a,area,:disabled,[inert],[aria-disabled=true],[data-v-manual]")).map(el => {
    const r = el.getBoundingClientRect();
    const left = Math.max(0,r.left), right = Math.min(innerWidth,r.right);
    const top = Math.max(0,r.top), bottom = Math.min(innerHeight,r.bottom);
    const hit = document.elementFromPoint((left+right)/2,(top+bottom)/2);
    const region = el.parentElement?.closest("section,fieldset,nav,article,form,[role=group]");
    return {
      id: norm(el.id), role: norm(el.getAttribute("role") || el.localName), name: label(el),
      caption: norm(el.innerText), reading: reading(el),
      outputs: (el.getAttribute("aria-controls") || "").split(/\s+/)
        .filter(key => document.getElementById(key) instanceof HTMLOutputElement),
      region: norm(region?.getAttribute("aria-label") || region?.id || region?.querySelector("legend,h1,h2,h3")?.innerText),
      check: norm(el.getAttribute("data-v-check")), hit: el.contains(hit),
      left:left*1000/innerWidth, top:top*1000/innerHeight,
      width:(right-left)*1000/innerWidth, height:(bottom-top)*1000/innerHeight
    };
  });
  const pixels = el => {
    if (!(el instanceof HTMLCanvasElement) || !el.width || !el.height) return;
    try {
      const sample = document.createElement("canvas");
      sample.width = sample.height = 24;
      const ctx = sample.getContext("2d");
      ctx.drawImage(el, 0, 0, 24, 24);
      return btoa(String.fromCharCode(...ctx.getImageData(0, 0, 24, 24).data));
    } catch { return; }
  };
  const shapeCount = el => {
    const nodes = el.querySelectorAll("path,polygon,polyline,rect,circle,ellipse,line");
    if (!nodes.length || nodes.length > 4096) return;
    let count = 0;
    for (const node of nodes) {
      if (node instanceof SVGGeometryElement && !node.closest("defs,clipPath,mask,pattern,symbol,marker") &&
          node.checkVisibility({opacityProperty:true,visibilityProperty:true})) count++;
    }
    return count;
  };
  const results = [];
  for (const item of items) for (const key of item.outputs) ids.add(key);
  for (const id of ids) {
    const el = document.getElementById(id);
    if (el && visible(el)) {
      const r = el.getBoundingClientRect();
      results.push({id, text:norm(el.innerText ?? el.textContent), x:r.x, y:r.y, pixels:pixels(el), shapes:shapeCount(el)});
    }
  }
  const scrollW = document.documentElement.scrollWidth;
  const scrollH = Math.max(document.documentElement.scrollHeight, document.body?.scrollHeight || 0);
  const straddleClipped = [];
  const seenText = new Set();
  const walker = document.createTreeWalker(document.body, NodeFilter.SHOW_TEXT);
  for (let node = walker.nextNode(); node && straddleClipped.length < 6; node = walker.nextNode()) {
    const txt = norm(node.nodeValue);
    const el = node.parentElement;
    if (!txt || !el || seenText.has(el)) continue;
    seenText.add(el);
    const st = getComputedStyle(el);
    if (st.display === "none" || st.visibility === "hidden" || parseFloat(st.opacity) < 0.05 ||
        st.clip === "rect(0px, 0px, 0px, 0px)" || st.clipPath === "inset(50%)") continue;
    const rng = document.createRange();
    rng.selectNodeContents(node);
    const r = rng.getBoundingClientRect();
    if (r.width > 1 && r.height > 1 && r.top < innerHeight - 2 && r.bottom > innerHeight + 2) {
      straddleClipped.push({ text: txt.slice(0, 36), clipPx: Math.round(r.bottom - innerHeight) });
    }
  }
  // Layout is observed in the disposable WebView only. Never infer that
  // decorative text may be moved just from its size, class, or placement.
  const measure = async () => {
    const root = document.scrollingElement || document.documentElement;
    const drawn = el => {
      if (!el?.checkVisibility({opacityProperty:true,visibilityProperty:true})) return false;
      const r = el.getBoundingClientRect();
      return r.width > 0 && r.height > 0;
    };
    const inside = r => r.top >= -1 && r.left >= -1 && r.bottom <= innerHeight + 1 && r.right <= innerWidth + 1;
    const reached = (el,r) => el.contains(document.elementFromPoint(r.x+r.width/2,r.y+r.height/2));
    const active = "button,a,input,select,textarea,[role=button],[role=link],summary,[contenteditable]";
    const plates = Array.from(document.querySelectorAll("canvas,img,svg")).filter(el => {
      if (el.closest(active) || !drawn(el)) return false;
      const r = el.getBoundingClientRect();
      return r.width >= innerWidth*.24 && r.height >= innerHeight*.28;
    });
    const controls = Array.from(document.querySelectorAll("button,[role=button]")).filter(drawn);
    const metadata = "figcaption,.caption,.art-caption,.artwork-caption,.credit,.credits,footer,[data-v-caption]";
    const metas = Array.from(document.querySelectorAll(metadata)).filter(el => !el.parentElement?.closest(metadata) && drawn(el));
    const meta = metas.length === 1 ? metas[0] : null;
    const lens = controls.find(el => el.hasAttribute("data-v-lens")) ||
      (controls.length === 1 && meta?.contains(controls[0]) && controls[0].querySelector("svg") &&
       /细看|放大|zoom|全幅|查看细节/i.test(label(controls[0])) ? controls[0] : null);
    const credit = document.querySelector("[data-v-credit]");
    const creditOpen = drawn(credit) && inside(credit.getBoundingClientRect()) &&
      credit.scrollHeight <= credit.clientHeight + 1 && credit.scrollWidth <= credit.clientWidth + 1;
    const info = controls.find(el => el.hasAttribute("data-v-info"));
    const usable = el => !!el && !el.matches(":disabled,[aria-disabled=true]") && visible(el) &&
      reached(el,el.getBoundingClientRect());
    const zoomRect = usable(lens) ? lens.getBoundingClientRect() : null;
    const row = {
      width:innerWidth, height:innerHeight, extraX:Math.max(0,root.scrollWidth-innerWidth),
      extraY:Math.max(0,root.scrollHeight-innerHeight), count:plates.length,
      buttons:controls.length, info:usable(info), creditOpen,
      creditText:creditOpen ? credit.innerText.trim().slice(0,512) : "",
      zoom:!!lens, zoomReachable:!!zoomRect, zoomTarget:lens ? label(lens) : "",
      zoomX:zoomRect ? Math.floor(zoomRect.x+zoomRect.width/2)*1000/(innerWidth-1) : null,
      zoomY:zoomRect ? Math.floor(zoomRect.y+zoomRect.height/2)*1000/(innerHeight-1) : null,
      cutButtons:0, obstructed:0, reachable:[], bitmap:null, flat:null
    };
    for (const el of controls) {
      const r = el.getBoundingClientRect();
      const center = reached(el,r);
      if (r.top >= 0 && r.top < innerHeight-1 && r.bottom > innerHeight+2) row.cutButtons++;
      if (!el.disabled && visible(el) && !center && inside(r)) row.obstructed++;
      if (row.reachable.length < 128) row.reachable.push({
        id:[norm(el.id),norm(el.getAttribute("aria-label")),norm(el.innerText)].join("/"),
        whole:inside(r) && center
      });
    }
    if (controls.length > row.reachable.length) row.reachable = [];
    if (plates.length !== 1) return row;
    const plate = plates[0], box = plate.getBoundingClientRect();
    let left=0, top=0, right=innerWidth, bottom=innerHeight;
    for (let el=plate.parentElement; el && el!==document.body; el=el.parentElement) {
      const css=getComputedStyle(el), clip=el.getBoundingClientRect();
      if (css.overflowX!=="visible") { left=Math.max(left,clip.left); right=Math.min(right,clip.right); }
      if (css.overflowY!=="visible") { top=Math.max(top,clip.top); bottom=Math.min(bottom,clip.bottom); }
    }
    Object.assign(row, {
      plate:plate.localName, aria:plate.getAttribute("aria-label") || plate.getAttribute("alt") || "",
      pageTitle:document.title.slice(0,180), box:{x:box.x,y:box.y,w:box.width,h:box.height},
      clipped:Math.max(0,Math.round(Math.max(left-box.left,top-box.top,box.right-right,box.bottom-bottom))),
      overlap:0, outside:0, sizes:[], text:[], caption:!!meta,
      heading:meta?.querySelector("h1,h2")?.innerText.trim().slice(0,180) || "",
      fitted:!!plate.closest("[data-v-plate]"),
      prevented:!!plate.closest("[aria-hidden=true]") || !!document.querySelector("[data-v-focus-copy]"),
      hazard:!!document.querySelector("form,input,textarea,select,a,output,progress,meter,audio,video,dialog,[role=alert],[role=timer],[role=status],[aria-live],[contenteditable],time,[data-v-one-signature],[data-v-preserve],[itemprop=author],[rel=license]")
    });
    const words = document.createTreeWalker(document.body,NodeFilter.SHOW_TEXT);
    for (let node=words.nextNode();node;node=words.nextNode()) {
      const el=node.parentElement, content=node.textContent.trim();
      if (!content || !el || el.closest(active+",script,style,svg,canvas,template,noscript,[hidden]")) continue;
      if (!el.checkVisibility({opacityProperty:true,visibilityProperty:true})) continue;
      const css=getComputedStyle(el);
      if (!parseFloat(css.fontSize) || /^rgba\(.+, 0\)$/.test(css.color)) continue;
      const range=document.createRange();
      range.selectNodeContents(node);
      const r=range.getBoundingClientRect();
      if (r.width<=1 || r.height<=1) continue;
      if (!meta?.contains(node)) row.outside++;
      if (r.left<box.right-1 && r.right>box.left+1 && r.top<box.bottom-1 && r.bottom>box.top+1) row.overlap++;
      if (row.text.length>=12 || content.length>180) row.hazard=true;
      if (row.text.length>=12) break;
      row.text.push(content.slice(0,181));
      row.sizes.push(Math.round(parseFloat(css.fontSize)));
    }
    // Compare the entire backing store, not scaled JPEGs or the 24 px
    // feedback sample. An unavailable, tainted or oversized plate stays unknown.
    if (plate.localName==="canvas" && document.querySelectorAll("canvas").length===1 &&
        plate.width && plate.height && plate.width*plate.height<=9000000) {
      try {
        const ctx=plate.getContext("2d");
        if (ctx && crypto.subtle) {
          const data=ctx.getImageData(0,0,plate.width,plate.height).data;
          const pixels=new Uint32Array(data.buffer);
          const digest=await crypto.subtle.digest("SHA-256",data);
          row.bitmap=[plate.width,plate.height,Array.from(new Uint8Array(digest),b=>b.toString(16).padStart(2,"0")).join("")].join(":");
          row.flat=pixels.every(v=>v===pixels[0]);
        }
      } catch {}
    }
    return row;
  };
  return {items, results, layout:await measure(), text:document.body.innerText.slice(0,4096),
    viewport: {
      width: innerWidth, height: innerHeight, scrollW, scrollH,
      overflowX: Math.max(0, scrollW - innerWidth),
      overflowY: Math.max(0, scrollH - innerHeight),
      straddleClipped,
    },
    empty: !document.body.innerText.trim() && !Array.from(document.body.children).some(visible)};
})()"##;

// The target is a JSON string argument, never source code or a CSS selector.
// Exact matches must be unique even if only one candidate can currently be hit.
const TARGET: &str = r##"(target => {
  const norm = s => (s || "").trim().replace(/\s+/g," ");
  const name = norm(target);
  if (!name) return null;
  const controls = document.querySelectorAll("button,input,textarea,select,summary,[role=button],[role=slider],[role=switch],[role=checkbox],[data-v-check],canvas");
  let chosen;
  for (const el of controls) {
    if (!el.checkVisibility({opacityProperty:true,visibilityProperty:true})) continue;
    if (norm(el.getAttribute("aria-label"))!==name && norm(el.innerText)!==name &&
        norm(Array.from(el.labels || [],n=>n.innerText).join(" "))!==name) continue;
    const r=el.getBoundingClientRect();
    if (!r.width || !r.height) continue;
    if (chosen || el.closest("a,area,:disabled,[inert],[aria-disabled=true],[data-v-manual]")) return null;
    const x=Math.floor(r.x+r.width/2), y=Math.floor(r.y+r.height/2);
    if (!el.contains(document.elementFromPoint(x,y))) return null;
    chosen=[x*1000/(innerWidth-1), y*1000/(innerHeight-1)];
  }
  return chosen || null;
})"##;

// Runs in an isolated CDP world on a fresh controller. Bound text is data,
// and no public IPC endpoint accepts an expression.
const BEGIN_STEP: &str = r##"((kind,expected) => {
  const events={click:"click",hover:"pointermove",drag:"pointerdown",scroll:"wheel",key:"keydown",type:"input"};
  const event=events[kind];
  let hit=kind==="wait" ? "wait" : null;
  const record=e=>{
    if (!e.isTrusted || hit!==null) return;
    const el=e.target.closest?.("button,input,select,textarea,summary,[role],[data-v-check],canvas") || e.target;
    const short=s=>(s||"").trim().replace(/\s+/g," ").slice(0,100);
    if (!el.localName) return;
    const name=short(el.getAttribute("aria-label")) || (el.localName==="button" && !el.isContentEditable ? short(el.innerText) : "");
    hit=JSON.stringify([el.localName,short(el.id),short(el.getAttribute("role")),name]);
  };
  const presence=()=>{
    const walker=document.createTreeWalker(document.body,NodeFilter.SHOW_TEXT);
    let hidden=false;
    for (let node=walker.nextNode();node;node=walker.nextNode()) {
      const el=node.parentElement, offset=node.nodeValue.indexOf(expected);
      if (!el || offset<0 || el.closest("script,style,noscript,canvas,template")) continue;
      if (!el.checkVisibility({opacityProperty:true,visibilityProperty:true})) continue;
      const range=document.createRange();
      range.setStart(node,offset);
      range.setEnd(node,offset+expected.length);
      const r=range.getBoundingClientRect();
      if (!r.width || !r.height) continue;
      const top=document.elementFromPoint(r.x+r.width/2,r.y+r.height/2);
      if (r.x>=-1 && r.y>=-1 && r.right<=innerWidth+1 && r.bottom<=innerHeight+1 &&
          (el.contains(top) || (getComputedStyle(el).pointerEvents==="none" && top?.contains(el)))) return "visible";
      hidden=true;
    }
    return hidden ? "offscreen" : "absent";
  };
  const before=expected ? presence() : null;
  if (event) addEventListener(event,record,true);
  globalThis.finishStep=()=>{
    if (event) removeEventListener(event,record,true);
    delete globalThis.finishStep;
    const state={hit,received:hit!==null};
    if (expected) {
      const after=presence();
      state.expectedResult=!state.received || before!=="absent" || after==="offscreen"
        ? "unknown" : after==="visible" ? "observed" : "missed";
    }
    return state;
  };
  return true;
})"##;

impl Viewer<'_> {
    async fn in_view<T: Send + 'static>(
        &self,
        run: impl FnOnce(ICoreWebView2, (i32, i32), oneshot::Sender<T>) -> windows_core::Result<()>
            + Send
            + 'static,
    ) -> Result<T> {
        let id = self.session.to_owned();
        let (tx, rx) = oneshot::channel();
        self.window
            .run_on_main_thread(move || {
                let state = CANVASES.with(|slots| {
                    let slots = slots.borrow();
                    let slot = slots.get(&id)?;
                    Some((slot.controller.clone()?, slot.size))
                });
                if let Some((controller, size)) = state {
                    if let Ok(web) = unsafe { controller.CoreWebView2() } {
                        let _ = run(web, size, tx);
                    }
                }
            })
            .map_err(|_| CLOSED)?;
        receive(rx).await
    }
    async fn open(&self, url: String, size: (i32, i32), reduced: bool) -> Result<()> {
        let id = self.session.to_owned();
        let entry = url.clone();
        let (tx, rx) = oneshot::channel();
        self.window
            .with_webview(move |handle| unsafe {
                if !CANVASES.with(|slots| {
                    let mut slots = slots.borrow_mut();
                    if tx.is_closed() || slots.contains_key(&id) || slots.len() >= 3 {
                        return false;
                    }
                    slots.insert(
                        id.clone(),
                        Canvas {
                            size,
                            controller: None,
                        },
                    );
                    true
                }) {
                    return;
                }
                let mut parent = HWND::default();
                if handle.controller().ParentWindow(&mut parent).is_ok() {
                    let _ = begin(handle.environment().clone(), parent, id, entry, size, tx);
                }
            })
            .map_err(|_| FAILED)?;
        receive(rx).await?;
        self.call(
            "Emulation.setDeviceMetricsOverride",
            json!({"width":size.0,"height":size.1,"deviceScaleFactor":1,"mobile":false}),
        )
        .await?;
        if reduced {
            self.call(
                "Emulation.setEmulatedMedia",
                json!({"features":[{"name":"prefers-reduced-motion","value":"reduce"}]}),
            )
            .await?;
        }
        self.call(
            "Emulation.setFocusEmulationEnabled",
            json!({"enabled":true}),
        )
        .await?;
        self.call(
            "Page.setInterceptFileChooserDialog",
            json!({"enabled":true}),
        )
        .await?;
        self.in_view(move |web, _, tx| unsafe {
            let mut sender = Some(tx);
            web.add_NavigationCompleted(
                &NavigationCompletedEventHandler::create(Box::new(move |_, args| {
                    let mut success = windows_core::BOOL::default();
                    if let Some(args) = args {
                        args.IsSuccess(&mut success)?;
                    }
                    if let Some(tx) = sender.take() {
                        let _ = tx.send(success.as_bool());
                    }
                    Ok(())
                })),
                &mut 0,
            )?;
            web.Navigate(&HSTRING::from(url))
        })
        .await?
        .then_some(())
        .ok_or(FAILED)?;
        sleep(Duration::from_millis(420)).await;
        Ok(())
    }
    fn release(&self) -> Result<oneshot::Receiver<()>> {
        let id = self.session.to_owned();
        let (tx, rx) = oneshot::channel();
        self.window
            .run_on_main_thread(move || {
                let removed = CANVASES.with(|slots| slots.borrow_mut().remove(&id));
                drop(removed);
                let _ = tx.send(());
            })
            .map_err(|_| CLOSED)?;
        Ok(rx)
    }
    async fn close(&self) -> Result<()> {
        receive(self.release()?).await
    }
    // The host exposes only typed gestures, not a general protocol bridge.
    async fn call(&self, method: &'static str, params: Value) -> Result<Value> {
        let raw = self
            .in_view(move |web, _, tx| unsafe {
                web.CallDevToolsProtocolMethod(
                    &HSTRING::from(method),
                    &HSTRING::from(params.to_string()),
                    &CallDevToolsProtocolMethodCompletedHandler::create(Box::new(
                        move |result, value| {
                            result?;
                            let _ = tx.send(value);
                            Ok(())
                        },
                    )),
                )
            })
            .await?;
        serde_json::from_str(&raw).map_err(|_| FAILED.to_owned())
    }
    async fn isolated_world(&self) -> Result<i64> {
        let tree = self.call("Page.getFrameTree", json!({})).await?;
        let frame = tree["frameTree"]["frame"]["id"].as_str().ok_or(FAILED)?;
        let context = self
            .call(
                "Page.createIsolatedWorld",
                json!({"frameId":frame,"worldName":"VeloraObservation"}),
            )
            .await?;
        context["executionContextId"]
            .as_i64()
            .ok_or_else(|| FAILED.into())
    }
    async fn evaluate(&self, expression: &str, context: Option<i64>) -> Result<Value> {
        let mut params = json!({"expression":expression,"returnByValue":true,"awaitPromise":true});
        if let Some(id) = context {
            params["contextId"] = json!(id);
        }
        let mut response = self.call("Runtime.evaluate", params).await?;
        if response.get("exceptionDetails").is_some() {
            return Err(FAILED.into());
        }
        Ok(response["result"]["value"].take())
    }
    async fn inspect(&self) -> Result<String> {
        let mut state = self.evaluate(INSPECT, None).await?;
        // Old callers may forward their report to a model. Local measurements
        // are only consumed by the Rust probe, never added to that payload.
        state.as_object_mut().ok_or(FAILED)?.remove("layout");
        Ok(state.to_string())
    }
    async fn sample(&self, context: i64, size: (i32, i32), frame: &str) -> Result<Value> {
        let mut state = self.evaluate(INSPECT, Some(context)).await?;
        if state["viewport"]["width"] != size.0
            || state["viewport"]["height"] != size.1
            || !state["layout"].is_object()
        {
            return Err("画板实测尺寸不符".into());
        }
        // A changing animation may look like a successful interaction. Take
        // an idle sample without freezing the work or altering the first shot.
        state["layout"]["stable"] = json!(self.capture_after(120).await? == frame);
        Ok(state)
    }
    async fn capture(&self) -> Result<String> {
        use base64::{engine::general_purpose::STANDARD, Engine};
        use webview2_com::{
            CapturePreviewCompletedHandler,
            Microsoft::Web::WebView2::Win32::COREWEBVIEW2_CAPTURE_PREVIEW_IMAGE_FORMAT_JPEG,
        };
        use windows::Win32::System::Com::{
            StructuredStorage::CreateStreamOnHGlobal, STREAM_SEEK_END, STREAM_SEEK_SET,
        };
        let bytes = self
            .in_view(move |web, _, send| unsafe {
                let Ok(stream) = CreateStreamOnHGlobal(Default::default(), true) else {
                    return Err(windows_core::Error::empty());
                };
                let buffer = stream.clone();
                let completed = CapturePreviewCompletedHandler::create(Box::new(move |status| {
                    status?;
                    let mut length = 0;
                    buffer.Seek(0, STREAM_SEEK_END, Some(&mut length))?;
                    if length == 0 || length > 2304 * 1024 {
                        return Ok(());
                    }
                    buffer.Seek(0, STREAM_SEEK_SET, None)?;
                    let mut image = vec![0u8; length as usize];
                    let mut read = 0;
                    buffer
                        .Read(image.as_mut_ptr().cast(), length as u32, Some(&mut read))
                        .ok()?;
                    if read as u64 == length {
                        let _ = send.send(image);
                    }
                    Ok(())
                }));
                web.CapturePreview(
                    COREWEBVIEW2_CAPTURE_PREVIEW_IMAGE_FORMAT_JPEG,
                    &stream,
                    &completed,
                )
            })
            .await?;
        Ok(format!("data:image/jpeg;base64,{}", STANDARD.encode(bytes)))
    }
    async fn pointer(&self, kind: &str, x: i32, y: i32, down: bool) -> Result<()> {
        let moved = kind == "mouseMoved";
        self.call(
            "Input.dispatchMouseEvent",
            json!({
                "type":kind,"x":x,"y":y,"button":if moved && !down {"none"}else{"left"},
                "buttons":if down {1}else{0},"clickCount":i32::from(!moved),
            }),
        )
        .await?;
        Ok(())
    }
    async fn click(&self, x: i32, y: i32) -> Result<()> {
        self.pointer("mouseMoved", x, y, false).await?;
        self.pointer("mousePressed", x, y, true).await?;
        self.pointer("mouseReleased", x, y, false).await
    }
    async fn act(&self, a: Action) -> Result<Vec<String>> {
        let size = self
            .in_view(|_, size, tx| {
                let _ = tx.send(size);
                Ok(())
            })
            .await?;
        let point = || xy(size, a.x, a.y);
        let mut frames = Vec::with_capacity(5);
        let mut first = 75;
        match a.kind {
            Gesture::Click => {
                let (x, y) = point()?;
                if let Some(ms) = a.ms.filter(|ms| *ms > 0) {
                    let hold = Duration::from_millis(ms.clamp(100, 1800));
                    self.pointer("mouseMoved", x, y, false).await?;
                    self.pointer("mousePressed", x, y, true).await?;
                    let release = Instant::now() + hold;
                    sleep(hold / 2).await;
                    frames.push(self.capture().await?);
                    sleep_until(release).await;
                    self.pointer("mouseReleased", x, y, false).await?;
                } else {
                    self.click(x, y).await?;
                }
            }
            Gesture::Hover => {
                let (x, y) = point()?;
                self.pointer("mouseMoved", x, y, false).await?;
            }
            Gesture::Scroll => {
                let (x, y) = if a.x.is_some() || a.y.is_some() {
                    point()?
                } else {
                    (size.0 / 2, size.1 / 2)
                };
                let dy = a.dy.unwrap_or(460).clamp(-size.1, size.1);
                self.call(
                    "Input.dispatchMouseEvent",
                    json!({"type":"mouseWheel","x":x,"y":y,"deltaX":0,"deltaY":dy}),
                )
                .await?;
            }
            Gesture::Type => {
                let value = a
                    .text
                    .as_deref()
                    .filter(|s| s.chars().count() <= 128 && !s.chars().any(char::is_control))
                    .ok_or("观察输入不合规")?;
                if a.x.is_some() || a.y.is_some() {
                    let (x, y) = point()?;
                    self.click(x, y).await?;
                }
                self.call("Input.insertText", json!({"text":value})).await?;
            }
            Gesture::Key => {
                let (key, code, vk) =
                    safe_key(a.key.as_deref().unwrap_or("")).ok_or("不支持这个观察按键")?;
                for event in ["keyDown", "keyUp"] {
                    let text = match (event, key) {
                        ("keyDown", " ") => " ",
                        ("keyDown", "Enter") => "\r",
                        _ => "",
                    };
                    self.call(
                        "Input.dispatchKeyEvent",
                        json!({"type":event,"key":key,"code":code,"windowsVirtualKeyCode":vk,"text":text}),
                    ).await?;
                }
            }
            Gesture::Wait => first = a.ms.unwrap_or(450).clamp(50, 2000),
            Gesture::Drag => {
                let (x, y) = point()?;
                let (to_x, to_y) = xy(size, a.to_x, a.to_y)?;
                self.pointer("mouseMoved", x, y, false).await?;
                self.pointer("mousePressed", x, y, true).await?;
                for step in 1..=12 {
                    sleep(Duration::from_millis(16)).await;
                    self.pointer(
                        "mouseMoved",
                        x + (to_x - x) * step / 12,
                        y + (to_y - y) * step / 12,
                        true,
                    )
                    .await?;
                    if step == 6 {
                        frames.push(self.capture().await?);
                    }
                }
                self.pointer("mouseReleased", to_x, to_y, false).await?;
            }
            Gesture::Stop => return Ok(frames),
        }
        if frames.is_empty() {
            frames.push(self.capture_after(first).await?);
            frames.push(self.capture_after(260).await?);
            frames.push(self.capture_after(620).await?);
        } else {
            let released = Instant::now();
            for ms in [75, 400, 1200, 1650] {
                sleep_until(released + Duration::from_millis(ms)).await;
                frames.push(self.capture().await?);
            }
        }
        Ok(frames)
    }
    async fn capture_after(&self, delay: u64) -> Result<String> {
        sleep(Duration::from_millis(delay)).await;
        self.capture().await
    }
}

fn safe_key(key: &str) -> Option<(&str, &str, i32)> {
    Some(match key {
        " " | "Space" => (" ", "Space", 32),
        "Enter" => (key, key, 13),
        "Tab" => (key, key, 9),
        "Escape" => (key, key, 27),
        "Backspace" => (key, key, 8),
        "Home" => (key, key, 36),
        "End" => (key, key, 35),
        "ArrowLeft" => (key, key, 37),
        "ArrowUp" => (key, key, 38),
        "ArrowRight" => (key, key, 39),
        "ArrowDown" => (key, key, 40),
        _ => return None,
    })
}

fn xy(size: (i32, i32), x: Option<f64>, y: Option<f64>) -> Result<(i32, i32)> {
    let px = |size, value: Option<f64>| {
        value
            .filter(|n| (0.0..=1000.0).contains(n))
            .map(|n| (f64::from(size - 1) * n / 1000.0).round() as i32)
            .ok_or("观察位置超出作品")
    };
    Ok((px(size.0, x)?, px(size.1, y)?))
}

pub(crate) struct Probe {
    pub initial: Value,
    pub after: Vec<Value>,
    pub first_image: String,
    pub last_image: Option<String>,
}

fn validate_probe(size: (i32, i32), actions: &[Action]) -> Result<()> {
    if !(96..=4096).contains(&size.0)
        || !(96..=4096).contains(&size.1)
        || size.0 * size.1 > 9_000_000
    {
        return Err("实测画板尺寸超出范围".into());
    }
    if actions.len() > 4 {
        return Err("一次最多实测四步操作".into());
    }
    for action in actions {
        for text in [&action.target, &action.expected].into_iter().flatten() {
            if text.trim().is_empty()
                || text.chars().count() > 120
                || text.chars().any(char::is_control)
            {
                return Err("实测对象或预期原文无效".into());
            }
        }
        if action.target.is_some()
            && matches!(action.kind, Gesture::Wait | Gesture::Key | Gesture::Stop)
        {
            return Err("该操作不使用目标控件".into());
        }
    }
    Ok(())
}

// Keep the controller id private and separate from the public preview ticket.
// Cancelling the Rust future can interrupt any await, including open().
struct ProbeCleanup<'a>(Option<&'a Viewer<'a>>);
impl Drop for ProbeCleanup<'_> {
    fn drop(&mut self) {
        if let Some(view) = self.0.take() {
            let _ = view.release();
        }
    }
}

pub(crate) async fn probe(
    window: &WebviewWindow,
    session: &str,
    url: &str,
    width: i32,
    height: i32,
    actions: &[Action],
) -> Result<Probe> {
    crate::library::trusted(window)?;
    let size = (width, height);
    validate_probe(size, actions)?;
    if !Url::parse(url).is_ok_and(|u| {
        window.state::<Studio>().previews.permits_url(&u)
            && u.path_segments().and_then(|mut path| path.next()) == Some(session)
            && u.fragment().is_none()
            && u.path().ends_with(".html")
    }) {
        return Err("请使用当前草稿的预览".into());
    }
    let private_id = uuid::Uuid::new_v4().simple().to_string();
    let view = Viewer {
        window,
        session: &private_id,
    };
    let mut cleanup = ProbeCleanup(Some(&view));
    view.open(url.to_owned(), size, width <= 480).await?;
    let context = view.isolated_world().await?;
    let first_image = view.capture().await?;
    let initial = view.sample(context, size, &first_image).await?;
    let mut after = Vec::with_capacity(actions.len());
    let mut last_image = None;
    for mut action in actions.iter().cloned() {
        if matches!(action.kind, Gesture::Stop) {
            break;
        }
        if let Some(target) = &action.target {
            let position = view
                .evaluate(&format!("{TARGET}({})", json!(target)), Some(context))
                .await?;
            let [x, y]: [f64; 2] =
                serde_json::from_value(position).map_err(|_| "实测目标缺失、重名或不可操作")?;
            action.x = Some(x);
            action.y = Some(y);
        }
        let begin = format!(
            "{BEGIN_STEP}({},{})",
            json!(action.kind),
            json!(action.expected)
        );
        view.evaluate(&begin, Some(context)).await?;
        let image = view.act(action).await?.pop().ok_or(FAILED)?;
        let mut snapshot = view.sample(context, size, &image).await?;
        let trace = view
            .evaluate("globalThis.finishStep()", Some(context))
            .await?;
        snapshot
            .as_object_mut()
            .ok_or(FAILED)?
            .extend(trace.as_object().ok_or(FAILED)?.clone());
        let received = snapshot["received"] == true;
        last_image = Some(image);
        after.push(snapshot);
        if !received {
            break;
        }
    }
    let closed = view.release()?;
    cleanup.0 = None;
    receive(closed).await?;
    Ok(Probe {
        initial,
        after,
        first_image,
        last_image,
    })
}

#[tauri::command]
pub async fn vision_canvas(
    window: WebviewWindow,
    studio: State<'_, Studio>,
    jobs: State<'_, crate::authoring::Jobs>,
    review_id: String,
    source: Option<String>,
    session: String,
    command: Command,
) -> Result<Vec<String>> {
    crate::library::trusted(&window)?;
    let viewer = Viewer {
        window: &window,
        session: &session,
    };
    match command {
        Command::Open { url, width } => {
            if !(320..=1920).contains(&width)
                || !Url::parse(&url).is_ok_and(|u| {
                    studio.previews.permits_url(&u)
                        && u.path_segments().and_then(|mut p| p.next()) == Some(session.as_str())
                        && u.fragment().is_none()
                        && u.path().ends_with(".html")
                })
            {
                return Err("请使用当前草稿的预览".into());
            }
            jobs.bind_canvas(&review_id, &session, source.as_deref().ok_or(FAILED)?)?;
            if let Err(error) = viewer.open(url, (width, HEIGHT), false).await {
                let _ = viewer.close().await;
                return Err(error);
            }
        }
        Command::Inspect => return Ok(vec![viewer.inspect().await?]),
        Command::Capture => {
            let frames = vec![viewer.capture().await?];
            jobs.record_frames(&review_id, &session, &frames)?;
            return Ok(frames);
        }
        Command::Act { action } => {
            let frames = viewer.act(action).await?;
            jobs.record_frames(&review_id, &session, &frames)?;
            return Ok(frames);
        }
        Command::Close => viewer.close().await?,
    }
    Ok(vec![])
}
