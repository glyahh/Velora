use super::creative_experience::{Phase, Selection};
use super::{native_agent, trusted, Jobs, Provider, Request, Result};
use serde::{Deserialize, Serialize};
use serde_json::Value;
use sha2::{Digest, Sha256};
use std::sync::{Arc, Mutex};
use tauri::{State, WebviewWindow};

const EXPIRED: &str = "本轮授权已变更，请重新确认";
type Fingerprint = [u8; 32];
fn digest(text: &str) -> Fingerprint {
    Sha256::digest(text.as_bytes()).into()
}

#[derive(Clone, Copy, Deserialize, PartialEq)]
#[serde(rename_all = "camelCase")]
pub enum Purpose {
    Polish,
    CreateVisual,
    Retry,
    Repair,
}

#[derive(Clone, Copy, PartialEq, Eq)]
enum Track {
    Explore,
    SurgicalEdit,
}

impl Purpose {
    fn track(self) -> Track {
        match self {
            Self::CreateVisual | Self::Retry => Track::Explore,
            Self::Polish | Self::Repair => Track::SurgicalEdit,
        }
    }
}

#[derive(Default, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Receipt {
    step: String,
    frames: usize,
    input: Option<u64>,
    cached: Option<u64>,
    output: Option<u64>,
    estimate: Option<f64>,
    billed: Option<f64>,
}

struct Run {
    id: String,
    provider: Provider,
    model: String,
    effort: Option<super::Effort>,
    purpose: Purpose,
    track: Track,
    selection: Selection,
    base: Fingerprint,
    recipient: Option<Fingerprint>,
    last: Option<Fingerprint>,
    material: Fingerprint,
    reviewed_images: Option<Fingerprint>,
    canvas: Option<String>,
    frames: Vec<Fingerprint>,
    next: &'static str,
    attempts: Vec<Receipt>,
    // A managed turn is never bound to the legacy client-driven review commands.
    managed_limit: Option<usize>,
    closed: bool,
}

#[derive(Clone)]
pub(super) struct Permit(Arc<Mutex<Run>>);

fn material(request: &Request, history: &str) -> Fingerprint {
    let mut hash = Sha256::new();
    hash.update([
        request.has_reference as u8,
        request.has_conversation as u8,
        request.art_direction as u8,
    ]);
    for value in [&request.brief, &request.examples, &request.reference_source]
        .into_iter()
        .map(String::as_str)
        .chain([history])
        .chain(request.images.iter().map(String::as_str))
    {
        hash.update(digest(value));
    }
    hash.finalize().into()
}

impl Permit {
    pub(super) fn new(request: &Request, purpose: Purpose, history: &str) -> Result<Self> {
        if uuid::Uuid::parse_str(&request.id).is_err()
            || request.model.trim().is_empty()
            || !matches!(request.provider, Provider::Codex | Provider::Native)
            || (request.provider == Provider::Codex
                && !matches!(request.command.as_deref(), None | Some("codex")))
            || (purpose == Purpose::Retry && request.provider != Provider::Native)
            || (purpose == Purpose::CreateVisual && !request.source.is_empty())
            || (matches!(purpose, Purpose::Repair | Purpose::Polish) && request.source.is_empty())
        {
            return Err(EXPIRED.into());
        }
        Ok(Self(Arc::new(Mutex::new(Run {
            id: request.id.clone(),
            provider: request.provider,
            model: request.model.clone(),
            effort: request.effort,
            purpose,
            track: purpose.track(),
            selection: Selection::for_brief(&request.brief),
            base: digest(&request.source),
            recipient: None,
            last: None,
            material: material(request, history),
            reviewed_images: None,
            canvas: None,
            frames: Vec::new(),
            next: match purpose {
                Purpose::Polish => "look0",
                Purpose::Repair => "repair",
                _ => "draft",
            },
            attempts: Vec::new(),
            managed_limit: None,
            closed: false,
        }))))
    }

    pub(super) fn managed(request: &Request, limit: usize) -> Result<Self> {
        let purpose = if request.source.is_empty() {
            Purpose::CreateVisual
        } else {
            Purpose::Polish
        };
        let permit = Self::new(request, purpose, "")?;
        permit.0.lock().map_err(|_| EXPIRED)?.managed_limit = Some(limit);
        Ok(permit)
    }

    pub(super) fn receipts(&self) -> Vec<Receipt> {
        self.0
            .lock()
            .map(|run| run.attempts.clone())
            .unwrap_or_default()
    }

