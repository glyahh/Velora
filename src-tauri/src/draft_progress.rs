// Only send fixed categories and a count. Never forward partial model text.
const SIGNALS: &[(&str, &[&str])] = &[
    ("color", &["color:", "background:", "background-color:"]),
    ("type", &["font-family:", "font-size:", "letter-spacing:"]),
    ("mobile", &["@media ", "@media("]),
    ("motion", &["@keyframes ", "transition:"]),
    ("nav", &["<nav ", "<nav>"]),
    (
        "section",
        &["<section ", "<section>", "<article ", "<main>"],
    ),
    ("graphic", &["<svg ", "<canvas ", "<img "]),
    ("controls", &["<button", "<input", "<select ", "<textarea"]),
    (
        "click",
        &[
            "listener('click'",
            "listener(\"click\"",
            ".onclick =",
            ".onclick=",
        ],
    ),
    (
        "keyboard",
        &["listener('keydown'", "listener(\"keydown\"", ".onkeydown"],
    ),
    (
        "pointer",
        &[
            "listener('pointer",
            "listener(\"pointer",
            "listener('mousemove",
            "listener(\"mousemove",
            ".onpointer",
        ],
    ),
    ("touch", &["listener('touch", "listener(\"touch"]),
    (
        "scroll",
        &[
            "listener('scroll",
            "listener(\"scroll",
            "listener('wheel",
            "listener(\"wheel",
        ],
    ),
    ("animation", &["requestanimationframe("]),
    (
        "input",
        &[
            "listener('input'",
            "listener(\"input\"",
            "listener('submit'",
            "listener(\"submit\"",
        ],
    ),
    (
        "resize",
        &[
            "new resizeobserver(",
            "listener('resize'",
            "listener(\"resize\"",
        ],
    ),
];

#[derive(Default)]
pub(super) struct Tracker {
    bytes: usize,
    chars: usize,
    seen: u32,
    started: bool,
}

impl Tracker {
    pub(super) fn observe(&mut self, text: &str) -> Option<(usize, Vec<&'static str>)> {
        if text.len() <= self.bytes {
            return None;
        }
        let head = text
            .trim_start()
            .trim_start_matches('\x60')
            .trim_start_matches("html")
            .trim_start_matches("json")
            .trim_start();
        if !self.started {
            let head = if head.starts_with("<!--VELORA") {
                head.split_once("-->")?.1.trim_start()
            } else {
                head
            };
            if !(head
                .get(..9)
                .is_some_and(|s| s.eq_ignore_ascii_case("<!doctype"))
                || head
                    .get(..5)
                    .is_some_and(|s| s.eq_ignore_ascii_case("<html"))
                || (head.starts_with('{') && head.contains("\"edits\"")))
            {
                return None;
            }
            self.started = true;
        }
        // The overlap covers markers split across successive chunks.
        let start = text.floor_char_boundary(self.bytes.saturating_sub(48));
        let chunk = text[start..].to_ascii_lowercase();
        self.chars += text.get(self.bytes..)?.chars().count();
        self.bytes = text.len();
        let mut facts = vec![];
        for (i, (key, patterns)) in SIGNALS.iter().enumerate() {
            if self.seen & (1 << i) == 0 && patterns.iter().any(|s| chunk.contains(s)) {
                facts.push(*key);
                self.seen |= 1 << i;
            }
        }
        Some((self.chars, facts))
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn progress_uses_only_new_document_content() {
        let mut t = Tracker::default();
        assert!(t.observe(r#"{"answer":"<button>"}"#).is_none());
        let mut s =
            "<!--VELORA {}-->\n<!doctype html><body><button>放线</button><script>b.addEventLis"
                .to_owned();
        assert_eq!(t.observe(&s).unwrap().1, vec!["controls"]);
        s.push_str("tener('click',f)");
        assert_eq!(t.observe(&s), Some((s.chars().count(), vec!["click"])));
        assert!(t.observe(&s).is_none());
        s.push_str(";b.addEventListener('keydown',k);b.addEventListener('click',f)");
        assert_eq!(t.observe(&s).unwrap().1, vec!["keyboard"]);
    }
}
