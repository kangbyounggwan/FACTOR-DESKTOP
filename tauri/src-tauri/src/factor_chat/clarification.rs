//! The server proposes inert fields, never a tool invocation for this PC.
//! Check the structural limits before passing the response across IPC.
use serde::{Deserialize, Serialize};
use std::collections::HashSet;

#[derive(Deserialize, Serialize)]
#[serde(rename_all = "lowercase")]
enum Kind {
    Choice,
    Confirm,
    Detail,
}
#[derive(Deserialize, Serialize)]
#[serde(deny_unknown_fields)]
struct OptionText {
    label: String,
    hint: String,
}

#[derive(Deserialize, Serialize)]
#[serde(deny_unknown_fields)]
pub(super) struct Clarification {
    kind: Kind,
    prompt: String,
    options: Vec<OptionText>,
}

fn label(value: &str, limit: usize) -> bool {
    !value.is_empty()
        && value.trim() == value
        && value.encode_utf16().count() <= limit
        && !value
            .chars()
            .any(|c| c.is_control() || crate::policy::hidden(c) || matches!(c, '<' | '>'))
}

impl Clarification {
    pub(super) fn valid(&self) -> bool {
        if !label(&self.prompt, 200) {
            return false;
        }
        match self.kind {
            Kind::Detail => return self.options.is_empty(),
            Kind::Confirm if self.options.len() != 2 => return false,
            _ => {}
        }
        let mut seen = HashSet::new();
        (2..=4).contains(&self.options.len())
            && self.options.iter().all(|o| {
                label(&o.label, 56)
                    && (o.hint.is_empty() || label(&o.hint, 110))
                    && seen.insert(o.label.to_lowercase())
            })
    }
}

#[derive(Deserialize, Serialize)]
#[serde(deny_unknown_fields)]
pub(super) struct Suggestion {
    topic: String,
    condition: String,
    rule: String,
    replaces: usize,
}
impl Suggestion {
    pub(super) fn valid(&self) -> bool {
        label(&self.topic, 56)
            && label(&self.condition, 100)
            && label(&self.rule, 200)
            && self.rule.chars().count() >= 4
            && self.replaces <= 8
    }
}

#[derive(Deserialize, Serialize)]
#[serde(rename_all = "lowercase")]
enum Source {
    Prior,
    Profile,
    Rule,
    Skill,
}
#[derive(Deserialize, Serialize)]
#[serde(deny_unknown_fields)]
pub(super) struct Reference {
    source: Source,
    text: String,
}
impl Reference {
    pub(super) fn allowed_for(&self, verified: &crate::factor_auth::WorkProfile) -> bool {
        match self.source {
            Source::Prior | Source::Rule => true,
            Source::Skill => !verified.personal && !verified.department.is_empty(),
            Source::Profile if !verified.personal => {
                let dept = &verified.department;
                let job = &verified.job_title;
                (!dept.is_empty() && self.text == format!("부서 {dept}"))
                    || (!job.is_empty() && self.text == format!("직무 {job}"))
                    || (!dept.is_empty()
                        && !job.is_empty()
                        && self.text == format!("부서 {dept} · 직무 {job}"))
            }
            Source::Profile => false,
        }
    }

    pub(super) fn valid_batch(items: &[Self]) -> bool {
        let mut counts = [0; 4];
        items.len() <= 8
            && items.iter().all(|r| {
                let (index, max) = match r.source {
                    Source::Prior => (0, 2),
                    Source::Profile => (1, 1),
                    Source::Rule => (2, 4),
                    Source::Skill => (3, 2),
                };
                counts[index] += 1;
                counts[index] <= max
                    && label(&r.text, if index == 0 { 200 } else { 380 })
                    && !r.text.contains('@')
            })
    }
}