    pub(super) fn guidance(&self, phase: Phase) -> Result<String> {
        let run = self.0.lock().map_err(|_| EXPIRED)?;
        if run.track == Track::SurgicalEdit && phase == Phase::Create {
            return Err(EXPIRED.into());
        }
        Ok(run.selection.guidance(phase))
    }

    pub(super) fn spend(&self, request: &Request, identity: &str, history: &str) -> Result<()> {
        let mut run = self.0.lock().map_err(|_| EXPIRED)?;
        let step = request.stage.as_deref().ok_or(EXPIRED)?;
        let recipient = digest(identity);
        if let Some(limit) = run.managed_limit {
            let allowed = !run.closed
                && request.creation_prompt.is_some()
                && !identity.is_empty()
                && run.id == request.id
                && run.provider == request.provider
                && run.model == request.model
                && run.effort == request.effort
                && run.recipient.is_none_or(|bound| bound == recipient)
                && run.attempts.len() < limit
                && matches!(
                    (run.attempts.len(), step),
                    (0, "draft") | (1, "finish" | "review")
                );
            if !allowed {
                run.closed = true;
                return Err(EXPIRED.into());
            }
            run.recipient = Some(recipient);
            run.attempts.push(Receipt {
                step: step.to_owned(),
                frames: request.images.len(),
                ..Default::default()
            });
            return Ok(());
        }
        let source = digest(&request.source);
        let valid = !run.closed
            && (!matches!(step, "look0" | "look1" | "look2" | "review" | "revise")
                || request
                    .images
                    .iter()
                    .all(|image| run.frames.contains(&digest(image))))
            && !identity.is_empty()
            && run.id == request.id
            && run.provider == request.provider
            && run.model == request.model
            && run.effort == request.effort
            && (request.provider != Provider::Codex
                || matches!(request.command.as_deref(), None | Some("codex")))
            && run.recipient.is_none_or(|bound| bound == recipient)
            && (step == run.next || (step == "review" && matches!(run.next, "look1" | "look2")));
        if !valid {
            run.closed = true;
            return Err(EXPIRED.into());
        }
        let images = || -> Fingerprint {
            let mut hash = Sha256::new();
            for image in &request.images {
                hash.update(digest(image));
            }
            hash.finalize().into()
        };
        let next = match step {
            "draft" if source == run.base && run.material == material(request, history) => {
                if run.purpose == Purpose::Retry {
                    "retry"
                } else {
                    "look0"
                }
            }
            "retry" if source == run.base && run.material == material(request, history) => "done",
            "look0" | "look1" | "look2"
                if request.source.is_empty() && request.images.len() == 1 =>
            {
                match step {
                    "look0" => "look1",
                    "look1" => "look2",
                    _ => "review",
                }
            }
            "review" if request.source.is_empty() && !request.images.is_empty() => {
                run.reviewed_images = Some(images());
                "revise"
            }
            "revise" if source == run.base && run.reviewed_images == Some(images()) => "repair",
            "repair"
                if request.images.is_empty()
                    && (if run.purpose == Purpose::Repair {
                        source == run.base && run.material == material(request, history)
                    } else {
                        Some(source) == run.last
                    }) =>
            {
                "done"
            }
            _ => {
                run.closed = true;
                return Err(EXPIRED.into());
            }
        };
        run.next = next;
        run.recipient = Some(recipient);
        run.attempts.push(Receipt {
            step: step.into(),
            frames: request.images.len(),
            ..Default::default()
        });
        Ok(())
    }

    pub(super) fn usage(&self, value: &Value) {
        if let Ok(mut run) = self.0.lock() {
            if let Some(item) = run.attempts.last_mut() {
                item.input = value["inputTokens"]
                    .as_u64()
                    .or(value["input_tokens"].as_u64())
                    .or(value["prompt_tokens"].as_u64());
                item.cached = value["cachedInputTokens"]
                    .as_u64()
                    .or(value["input_tokens_details"]["cached_tokens"].as_u64())
                    .or(value["prompt_tokens_details"]["cached_tokens"].as_u64());
                item.output = value["outputTokens"]
                    .as_u64()
                    .or(value["output_tokens"].as_u64())
                    .or(value["completion_tokens"].as_u64());
            }
        }
    }

    pub(super) fn produced(&self, html: &str) -> Result<()> {
        let mut run = self.0.lock().map_err(|_| EXPIRED)?;
        if run.closed {
            return Err(EXPIRED.into());
        }
        let trimmed = html.trim();
        let body = if trimmed
            .get(..7)
            .is_some_and(|s| s.eq_ignore_ascii_case("```html"))
        {
            &trimmed[7..]
        } else {
            trimmed
        };
        run.last = Some(digest(body.strip_suffix("```").unwrap_or(body).trim()));
        if run.next == "look0" && run.purpose == Purpose::CreateVisual {
            run.base = digest(html);
        }
        Ok(())
    }
}

