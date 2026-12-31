use super::{Effort, Provider};
use serde::Deserialize;
use std::{collections::HashSet, fs::File, io::Read, path::Path};

const REGISTRY: &str = "creative-experiences.json";
const MAX_REGISTRY_BYTES: u64 = 32 * 1024;
const MAX_PRINCIPLE_BYTES: usize = 180;

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
struct Registry {
    schema: u8,
    rules: Vec<Rule>,
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
struct Rule {
    id: String,
    version: u32,
    provider: Provider,
    model: String,
    effort: Option<Effort>,
    evidence: Vec<String>,
    requires: Vec<Vec<String>>,
    excludes: Vec<String>,
    principle: String,
}

fn has_phrase(text: &str, phrase: &str, accept: impl Fn(&str) -> bool) -> bool {
    text.match_indices(phrase).any(|(start, _)| {
        let before = &text[..start];
        let word = |c: char| c.is_ascii_alphanumeric() || c == '_';
        if phrase.is_ascii()
            && (before.chars().next_back().is_some_and(word)
                || text[start + phrase.len()..]
                    .chars()
                    .next()
                    .is_some_and(word))
        {
            return false;
        }
        accept(before)
    })
}

fn match_phrase(text: &str, phrase: &str) -> bool {
    has_phrase(text, phrase, |_| true)
}

fn usable_term(term: &str) -> bool {
    (2..=64).contains(&term.len()) && term.trim() == term && !term.chars().any(char::is_control)
}

impl Rule {
    fn valid(&self) -> bool {
        let terms = self.requires.iter().flatten();
        let unique_terms = terms
            .clone()
            .map(|term| term.to_lowercase())
            .collect::<HashSet<_>>();
        usable_term(&self.id)
            && self.version > 0
            && (3..=12).contains(&self.evidence.len())
            && self.evidence.iter().all(|id| usable_term(id))
            && self.evidence.iter().collect::<HashSet<_>>().len() == self.evidence.len()
            && (2..=4).contains(&self.requires.len())
            && self.requires.iter().all(|group| {
                (1..=8).contains(&group.len()) && group.iter().all(|term| usable_term(term))
            })
            && unique_terms.len() == terms.count()
            && (1..=8).contains(&self.excludes.len())
            && self.excludes.iter().all(|term| usable_term(term))
            && !self.principle.trim().is_empty()
            && self.principle.len() <= MAX_PRINCIPLE_BYTES
            && !self.principle.chars().any(char::is_control)
    }

    fn applies(&self, brief: &str) -> bool {
        const NEGATION: &[&str] = &[
            "不要",
            "不必",
            "不用",
            "无需",
            "不需要",
            "不应",
            "不可",
            "不允许",
            "不做",
            "不能",
            "禁止",
            "避免",
            "仅供",
            "只需",
            "not",
            "no",
            "never",
            "without",
            "avoid",
            "don't",
        ];
        let contains = |term: &str| match_phrase(brief, &term.to_lowercase());
        if self.excludes.iter().any(|term| contains(term)) {
            return false;
        }
        brief
            .split(['。', '！', '？', '；', '!', '?', ';', '\n'])
            .any(|sentence| {
                !NEGATION.iter().any(|term| match_phrase(sentence, term))
                    && self.requires.iter().all(|group| {
                        group
                            .iter()
                            .any(|term| match_phrase(sentence, &term.to_lowercase()))
                    })
            })
    }
}

fn select(
    registry: Registry,
    provider: Provider,
    model: &str,
    effort: Option<Effort>,
    brief: &str,
) -> Option<String> {
    if registry.schema != 1 || registry.rules.len() > 32 {
        return None;
    }
    let mut ids = HashSet::new();
    if registry.rules.iter().any(|rule| {
        !rule.valid()
            || !ids.insert((
                rule.id.as_str(),
                rule.model.as_str(),
                rule.provider,
                rule.effort,
            ))
    }) {
        return None;
    }
    let brief = brief.to_lowercase();
    let mut candidates: Vec<_> = registry
        .rules
        .into_iter()
        .filter(|rule| {
            rule.provider == provider
                && rule.model == model
                && rule.effort == effort
                && rule.applies(&brief)
        })
        .collect();
    candidates.sort_by_key(|rule| std::cmp::Reverse((rule.requires.len(), rule.evidence.len())));
    match candidates.as_slice() {
        [] => None,
        [best, next, ..]
            if (best.requires.len(), best.evidence.len())
                == (next.requires.len(), next.evidence.len()) =>
        {
            None
        }
        [best, ..] => Some(best.principle.clone()),
    }
}

pub(super) fn from_local_registry(
    root: &Path,
    provider: Provider,
    model: &str,
    effort: Option<Effort>,
    brief: &str,
) -> Option<String> {
    let path = root.join(REGISTRY);
    let metadata = path.metadata().ok()?;
    if !metadata.is_file() || metadata.len() > MAX_REGISTRY_BYTES {
        return None;
    }
    let mut bytes = Vec::new();
    File::open(path)
        .ok()?
        .take(MAX_REGISTRY_BYTES + 1)
        .read_to_end(&mut bytes)
        .ok()?;
    if bytes.len() as u64 > MAX_REGISTRY_BYTES {
        return None;
    }
    select(
        serde_json::from_slice(&bytes).ok()?,
        provider,
        model,
        effort,
        brief,
    )
}

#[derive(Clone, Copy, PartialEq, Eq)]
pub(super) enum Phase {
    Create,
    Review,
    Revise,
}

// E0/E1 实证移除 7 张表层短语静态卡：只保留经过验证的三阶段通用护栏与受控本地反例注册表。
#[derive(Clone, Copy)]
pub(super) struct Selection;

impl Selection {
    pub(super) fn for_brief(_brief: &str) -> Self {
        Self
    }

