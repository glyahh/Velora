//! Measurements belong to the exact draft and preview ticket. Only standard
//! viewport summaries and explicitly permitted images may leave the device.
use super::{digest, json, Action, Board, LocalView, Result, Value};
use crate::{
    asset_preview::{Package, PreviewServer},
    library,
    vision_canvas::{probe, Probe},
};
use base64::{engine::general_purpose::STANDARD, Engine};
use serde::Serialize;
use std::sync::Arc;

#[derive(Clone, Copy, Debug, Serialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub(super) enum Finding {
    Empty,
    Unverified,
    PartialControl,
    HorizontalOverflow,
    CroppedPicture,
    Overlap,
    Caption,
    MissingResult,
    MissedAction,
    ChangedTarget,
    LostContent,
    UnverifiedCorrection,
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub(super) struct View {
    width: i32,
    height: i32,
    board: bool,
    raised_from: Option<i32>,
    extra_x: i64,
    extra_y: i64,
    cut_buttons: i64,
    findings: Vec<Finding>,
    actions: Vec<Outcome>,
    #[serde(skip)]
    layout: Value,
    #[serde(skip)]
    text: String,
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
struct Outcome {
    step: usize,
    received: bool,
    expected_result: Option<String>,
    #[serde(skip)]
    hit: Value,
}

#[derive(Default)]
pub(super) struct Report {
    pub views: Vec<View>,
    pub images: Vec<String>,
    pub error: Option<String>,
}
impl Report {
    pub fn usable(&self) -> bool {
        self.error.is_none()
            && !self.views.is_empty()
            && self
                .views
                .iter()
                .all(|v| !v.findings.contains(&Finding::Empty))
    }
    pub fn unresolved(&self) -> Vec<Finding> {
        let mut out = vec![];
        if !self.usable() {
            out.push(Finding::Unverified)
        }
        for v in &self.views {
            for &f in &v.findings {
                if !out.contains(&f) {
                    out.push(f)
                }
            }
        }
        out
    }
    pub fn public_measurements(&self) -> Value {
        json!(self.views.iter().filter(|v| !v.board).collect::<Vec<_>>())
    }
}

struct Ticket(Arc<PreviewServer>, String);
impl Drop for Ticket {
    fn drop(&mut self) {
        self.0.close(&self.1);
    }
}

// The single-page exporter protected inline assets with an offline policy.
// A desktop ticket serves each asset separately under its own stricter CSP.
// Adapt only that exact exporter header, never a custom page's security policy.
const INLINE_POLICY: &str = r#"<meta http-equiv="Content-Security-Policy" content="default-src 'none'; base-uri 'none'; form-action 'none'; object-src 'none'; frame-src 'none'; worker-src 'none'; connect-src 'none'; img-src data: blob:; font-src data: blob:; media-src data: blob:; script-src 'unsafe-inline'; style-src 'unsafe-inline'"><meta http-equiv="x-dns-prefetch-control" content="off">"#;
pub(super) fn preview_copy(html: &str) -> Option<String> {
    let at = html.find(INLINE_POLICY)?;
    if !html[..at].trim_end().ends_with(r#"<meta charset="utf-8">"#)
        || !html[at + INLINE_POLICY.len()..].starts_with("<script data-v-offline>")
    {
        return None;
    }
    Some(html.replacen(INLINE_POLICY, "", 1))
}

// The preview's CSP allows only the resources of its own ticket. Follow the
// workspace package format; keep the author's source and export byte-exact.
pub(super) fn package(html: &str) -> Result<Package> {
    let doc = tauri_utils::html2::parse_doc(preview_copy(html).unwrap_or_else(|| html.to_owned()));
    if doc.select("meta[http-equiv]").exists() {
        return Err("该作品含自定义页面策略，无法在本机画板准确试开".into());
    }
    let mut pack = Package::new();
    let mut list = Vec::new();
    let mut put = |name: &str, body: &str| {
        let path = format!("preview/{name}");
        pack.insert(path.clone(), STANDARD.encode(body));
        list.push(json!({"path":path,"bytes":body.len(),"sha256":digest(body)}));
    };
    let mut count = 0;
    for node in doc.select("style,script:not([src])").nodes() {
        let content = node.text();
        let script = node.node_name().as_deref() == Some("script");
        if script && node.attr("type").as_deref() == Some("application/json") {
            continue;
        }
        if content.trim().is_empty() {
            node.remove_from_parent();
            continue;
        }
        count += 1;
        if count > 1022 {
            return Err("单页预览资源过多".into());
        }
        let name = format!("studio-{count}.{}", if script { "js" } else { "css" });
        put(&name, &content);
        if script {
            node.remove_children();
            node.set_attr("src", &name);
        } else {
            let link = doc.tree.new_element("link");
            link.set_attr("rel", "stylesheet");
            if let Some(media) = node.attr("media") {
                link.set_attr("media", &media);
            }
            link.set_attr("href", &name);
            node.replace_with(&link);
        }
    }
    let page = doc.html_root().html();
    put("index.html", &format!("<!doctype html>{page}"));
    let manifest = json!({"version":1,"entry":"preview/index.html","files":list});
    pack.insert(
        "manifest.json".into(),
        STANDARD.encode(manifest.to_string()),
    );
    Ok(pack)
}

fn num(v: &Value, k: &str) -> i64 {
    v[k].as_i64().unwrap_or(0)
}
fn yes(v: &Value, k: &str) -> bool {
    v[k] == true
}
fn label<'a>(v: &'a Value, k: &str) -> &'a str {
    v[k].as_str().unwrap_or_default()
}
fn picture(row: &Value) -> bool {
    num(row, "count") == 1 && row["plate"] == "canvas"
}
fn text_lines(row: &Value) -> Vec<&str> {
    row["text"]
        .as_array()
        .into_iter()
        .flatten()
        .filter_map(Value::as_str)
        .collect()
}
fn joined(s: &str) -> String {
    s.split_whitespace().collect::<String>().to_lowercase()
}
fn contains_any(text: &str, tokens: &[&str]) -> bool {
    tokens.iter().any(|t| text.contains(t))
}