impl Jobs {
    fn with_review<T>(&self, id: &str, apply: impl FnOnce(&mut Run) -> Result<T>) -> Result<T> {
        let guard = self.review.lock().map_err(|_| EXPIRED)?;
        let mut run = guard
            .as_ref()
            .ok_or(EXPIRED)?
            .0
            .lock()
            .map_err(|_| EXPIRED)?;
        if run.id != id || run.closed {
            return Err(EXPIRED.into());
        }
        apply(&mut run)
    }

    pub(crate) fn bind_canvas(&self, id: &str, session: &str, html: &str) -> Result<()> {
        self.with_review(id, |run| {
            let fingerprint = digest(html);
            if fingerprint != run.base && Some(fingerprint) != run.last {
                return Err(EXPIRED.into());
            }
            run.canvas = Some(session.to_owned());
            Ok(())
        })
    }

    pub(crate) fn record_frames(&self, id: &str, session: &str, frames: &[String]) -> Result<()> {
        self.with_review(id, |run| {
            if run.canvas.as_deref() != Some(session) {
                return Err(EXPIRED.into());
            }
            if matches!(run.next, "look0" | "look1" | "look2" | "review") {
                run.frames.extend(frames.iter().map(|image| digest(image)));
            }
            Ok(())
        })
    }

    pub(super) fn bind(&self, request: &mut Request) -> Result<()> {
        let guard = self.review.lock().map_err(|_| EXPIRED)?;
        let permit = guard.as_ref().ok_or(EXPIRED)?;
        if permit.0.lock().map_err(|_| EXPIRED)?.id != request.id {
            return Err(EXPIRED.into());
        }
        request.permit = Some(permit.clone());
        Ok(())
    }

    pub(super) fn close_review(&self, id: &str) -> Result<Vec<Receipt>> {
        let guard = self.review.lock().map_err(|_| EXPIRED)?;
        if let Some(permit) = guard.as_ref() {
            let mut run = permit.0.lock().map_err(|_| EXPIRED)?;
            if run.id == id {
                run.closed = true;
                return Ok(run.attempts.clone());
            }
        }
        Ok(Vec::new())
    }
}

#[tauri::command]
pub async fn authorize_generation(
    window: WebviewWindow,
    jobs: State<'_, Jobs>,
    request: Request,
    purpose: Purpose,
    library: State<'_, crate::library::Library>,
    native: Option<native_agent::Options>,
) -> Result<()> {
    trusted(&window)?;
    super::validate_request(&request)?;
    crate::continuity::verify(
        &library,
        request.continuity.as_ref(),
        &request.source,
        &request.examples,
    )?;
    let permit = Permit::new(
        &request,
        purpose,
        native.as_ref().map_or("", native_agent::Options::history),
    )?;
    let identity = if request.provider == Provider::Native {
        native_agent::identity(&library, native.as_ref().ok_or(EXPIRED)?)?
    } else {
        super::codex_stream::review_account(&request).await?
    };
    permit.0.lock().map_err(|_| EXPIRED)?.recipient = Some(digest(&identity));
    let mut guard = jobs.review.lock().map_err(|_| EXPIRED)?;
    if let Some(previous) = guard.as_ref() {
        previous.0.lock().map_err(|_| EXPIRED)?.closed = true;
    }
    *guard = Some(permit);
    Ok(())
}