    pub(super) fn guidance(&self, phase: Phase) -> String {
        String::from(match phase {
            Phase::Create => super::ART_DIRECTION,
            Phase::Review => concat!(
                "以当轮委托的明确气氛、拒绝项与客观实拍为准。先逐帧记录宽窄屏画面事实、首屏底边是否腰斩截断及松手过程帧（400–1650ms）的落脚与连接高潮。\n",
                "严禁因“换个更字面直白的图表更好解释”就否定或覆盖一件已有鲜明艺术张力、材质关系或动人瞬间的作品；安静和热烈皆可有力量，缺中间帧或无确凿依据时不推翻原稿。\n",
                "分清多余旁白、作品正文、必要标签与读屏信息；发现明确首屏截断、遮挡或功能故障须实事求是举证，但必须写明改后不可丢失的亮点。\n",
            ),
            Phase::Revise => concat!(
                "仅围绕暗房实拍或客观检查已证实的硬故障与明确落差最小动手，严禁因风格偏好重做或改平亮点。\n",
                "锁定原稿已成立的视觉重心、材质光影、松手节奏与核心功能；若解释抢戏优先让形态和内容变化接替，保留正文、必要标签、警告与读屏信息。\n",
            ),
        })
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;

    #[test]
    fn phase_guidance_is_stable_and_omits_legacy_surface_phrase_cards() {
        let selection = Selection::for_brief("secret_741 玻璃珠按住后松手的图表海报");
        let create = selection.guidance(Phase::Create);
        let review = selection.guidance(Phase::Review);
        let revise = selection.guidance(Phase::Revise);
        assert!(create.contains("流派平权") && create.contains("双视口零腰斩"));
        assert!(review.contains("400–1650ms") && review.contains("字面直白"));
        assert!(revise.contains("锁定原稿") && revise.contains("最小动手"));
        for text in [create, review, revise] {
            assert!(!text.contains("secret_741"));
            assert!(!text.contains("半途反向"));
            assert!(!text.contains("缺测与零"));
            assert!(text.contains("读屏"));
        }
    }

    fn rule() -> serde_json::Value {
        json!({
            "id": "cascade", "version": 1, "provider": "codex", "model": "luna", "effort": "high",
            "evidence": ["source-1", "source-2", "transfer-1"],
            "requires": [["改时长", "adjust duration", "修改用量"], ["后续一起变", "subsequent totals", "连带总量"]],
            "excludes": ["静态品牌", "brand page"],
            "principle": "修改局部时，在结果原处预演会连带改变的部分。"
        })
    }

    fn check(rules: Vec<serde_json::Value>, model: &str, brief: &str) -> Option<String> {
        let registry = serde_json::from_value(json!({"schema":1,"rules":rules})).unwrap();
        select(registry, Provider::Codex, model, Some(Effort::High), brief)
    }

    #[test]
    fn matches_relations_and_synonyms_instead_of_subjects() {
        for brief in [
            "改时长后看到后续一起变",
            "修改用量时预演连带总量",
            "Adjust duration to see subsequent totals.",
        ] {
            assert!(check(vec![rule()], "luna", brief).is_some(), "{brief}");
        }
        for brief in [
            "做个时长编辑器",
            "改时长但不要显示后续一起变",
            "改时长时后续一起变。用于静态品牌",
            "Adjust duration without showing subsequent totals.",
            "Preadjust duration to see subsequent totals",
        ] {
            assert!(check(vec![rule()], "luna", brief).is_none(), "{brief}");
        }
        assert!(check(vec![rule()], "new-model", "改时长后看到后续一起变").is_none());
    }

    #[test]
    fn skips_unreviewed_ambiguous_or_unreadable_rules() {
        let mut disputed = rule();
        disputed["id"] = json!("alternative");
        assert!(check(vec![rule(), disputed], "luna", "改时长后续一起变").is_none());
        let mut unproven = rule();
        unproven["evidence"] = json!(["same", "same", "same"]);
        assert!(check(vec![unproven], "luna", "改时长后续一起变").is_none());
        let root = tempfile::tempdir().unwrap();
        let load = || {
            from_local_registry(
                root.path(),
                Provider::Codex,
                "luna",
                Some(Effort::High),
                "改时长后续一起变",
            )
        };
        assert!(load().is_none());
        std::fs::write(root.path().join(REGISTRY), b"incomplete").unwrap();
        assert!(load().is_none());
    }

    #[test]
    fn match_locked_bench_paper() {
        let Some(file) = std::env::var_os("STUDIO_CREATIVE_MATCH_INPUT") else {
            return;
        };
        #[derive(Deserialize)]
        struct Paper {
            provider: Provider,
            model: String,
            effort: Option<Effort>,
            registry: std::path::PathBuf,
            tasks: Vec<Case>,
        }
        #[derive(Deserialize)]
        struct Case {
            id: String,
            brief: String,
        }
        let paper: Paper = serde_json::from_slice(&std::fs::read(file).unwrap()).unwrap();
        assert!(paper.registry.join(REGISTRY).is_file());
        let matches: std::collections::BTreeMap<_, _> = paper
            .tasks
            .iter()
            .map(|case| {
                (
                    &case.id,
                    from_local_registry(
                        &paper.registry,
                        paper.provider,
                        &paper.model,
                        paper.effort,
                        &case.brief,
                    )
                    .is_some(),
                )
            })
            .collect();
        assert_eq!(matches.len(), paper.tasks.len());
        println!(
            "CREATIVE_MATCHES {}",
            serde_json::to_string(&matches).unwrap()
        );
    }
}