fn read_view(
    sample: &Probe,
    width: i32,
    height: i32,
    board: bool,
    art: bool,
    caption_required: bool,
) -> View {
    let start = &sample.initial;
    let layout = &start["layout"];
    let mut findings = vec![];
    let extra_x = num(layout, "extraX");
    let extra_y = num(layout, "extraY");
    let cut_buttons = num(layout, "cutButtons");
    if start["empty"] == true
        || picture(layout) && yes(layout, "flat") && text_lines(layout).is_empty()
    {
        findings.push(Finding::Empty)
    }
    if !layout.is_object() {
        findings.push(Finding::Unverified)
    }
    if extra_x > 2 {
        findings.push(Finding::HorizontalOverflow)
    }
    if cut_buttons > 0 {
        findings.push(Finding::PartialControl)
    }
    if art && picture(layout) {
        if num(layout, "clipped") > 1 {
            findings.push(Finding::CroppedPicture)
        }
        if num(layout, "obstructed") > 0 || num(layout, "overlap") > 0 {
            findings.push(Finding::Overlap)
        }
        if !caption_required && !yes(layout, "fitted") && !text_lines(layout).is_empty() {
            findings.push(Finding::Caption)
        }
    }
    let mut actions = vec![];
    for (i, after) in sample.after.iter().enumerate() {
        let received = yes(after, "received");
        let expected_result = after["expectedResult"].as_str().map(str::to_owned);
        if !received {
            findings.push(Finding::MissedAction)
        } else if expected_result.as_deref().is_some_and(|s| s != "observed") {
            findings.push(Finding::MissingResult)
        }
        actions.push(Outcome {
            step: i + 1,
            received,
            expected_result,
            hit: after["hit"].clone(),
        });
    }
    View {
        width,
        height,
        board,
        raised_from: None,
        extra_x,
        extra_y,
        cut_buttons,
        findings,
        actions,
        layout: layout.clone(),
        text: label(start, "text").to_owned(),
    }
}