#[tauri::command]
pub fn finish_generation(
    window: WebviewWindow,
    jobs: State<'_, Jobs>,
    id: String,
) -> Result<Vec<Receipt>> {
    trusted(&window)?;
    jobs.close_review(&id)
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;

    fn request() -> Request {
        serde_json::from_value(json!({
            "id":uuid::Uuid::new_v4(),"provider":"codex","port":0,"model":"proof",
            "source":"original","brief":"draw","examples":"","images":[],"stage":"review"
        }))
        .unwrap()
    }

    #[test]
    fn review_binds_account_stage_base_and_cancel() {
        for change in ["account", "model", "base", "revoke", "repeat", "scope"] {
            let jobs = Jobs::default();
            let mut req = request();
            let permit = Permit::new(&req, Purpose::Polish, "").unwrap();
            *jobs.review.lock().unwrap() = Some(permit.clone());
            req.source.clear();
            req.stage = Some("look0".into());
            req.images.push("frame".into());
            jobs.bind_canvas(&req.id, "screen", "original").unwrap();
            jobs.record_frames(&req.id, "screen", &req.images).unwrap();
            permit.spend(&req, "alice", "").unwrap();
            permit.usage(&json!({"inputTokens":79,"cachedInputTokens":0}));
            req.stage = Some("review".into());
            match change {
                "model" => req.model = "other".into(),
                "revoke" => {
                    jobs.close_review(&req.id).unwrap();
                }
                "repeat" => req.stage = Some("look0".into()),
                "base" => req.source = "another".into(),
                "scope" => req.images.clear(),
                _ => {}
            }
            assert!(permit
                .spend(&req, if change == "account" { "bob" } else { "alice" }, "")
                .is_err());
            let log = jobs.close_review(&req.id).unwrap();
            assert_eq!(log.len(), 1);
            assert_eq!(log[0].cached, Some(0));
            assert_eq!(log[0].input, Some(79));
            assert_eq!(log[0].billed, None);
            assert_eq!(log[0].output, None);
        }
    }

    #[test]
    fn first_draft_replay_revision_and_single_repair_share_a_budget() {
        let mut req = request();
        req.source.clear();
        let p = Permit::new(&req, Purpose::CreateVisual, "").unwrap();
        p.0.lock().unwrap().frames.push(digest("pic"));
        for step in [
            "draft", "look0", "look1", "look2", "review", "revise", "repair",
        ] {
            req.stage = Some(step.into());
            req.source = match step {
                "revise" => "first",
                "repair" => "broken",
                _ => "",
            }
            .into();
            req.images = if matches!(step, "draft" | "repair") {
                vec![]
            } else {
                vec!["pic".into()]
            };
            p.spend(&req, "alice", "").unwrap();
            if step == "draft" {
                p.produced("first").unwrap();
            }
            if step == "revise" {
                p.produced("```HTML\nbroken\n```").unwrap();
            }
        }
        assert!(p.spend(&req, "alice", "").is_err());
        assert_eq!(p.0.lock().unwrap().attempts.len(), 7);
    }

    #[test]
    fn initial_material_and_reviewed_frames_cannot_be_substituted() {
        let mut req = request();
        req.source.clear();
        req.stage = Some("draft".into());
        let p = Permit::new(&req, Purpose::CreateVisual, "").unwrap();
        req.reference_source = "additional reference".into();
        assert!(p.spend(&req, "alice", "").is_err());
        assert!(p.0.lock().unwrap().attempts.is_empty());
        let mut req = request();
        let p = Permit::new(&req, Purpose::Polish, "").unwrap();
        p.0.lock().unwrap().frames.push(digest("first"));
        req.source.clear();
        req.images.push("first".into());
        req.stage = Some("look0".into());
        p.spend(&req, "alice", "").unwrap();
        req.stage = Some("review".into());
        p.spend(&req, "alice", "").unwrap();
        req.source = "original".into();
        req.images[0] = "different".into();
        req.stage = Some("revise".into());
        assert!(p.spend(&req, "alice", "").is_err());
        assert_eq!(p.0.lock().unwrap().attempts.len(), 2);
    }

    #[test]
    fn retry_cannot_expand_material_or_switch_connections() {
        for change in ["frame", "history", "key", "none"] {
            let mut req = request();
            req.provider = Provider::Native;
            req.stage = Some("draft".into());
            let p = Permit::new(&req, Purpose::Retry, "memo").unwrap();
            p.spend(&req, "connection", "memo").unwrap();
            req.stage = Some("retry".into());
            if change == "frame" {
                req.images.push("extra".into());
            }
            assert_eq!(
                p.spend(
                    &req,
                    if change == "key" {
                        "changed"
                    } else {
                        "connection"
                    },
                    if change == "history" {
                        "secret"
                    } else {
                        "memo"
                    }
                )
                .is_ok(),
                change == "none"
            );
            assert!(p.spend(&req, "connection", "memo").is_err());
        }
    }

    #[test]
    fn surgical_edit_track_forbids_explore_creation_guidance() {
        let req = request();
        let polish = Permit::new(&req, Purpose::Polish, "").unwrap();
        assert!(polish.guidance(Phase::Create).is_err());
        assert!(polish.guidance(Phase::Review).is_ok());
        assert!(polish.guidance(Phase::Revise).is_ok());

        let mut fresh = request();
        fresh.source.clear();
        let explore = Permit::new(&fresh, Purpose::CreateVisual, "").unwrap();
        assert!(explore.guidance(Phase::Create).is_ok());
    }
}
