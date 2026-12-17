//! Local user-confirmed work rules and explicitly bookmarked questions.
//! Never store automatic conversation history or assistant responses here.
use crate::{
    factor_auth::Accounts,
    profile,
    protected_data::{store, Protected, Snapshot},
    today,
};
use serde::{Deserialize, Serialize};
use sha2::{Digest, Sha256};
use std::collections::HashSet;
use tauri::{Manager, Webview};

const BAD: &str = "CONTEXT_FORMAT";

#[derive(Deserialize, Serialize)]
#[serde(deny_unknown_fields)]
struct Rule {
    id: String,
    scope: String,
    topic: String,
    condition: String,
    rule: String,
    updated: u64,
}
#[derive(Deserialize, Serialize)]
#[serde(deny_unknown_fields)]
struct Bookmark {
    scope: String,
    question: String,
}
#[derive(Deserialize, Serialize)]
#[serde(deny_unknown_fields)]
pub struct WorkContext {
    v: u8,
    enabled: bool,
    history: bool,
    profile: bool,
    skills: bool,
    #[serde(
        default,
        rename = "skillScope",
        skip_serializing_if = "Option::is_none"
    )]
    skill_scope: Option<String>,
    rules: Vec<Rule>,
    #[serde(default)]
    bookmarks: Vec<Bookmark>,
}
fn valid_scope(value: &str) -> bool {
    value.len() == 64
        && value
            .bytes()
            .all(|b| b.is_ascii_hexdigit() && !b.is_ascii_uppercase())
}
fn field(s: &str, limit: usize) -> bool {
    !s.is_empty()
        && s.trim() == s
        && s.encode_utf16().count() <= limit
        && !s
            .chars()
            .any(|c| c.is_control() || crate::policy::hidden(c) || matches!(c, '<' | '>' | '@'))
}
fn partition(app: &str, account: &str) -> [u8; 32] {
    Sha256::digest(format!("factor-work-context-v1\0{app}\0{account}")).into()
}
impl Protected for WorkContext {
    fn empty() -> Self {
        Self {
            v: 1,
            enabled: true,
            history: true,
            profile: true,
            skills: false,
            skill_scope: None,
            rules: vec![],
            bookmarks: vec![],
        }
    }
    fn validate(&self) -> Result<(), String> {
        let mut seen = HashSet::new();
        let mut questions = HashSet::new();
        if self.v != 1
            || self.skill_scope.as_deref().is_some_and(|s| !valid_scope(s))
            || self.bookmarks.len() > 20
            || self.bookmarks.iter().any(|item| {
                !valid_scope(&item.scope)
                    || !field(&item.question, 200)
                    || !questions.insert((&item.scope, &item.question))
            })
            || self.rules.len() > 80
            || self.rules.iter().any(|r| {
                r.id.len() != 36
                    || !r.id.bytes().all(|b| b.is_ascii_hexdigit() || b == b'-')
                    || !seen.insert(&r.id)
                    || (r.scope != "personal" && !valid_scope(&r.scope))
                    || !field(&r.topic, 56)
                    || !field(&r.condition, 100)
                    || !field(&r.rule, 200)
                    || r.rule.chars().count() < 4
                    || !(1..=8_640_000_000_000_000).contains(&r.updated)
            })
        {
            return Err(BAD.into());
        }
        Ok(())
    }
    fn is_empty(&self) -> bool {
        self.enabled
            && self.history
            && self.profile
            && !self.skills
            && self.rules.is_empty()
            && self.bookmarks.is_empty()
    }
}
#[tauri::command]
pub fn context_store(
    window: Webview,
    generation: u64,
    update: Option<Snapshot<WorkContext>>,
) -> Result<Snapshot<WorkContext>, String> {
    let p = profile(&window)?;
    let accounts = window.state::<Accounts>();
    let account = accounts.schedule_scope(Some(generation))?;
    let result = store(
        &today::storage_root(&window)?.join("work-context-v1"),
        &partition(&p.identifier, &account),
        update,
    )?;
    accounts.schedule_scope(Some(generation))?;
    Ok(result)
}
#[cfg(test)]
mod tests {
    use super::*;
    use std::fs;
    #[test]
    fn bookmarks_are_bounded_and_older_local_settings_still_load() {
        let mut data: WorkContext = serde_json::from_value(serde_json::json!({
            "v":1, "enabled":true,"profile":true,"history":true,"skills":false,"rules":[]
        }))
        .unwrap();
        assert!(data.is_empty());
        let bookmark = |i| Bookmark {
            scope: "a".repeat(64),
            question: format!("질문 {i}"),
        };
        data.bookmarks.push(bookmark(0));
        assert!(!data.is_empty());
        assert!(data.validate().is_ok());
        data.bookmarks.push(bookmark(0));
        assert!(data.validate().is_err());
        data.bookmarks = (0..21).map(bookmark).collect();
        assert!(data.validate().is_err());
        data.bookmarks = vec![bookmark(1)];
        data.bookmarks[0].scope = "another".into();
        assert!(data.validate().is_err());
    }
    #[test]
    fn confirmed_context_is_encrypted_partitioned_and_deletable() {
        let scratch = std::env::temp_dir().join(format!(
            "factor-context-{}-{}",
            std::process::id(),
            getrandom::u64().unwrap()
        ));
        let a = partition("app", "a");
        let b = partition("app", "b");
        let mut snap = store::<WorkContext>(&scratch, &a, None).unwrap();
        assert!(snap.data.is_empty());
        let sample = || Rule {
            id: "b17f99a7-9875-43dc-bd01-909b7eda10bb".into(),
            scope: "personal".into(),
            topic: "조달".into(),
            condition: "긴급 주문".into(),
            rule: "private-rule-canary".into(),
            updated: 100,
        };
        snap.data.rules.push(sample());
        snap.data.bookmarks.push(Bookmark {
            scope: "b".repeat(64),
            question: "private-question-canary".into(),
        });
        snap.data.rules.push(sample());
        assert!(snap.data.validate().is_err());
        snap.data.rules.pop();
        let mut stale = store(&scratch, &a, Some(snap)).unwrap();
        assert!(store::<WorkContext>(&scratch, &b, None)
            .unwrap()
            .data
            .rules
            .is_empty());
        let path = scratch.join(hex::encode(a)).with_extension("dat");
        assert!(!String::from_utf8_lossy(&fs::read(&path).unwrap()).contains("private-rule-canary"));
        assert!(
            !String::from_utf8_lossy(&fs::read(&path).unwrap()).contains("private-question-canary")
        );
        assert!(store::<WorkContext>(&scratch, &b, None)
            .unwrap()
            .data
            .bookmarks
            .is_empty());
        let mut changed = store::<WorkContext>(&scratch, &a, None).unwrap();
        changed.data.rules[0].rule = "다시 검토할 것".into();
        let mut saved = store(&scratch, &a, Some(changed)).unwrap();
        stale.data.rules.clear();
        assert_eq!(
            store(&scratch, &a, Some(stale)).err().unwrap(),
            crate::protected_data::STALE
        );
        saved.data.rules.clear();
        assert_eq!(saved.data.bookmarks[0].question, "private-question-canary");
        saved.data.bookmarks.clear();
        store(&scratch, &a, Some(saved)).unwrap();
        assert!(!path.exists());
        fs::remove_dir_all(scratch).unwrap();
    }
}