fn protected(brief: &str) -> bool {
    contains_any(
        &brief.to_lowercase(),
        &[
            "署名",
            "落款",
            "签名",
            "版权",
            "授权",
            "展签",
            "展览",
            "展陈",
            "题字",
            "题诗",
            "标题",
            "海报",
            "封面",
            "印刷",
            "保留",
            "常驻",
            "警示",
            "计时",
            "全文",
            "滚动",
            "裁切",
            "裁剪",
            "出血",
            "poster",
            "attribution",
            "credit",
            "caption",
            "signature",
            "crop",
            "scroll",
            "preserve",
        ],
    )
}
fn art_brief(brief: &str, layout: &Value) -> bool {
    let words = format!(
        "{} {} {}",
        brief,
        label(layout, "aria"),
        text_lines(layout).join(" ")
    )
    .to_lowercase();
    contains_any(
        &words,
        &[
            "绘画",
            "油画",
            "一幅",
            "水彩",
            "版画",
            "静物",
            "画一",
            "画张",
            "笔触",
            "画作",
            "绘制",
            "颜料",
            "painting",
            "artwork",
            "portrait",
            "illustration",
        ],
    )
}

// Neither an author's optional flag nor the CSS class alone grants permission.
fn caption_ok(row: &Value, brief: &str, optional: bool) -> bool {
    let lines = text_lines(row);
    if !yes(row, "caption")
        || lines.is_empty()
        || lines.len() > 12
        || num(row, "buttons") > i64::from(yes(row, "zoom"))
    {
        return false;
    }
    let title = joined(label(row, "heading"));
    let page = joined(label(row, "pageTitle"));
    let requested = joined(brief);
    let all = lines.join(" ").to_lowercase();
    if protected(&all)
        || all.chars().any(|c| c.is_numeric())
        || all.chars().count() > 180
        || contains_any(
            &all,
            &[
                "©",
                "®",
                "@",
                "警告",
                "注意",
                "危险",
                "来源",
                "警示",
                "价格",
                "地址",
                "作者",
                "设计者",
                "签署",
                "许可",
                "必须",
                "须知",
                "by ",
                "warning",
                "artist",
                "author",
                "license",
            ],
        )
    {
        return false;
    }
    let title_matches = !title.is_empty() && (requested.contains(&title) || page.contains(&title));
    let extra = lines
        .iter()
        .filter(|line| joined(line) != title)
        .copied()
        .collect::<Vec<_>>()
        .join(" ")
        .to_lowercase();
    if extra.is_empty() {
        return title_matches;
    }
    (title_matches || title.is_empty())
        && !requested.contains(&joined(&extra))
        && (optional
            || contains_any(
                &extra,
                &[
                    "致敬",
                    "数字绘画",
                    "数字油画",
                    "数码绘画",
                    "油画习作",
                    "digital painting",
                    "digital art",
                    "tribute",
                    "hommage",
                ],
            ))
}

pub(super) fn correction(
    report: &Report,
    html: &str,
    brief: &str,
    optional: bool,
) -> Option<String> {
    if !report.usable() || protected(brief) || html.contains("data-v-focus-copy") {
        return None;
    }
    let caption = report
        .views
        .iter()
        .any(|v| v.findings.contains(&Finding::Caption));
    if !caption
        && !report
            .views
            .iter()
            .any(|v| v.findings.contains(&Finding::CroppedPicture))
    {
        return None;
    }
    for view in &report.views {
        let r = &view.layout;
        if !picture(r)
            || !yes(r, "stable")
            || !r["bitmap"].is_string()
            || yes(r, "flat")
            || yes(r, "hazard")
            || yes(r, "prevented")
            || ["overlap", "outside", "obstructed"]
                .iter()
                .any(|k| num(r, k) > 0)
            || if caption {
                !caption_ok(r, brief, optional)
            } else {
                num(r, "buttons") > 0 || yes(r, "caption") || !text_lines(r).is_empty()
            }
        {
            return None;
        }
    }
    let at = html.to_ascii_lowercase().rfind("</body>")?;
    let code = include_str!("focus-artwork.js").replace(
        "/*mode*/",
        if caption {
            "focusArtwork"
        } else {
            "fitArtwork"
        },
    );
    Some(format!(
        "{}<script data-v-focus-copy>(()=>{{\n{code}\n}})()</script>{}",
        &html[..at],
        &html[at..]
    ))
}

pub(super) fn changes(before: &Report, after: &Report) -> (bool, Vec<Finding>) {
    let mut gains = false;
    let mut regression = vec![];
    for old in &before.views {
        let Some(new) = after.views.iter().find(|v| {
            (v.width, v.raised_from.unwrap_or(v.height), v.board)
                == (old.width, old.raised_from.unwrap_or(old.height), old.board)
        }) else {
            regression.push(Finding::Unverified);
            continue;
        };
        for f in &new.findings {
            if !old.findings.contains(f) {
                regression.push(*f)
            }
        }
        if old.findings.iter().any(|f| !new.findings.contains(f)) {
            gains = true
        }
        for (i, a) in old.actions.iter().enumerate() {
            if a.received
                && !new.actions.get(i).is_some_and(|b| {
                    b.received
                        && !a.hit.is_null()
                        && a.hit == b.hit
                        && (a.expected_result.as_deref() != Some("observed")
                            || a.expected_result == b.expected_result)
                })
            {
                regression.push(Finding::ChangedTarget)
            }
        }
    }
    (gains, regression)
}

pub(super) fn missing_text(report: &Report, terms: &[String]) -> bool {
    !terms.is_empty()
        && (report.views.is_empty()
            || report
                .views
                .iter()
                .any(|view| terms.iter().any(|s| !view.text.contains(s))))
}

fn reveals_controls(old: &View, new: &View) -> bool {
    let (Some(a), Some(b)) = (
        old.layout["reachable"].as_array(),
        new.layout["reachable"].as_array(),
    ) else {
        return false;
    };
    old.cut_buttons > 0
        && new.cut_buttons == 0
        && new.findings.is_empty()
        && new.extra_y <= old.extra_y
        && num(&new.layout, "obstructed") == 0
        && !a.is_empty()
        && a.len() == b.len()
        && b.len() < 128
        && a.iter()
            .zip(b)
            .all(|(x, y)| x["id"] == y["id"] && y["whole"] == true)
}

fn same_picture(old: &Value, new: &Value) -> bool {
    let ratio = |row: &Value| {
        row["box"]["w"].as_f64().unwrap_or(0.) / row["box"]["h"].as_f64().unwrap_or(0.)
    };
    picture(new)
        && yes(new, "fitted")
        && yes(new, "stable")
        && !yes(new, "flat")
        && num(new, "clipped") <= 1
        && old["bitmap"].is_string()
        && old["bitmap"] == new["bitmap"]
        && old["aria"] == new["aria"]
        && text_lines(new).is_empty()
        && (ratio(old) / ratio(new) - 1.).abs() < 0.01
}

impl LocalView<'_> {
    async fn open(&self, html: &str, w: i32, h: i32, steps: &[Action]) -> Result<Probe> {
        let ticket = library::preview_files(self.library, self.studio, package(html)?).await?;
        let _lease = Ticket(self.studio.previews.clone(), ticket.session.clone());
        probe(self.window, &ticket.session, &ticket.url, w, h, steps).await
    }
    pub(super) async fn measure(
        &self,
        html: &str,
        actions: &[Action],
        art: bool,
        required: bool,
    ) -> Report {
        let mut report = Report::default();
        if let Err(e) = crate::standalone::validate_artwork(html) {
            report.error = Some(e);
            return report;
        }
        for (
            i,
            Board {
                width,
                height,
                extra_height,
            },
        ) in self.sizes().into_iter().enumerate()
        {
            let steps = if i == 0 { actions } else { &[] };
            let result = self.open(html, width, height, steps).await;
            let sample = match result {
                Ok(s) => s,
                Err(e) if !steps.is_empty() => {
                    // Losing an action is not a reason to discard a working page.
                    match self.open(html, width, height, &[]).await {
                        Ok(s) => {
                            let mut v = read_view(&s, width, height, false, art, required);
                            v.findings.push(Finding::MissedAction);
                            report.views.push(v);
                            report.images.push(s.first_image);
                            continue;
                        }
                        Err(_) => {
                            report.error = Some(e);
                            break;
                        }
                    }
                }
                Err(e) => {
                    report.error = Some(e);
                    break;
                }
            };
            let drawing = art || art_brief(self.brief(), &sample.initial["layout"]);
            let mut v = read_view(&sample, width, height, i >= 2, drawing, required);
            if i == 0
                && actions.iter().any(|a| a.expected.is_some())
                && sample.after.len() < actions.len()
            {
                v.findings.push(Finding::Unverified)
            }
            if v.board && v.cut_buttons > 0 && extra_height > 0 {
                if let Ok(larger) = self.open(html, width, height + extra_height, &[]).await {
                    let mut expanded = read_view(
                        &larger,
                        width,
                        height + extra_height,
                        true,
                        drawing,
                        required,
                    );
                    if reveals_controls(&v, &expanded) {
                        expanded.raised_from = Some(height);
                        v = expanded
                    }
                }
            }
            report.views.push(v);
            if i < 2 {
                report.images.push(sample.first_image);
                if let Some(image) = sample.last_image {
                    report.images.push(image)
                }
            }
        }
        report
    }

    pub(super) async fn verified_copy(&self, before: &Report, after: &Report, html: &str) -> bool {
        if !after.unresolved().is_empty() || before.views.len() != after.views.len() {
            return false;
        }
        for (prior, current) in before.views.iter().zip(&after.views) {
            let (a, b) = (&prior.layout, &current.layout);
            if current.extra_x > 1 || current.extra_y > 1 || !same_picture(a, b) {
                return false;
            }
            let (w, h) = (current.width, current.height);
            if yes(a, "caption") {
                let Ok(steps) = serde_json::from_value::<Vec<Action>>(json!([
                    {"kind":"click","target":"作品信息"},{"kind":"key","key":"Escape"}]))
                else {
                    return false;
                };
                let Ok(s) = self.open(html, w, h, &steps).await else {
                    return false;
                };
                if s.after.len() != 2 {
                    return false;
                }
                let info = &s.after[0]["layout"];
                if !yes(info, "creditOpen")
                    || yes(&s.after[1]["layout"], "creditOpen")
                    || !text_lines(a)
                        .iter()
                        .all(|t| joined(label(info, "creditText")).contains(&joined(t)))
                {
                    return false;
                }
            }
            if yes(a, "zoom") {
                let Ok(steps) = serde_json::from_value::<Vec<Action>>(json!([
                    {"kind":"click","target":a["zoomTarget"]},
                    {"kind":"drag","x":500,"y":500,"toX":580,"toY":420},
                    {"kind":"click","x":b["zoomX"],"y":b["zoomY"]}
                ])) else {
                    return false;
                };
                let Ok(s) = self.open(html, w, h, &steps).await else {
                    return false;
                };
                if s.after.len() != 3 {
                    return false;
                }
                let start = &s.initial["layout"]["box"];
                let zoom = &s.after[0]["layout"]["box"];
                let moved = &s.after[1]["layout"]["box"];
                let end = &s.after[2]["layout"]["box"];
                let coord = |v: &Value, k: &str| v[k].as_f64().unwrap_or(f64::NAN);
                if !(coord(zoom, "h") > coord(start, "h") + 1.
                    && ((coord(zoom, "x") - coord(moved, "x")).abs() > 2.
                        || (coord(zoom, "y") - coord(moved, "y")).abs() > 2.)
                    && ["x", "y", "w", "h"]
                        .iter()
                        .all(|k| (coord(start, k) - coord(end, k)).abs() < 1.))
                {
                    return false;
                }
            }
        }
        true
    }
}
