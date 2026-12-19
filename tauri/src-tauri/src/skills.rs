//! Account-scoped work instructions, scheduled draft rules and reviewed inputs.
//! A click step may keep the control that was pressed and its page, a skill
//! where it was recorded, and an automation where and when it runs. A typed
//! value and a credential are never stored.
//! Video, audio, browser permissions and an execution engine never enter this store.
use crate::{
    factor_auth::Accounts,
    profile,
    protected_data::{store, Protected, Snapshot},
    today,
};
use serde::{Deserialize, Serialize};
use sha2::{Digest, Sha256};
use std::collections::BTreeMap;
use tauri::{Manager, Webview};

const BAD: &str = "SKILLS_FORMAT";

/// The control a click step pressed, for an automation to find it again,
/// and the program it is in when the whole PC was recorded.
#[derive(Clone, Serialize, Deserialize)]
#[serde(deny_unknown_fields)]
struct Event {
    role: String,
    name: String,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    id: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    address: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    program: Option<Program>,
}
#[derive(Clone, Serialize, Deserialize)]
#[serde(deny_unknown_fields)]
struct Step {
    action: String,
    reason: String,
    from: String,
    at: Option<f64>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    event: Option<Event>,
}
#[derive(Clone, Serialize, Deserialize)]
#[serde(deny_unknown_fields)]
struct Field {
    key: String,
    label: String,
    required: bool,
}
#[derive(Clone, Serialize, Deserialize)]
#[serde(deny_unknown_fields)]
struct OrderRules {
    unit: String,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    minimum: Option<u64>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pack: Option<u64>,
    #[serde(default, rename = "reviewAt", skip_serializing_if = "Option::is_none")]
    review_at: Option<u64>,
}
#[derive(Clone, Serialize, Deserialize)]
#[serde(deny_unknown_fields)]
struct Program {
    file: String,
    name: String,
}
/// Where a skill was recorded, or where an automation runs.
#[derive(Clone, Serialize, Deserialize)]
#[serde(deny_unknown_fields)]
struct Target {
    kind: String,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    program: Option<Program>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    address: Option<String>,
}
#[derive(Clone, Serialize, Deserialize)]
#[serde(deny_unknown_fields)]
struct Skill {
    id: String,
    name: String,
    dept: String,
    purpose: String,
    kind: String,
    systems: Vec<String>,
    terms: Vec<String>,
    fields: Vec<Field>,
    steps: Vec<Step>,
    #[serde(
        default,
        rename = "orderRules",
        skip_serializing_if = "Option::is_none"
    )]
    order_rules: Option<OrderRules>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    target: Option<Target>,
}
type Values = BTreeMap<String, String>;
#[derive(Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
struct Plan {
    id: String,
    skill_id: String,
    values: Values,
    start: String,
    time: String,
    repeat: String,
    last_day: String,
    enabled: bool,
}
#[derive(Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
struct Automation {
    id: String,
    skill_id: String,
    name: String,
    target: Target,
    start: String,
    time: String,
    repeat: String,
    last_day: String,
    enabled: bool,
    #[serde(default, skip_serializing_if = "std::ops::Not::not")]
    sign_in: bool,
    #[serde(default, skip_serializing_if = "Vec::is_empty")]
    conditions: Vec<Condition>,
}
/// What an automation looks for in each run: days by a rule of the day it
/// runs, or the entry of one field of a search bar.
#[derive(Clone, Serialize, Deserialize)]
#[serde(tag = "kind", rename_all = "snake_case", deny_unknown_fields)]
enum Condition {
    Days { rule: String },
    Field { name: String, value: String },
}
const DAY_RULES: [&str; 6] = [
    "today",
    "yesterday",
    "this-week",
    "last-week",
    "this-month",
    "last-month",
];
/// A row of the schedule: a draft to prepare or an automation to run.
#[derive(Clone)]
enum Planned {
    Draft(Plan),
    Run(Automation),
}
/// The library as it is written. Automations have their own key, left out
/// while there is none, so a file without them stays what it was. In memory
/// `Library` keeps its four fields and holds both kinds of schedule in
/// `plans`: the code that makes an empty library and removes an empty file
/// lists those fields.
#[derive(Serialize, Deserialize)]
#[serde(deny_unknown_fields)]
struct Stored {
    v: u8,
    skills: Vec<Skill>,
    drafts: Vec<Draft>,
    plans: Vec<Plan>,
    #[serde(default, skip_serializing_if = "Vec::is_empty")]
    automations: Vec<Automation>,
}
impl From<Stored> for Library {
    fn from(file: Stored) -> Self {
        let plans = file.plans.into_iter().map(Planned::Draft);
        let runs = file.automations.into_iter().map(Planned::Run);
        Self {
            v: file.v,
            skills: file.skills,
            drafts: file.drafts,
            plans: plans.chain(runs).collect(),
        }
    }
}
impl From<Library> for Stored {
    fn from(data: Library) -> Self {
        let (mut plans, mut automations) = (vec![], vec![]);
        for row in data.plans {
            match row {
                Planned::Draft(plan) => plans.push(plan),
                Planned::Run(run) => automations.push(run),
            }
        }
        Self {
            v: data.v,
            skills: data.skills,
            drafts: data.drafts,
            plans,
            automations,
        }
    }
}
#[derive(Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
struct Draft {
    id: String,
    skill: Skill,
    values: Values,
    created: u64,
    day: String,
    plan_id: String,
}
#[derive(Clone, Serialize, Deserialize)]
#[serde(from = "Stored", into = "Stored")]
#[serde(deny_unknown_fields)]
pub struct Library {
    v: u8,
    skills: Vec<Skill>,
    drafts: Vec<Draft>,
    plans: Vec<Planned>,
}
fn scope(app: &str, account: &str) -> [u8; 32] {
    let mut h = Sha256::new();
    h.update(b"factor-work-skills-v1\0");
    h.update(app.as_bytes());
    h.update(b"\0");
    h.update(account.as_bytes());
    h.finalize().into()
}
/// What the click watcher calls a control.
pub(crate) const ROLES: [&str; 14] = [
    "button", "link", "menu", "tab", "check", "radio", "combo", "edit", "tree", "header",
    "password", "item", "text", "other",
];
/// An automation id worth keeping: a plain identifier without a run of four
/// digits, which is what a generated one carries.
pub(crate) fn ident(id: &str) -> bool {
    let bytes = id.as_bytes();
    bytes.len() <= 64
        && bytes.first().is_some_and(u8::is_ascii_alphabetic)
        && bytes
            .iter()
            .all(|b| b.is_ascii_alphanumeric() || b"_.:-".contains(b))
        && !bytes
            .windows(4)
            .any(|run| run.iter().all(u8::is_ascii_digit))
}
/// An http or https address without user info, written the way a URL parser
/// reads it. The renderer applies the same rule.
pub(crate) fn address(text: &str) -> bool {
    let host = ["https://", "http://"]
        .iter()
        .find_map(|scheme| text.strip_prefix(scheme))
        .and_then(|rest| rest.split(['/', '?', '#']).next());
    let odd =
        |c: char| c.is_whitespace() || c.is_control() || c == '\\' || crate::policy::hidden(c);
    host.is_some_and(|host| !host.is_empty() && !host.contains('@'))
        && text.encode_utf16().count() <= 300
        && !text.contains(odd)
        && url::Url::parse(text).is_ok()
}
fn valid(data: &Library) -> Result<(), String> {
    let bounded = |s: &str| s.len() <= 4096 && !s.contains('\0') && !s.starts_with("data:");
    let values = |v: &Values| v.len() <= 16 && v.iter().all(|(k, x)| k.len() <= 48 && bounded(x));
    // Lengths are UTF-16 units, the unit the renderer counts in.
    let line = |s: &str, most: usize| {
        bounded(s) && !s.contains(['\r', '\n', '\t']) && s.encode_utf16().count() <= most
    };
    let named = |s: &str, most: usize| line(s, most) && !s.trim().is_empty();
    let program = |p: &Program| {
        named(&p.file, 64) && !p.file.contains(['/', '\\', ':']) && named(&p.name, 60)
    };
    let target = |t: &Target| {
        matches!(t.kind.as_str(), "browser" | "program")
            && t.address.as_deref().is_none_or(address)
            && t.program.as_ref().is_none_or(program)
    };
    let event = |e: &Event| {
        ROLES.contains(&e.role.as_str())
            && line(&e.name, 40)
            && e.id.as_deref().is_none_or(ident)
            && e.address.as_deref().is_none_or(address)
            && e.program.as_ref().is_none_or(program)
    };
    let skill = |s: &Skill| {
        matches!(s.kind.as_str(), "purchase" | "document")
            && [&s.id, &s.name, &s.dept, &s.purpose]
                .into_iter()
                .all(|s| bounded(s))
            && s.order_rules.as_ref().is_none_or(|r| {
                let checks = [r.minimum, r.pack, r.review_at];
                s.kind == "purchase"
                    && !r.unit.trim().is_empty()
                    && bounded(&r.unit)
                    && r.unit.encode_utf16().count() <= 12
                    && checks.iter().any(Option::is_some)
                    && checks
                        .iter()
                        .flatten()
                        .all(|v| (1..=999_999_999_999).contains(v))
            })
            && s.steps.len() <= 50
            && !s.steps.is_empty()
            && s.steps.iter().all(|x| {
                bounded(&x.action)
                    && bounded(&x.reason)
                    && x.at.is_none_or(|t| (0.0..=14400.0).contains(&t))
                    && matches!(
                        x.from.as_str(),
                        "manual" | "scene" | "factor" | "template" | "click"
                    )
                    && x.event.as_ref().is_none_or(event)
            })
            && s.target.as_ref().is_none_or(target)
            && !s.fields.is_empty()
            && s.fields.len() <= 16
            && s.fields
                .iter()
                .all(|f| f.key.len() <= 48 && bounded(&f.label))
            && s.terms.len() <= 20
            && s.systems.len() <= 12
            && s.terms.iter().chain(s.systems.iter()).all(|x| bounded(x))
    };
    // A draft is a document: it never carries a place to run at or a control.
    let plain = |s: &Skill| s.target.is_none() && s.steps.iter().all(|x| x.event.is_none());
    let run = |a: &Automation| {
        a.id.len() <= 64
            && named(&a.name, 60)
            && target(&a.target)
            && match a.target.kind.as_str() {
                "browser" => a.target.address.is_some(),
                _ => a.target.program.is_some(),
            }
            && a.start.len() == 10
            && a.last_day.len() <= 10
            && a.time.len() == 5
            && matches!(
                a.repeat.as_str(),
                "manual" | "once" | "daily" | "weekdays" | "weekly"
            )
            && a.conditions.len() <= 6
            && a.conditions.iter().all(|c| match c {
                Condition::Days { rule } => DAY_RULES.contains(&rule.as_str()),
                Condition::Field { name, value } => named(name, 40) && named(value, 80),
            })
            && data.skills.iter().any(|s| s.id == a.skill_id)
    };
    let runs = data.plans.iter().filter(|p| matches!(p, Planned::Run(_)));
    let runs = runs.count();
    if data.v != 1
        || data.skills.len() > 80
        || data.plans.len() - runs > 40
        || runs > 20
        || data.drafts.len() > 100
        || !data.skills.iter().all(skill)
        || !data.drafts.iter().all(|d| {
            skill(&d.skill)
                && plain(&d.skill)
                && values(&d.values)
                && d.id.len() <= 64
                && d.plan_id.len() <= 64
                && d.day.len() == 10
        })
        || !data.plans.iter().all(|p| match p {
            Planned::Draft(p) => {
                values(&p.values)
                    && p.id.len() <= 64
                    && p.skill_id.len() <= 64
                    && p.start.len() == 10
                    && p.last_day.len() <= 10
                    && p.time.len() == 5
                    && matches!(p.repeat.as_str(), "once" | "daily" | "weekdays" | "weekly")
            }
            Planned::Run(a) => run(a),
        })
    {
        return Err(BAD.into());
    }
    Ok(())
}
impl Protected for Library {
    fn empty() -> Self {
        Self {
            v: 1,
            skills: vec![],
            drafts: vec![],
            plans: vec![],
        }
    }
    fn validate(&self) -> Result<(), String> {
        valid(self)
    }
    fn is_empty(&self) -> bool {
        self.skills.is_empty() && self.plans.is_empty() && self.drafts.is_empty()
    }
}

#[tauri::command]
pub fn skill_store(
    window: Webview,
    generation: u64,
    update: Option<Snapshot<Library>>,
) -> Result<Snapshot<Library>, String> {
    let p = profile(&window)?;
    let session = window.state::<Accounts>();
    let account = session.schedule_scope(Some(generation))?;
    let result = store(
        &today::storage_root(&window)?.join("skills-v1"),
        &scope(&p.identifier, &account),
        update,
    )?;
    session.schedule_scope(Some(generation))?;
    Ok(result)
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::protected_data::{load, STALE};
    use std::fs;
    #[test]
    fn protected_workspace_is_partitioned_and_rejects_lost_updates() {
        let scratch = std::env::temp_dir().join(format!(
            "factor-skills-{}-{}",
            std::process::id(),
            getrandom::u64().unwrap()
        ));
        let a = scope("test", "one");
        let b = scope("test", "two");
        let mut snap = store::<Library>(&scratch, &a, None).unwrap();
        snap.data.skills.push(serde_json::from_value(serde_json::json!({
           "id":"qa","name":"private-canary","purpose":"구매 업무","dept":"구매","kind":"document",
           "fields":[{"key":"arg1","label":"품목","required":true}],"steps":[{"action":"요청 확인","reason":"수량 확인","from":"scene","at":4.762}],"systems":[],"terms":[]
        })).unwrap());
        let result = store::<Library>(&scratch, &a, Some(snap)).unwrap();
        let mut fetched = store::<Library>(&scratch, &a, None).unwrap();
        assert_eq!(fetched.data.skills[0].name, "private-canary");
        assert_eq!(fetched.data.skills[0].steps[0].at, Some(4.762));
        assert!(store::<Library>(&scratch, &b, None)
            .unwrap()
            .data
            .skills
            .is_empty());
        let path = scratch.join(hex::encode(a)).with_extension("dat");
        let bytes = fs::read(&path).unwrap();
        assert!(!String::from_utf8_lossy(&bytes).contains("private-canary"));
        assert!(load::<Library>(&path, &b).is_err());
        fetched.data.skills[0].name = "수정".into();
        let mut newest = store::<Library>(&scratch, &a, Some(fetched)).unwrap();
        assert_eq!(
            store::<Library>(&scratch, &a, Some(result)).err().unwrap(),
            STALE
        );
        newest.data.skills.clear();
        store::<Library>(&scratch, &a, Some(newest)).unwrap();
        assert!(!path.exists());
        fs::remove_dir_all(scratch).unwrap();
    }
    #[test]
    fn no_media_or_script_fields_in_the_store() {
        assert!(serde_json::from_str::<Library>(
            r#"{"v":1,"skills":[],"plans":[],"drafts":[],"video":"data:video/"}"#
        )
        .is_err());
        assert!(serde_json::from_str::<Step>(
            r#"{"from":"manual","action":"1","reason":"2","script":"run"}"#
        )
        .is_err());
    }
    /// A recorded skill with one click step, and an automation made from it.
    fn recorded() -> serde_json::Value {
        serde_json::json!({"v":1,
            "skills":[{"id":"s-a","name":"설비 조회","dept":"생산팀","purpose":"설비 상태 확인","kind":"document",
                "systems":[],"terms":[],"fields":[{"key":"arg0","label":"설비","required":true}],
                "steps":[{"action":"‘조회’ 버튼 클릭","reason":"상태 확인","from":"click","at":1.5,
                    "event":{"role":"button","name":"조회","id":"btn-query","address":"https://mes.example.invalid/equipment"}}],
                "target":{"kind":"browser","program":{"file":"chrome.exe","name":"Google Chrome"},"address":"https://mes.example.invalid/equipment"}}],
            "drafts":[],"plans":[],
            "automations":[{"id":"s-r","skillId":"s-a","name":"설비 조회","target":{"kind":"browser","address":"https://mes.example.invalid/equipment"},
                "start":"2026-12-17","time":"09:00","repeat":"weekdays","lastDay":"","enabled":true,"signIn":true}]})
    }
    fn check(doc: serde_json::Value) -> Result<(), String> {
        valid(&serde_json::from_value(doc).map_err(|_| BAD)?)
    }
    /// `recorded()` with the value at `at` replaced, or removed for a null.
    fn with(at: &str, value: serde_json::Value) -> serde_json::Value {
        let mut doc = recorded();
        let (parent, key) = at.rsplit_once('/').unwrap();
        let parent = doc.pointer_mut(parent).unwrap().as_object_mut().unwrap();
        if value.is_null() {
            parent.remove(key);
        } else {
            parent.insert(key.into(), value);
        }
        doc
    }
    #[test]
    fn a_library_without_the_new_keys_is_written_as_before() {
        const SKILL: &str = r#"{"id":"s-a","name":"설비 조회","dept":"생산팀","purpose":"설비 상태 확인","kind":"document","systems":["MES"],"terms":[],"fields":[{"key":"arg0","label":"설비","required":true}],"steps":[{"action":"‘조회’ 버튼 클릭","reason":"상태 확인","from":"click","at":1.5}]}"#;
        let old = format!(
            r#"{{"v":1,"skills":[{SKILL}],"drafts":[{{"id":"s-d","skill":{SKILL},"values":{{"arg0":"프레스 2호"}},"created":1,"day":"2026-12-16","planId":""}}],"plans":[{{"id":"s-p","skillId":"s-a","values":{{"arg0":"프레스 2호"}},"start":"2026-12-17","time":"09:00","repeat":"daily","lastDay":"","enabled":true}}]}}"#
        );
        let data: Library = serde_json::from_str(&old).unwrap();
        valid(&data).unwrap();
        assert_eq!(serde_json::to_string(&data).unwrap(), old);
        // An empty library is the four keys it always was.
        let empty = r#"{"v":1,"skills":[],"drafts":[],"plans":[]}"#;
        let data: Library = serde_json::from_str(empty).unwrap();
        assert_eq!(serde_json::to_string(&data).unwrap(), empty);
    }
    #[test]
    fn a_recorded_place_a_pressed_control_and_an_automation_are_kept() {
        use serde_json::{json, Value};
        let doc = recorded();
        let data: Library = serde_json::from_value(doc.clone()).unwrap();
        valid(&data).unwrap();
        assert_eq!(serde_json::to_value(&data).unwrap(), doc);
        // Each new key may be absent, and an absent one is not written.
        for gone in [
            "/skills/0/target",
            "/skills/0/target/program",
            "/skills/0/steps/0/event",
            "/skills/0/steps/0/event/id",
            "/skills/0/steps/0/event/address",
            "/skills/0/steps/0/event/program",
            "/automations/0/signIn",
            "/automations",
        ] {
            let doc = with(gone, Value::Null);
            let data: Library = serde_json::from_value(doc.clone()).unwrap();
            valid(&data).unwrap();
            assert_eq!(serde_json::to_value(&data).unwrap(), doc, "{gone}");
        }
        // Signing in is written only when chosen.
        let asked: Library =
            serde_json::from_value(with("/automations/0/signIn", json!(false))).unwrap();
        let written = serde_json::to_value(&asked).unwrap();
        assert_eq!(written, with("/automations/0/signIn", Value::Null));
        for (at, value) in [
            ("/skills/0/steps/0/event/name", json!("")),
            ("/skills/0/steps/0/event/name", json!("가".repeat(40))),
            ("/skills/0/steps/0/event/role", json!("other")),
            ("/skills/0/steps/0/event/id", json!("a")),
            (
                "/skills/0/steps/0/event/id",
                json!("ctl00_Main.Grid:row-123"),
            ),
            ("/skills/0/steps/0/event/id", json!("a".repeat(64))),
            (
                "/skills/0/steps/0/event/address",
                json!("http://127.0.0.1:54396/p1"),
            ),
            (
                "/skills/0/target/address",
                json!("https://mes.example.invalid"),
            ),
            (
                "/automations/0/target/address",
                json!("https://mes.example.invalid/list?tab=2#top"),
            ),
            (
                "/automations/0/target/address",
                json!(format!("https://mes.example.invalid/{}", "a".repeat(272))),
            ),
            (
                "/skills/0/steps/0/event/program",
                json!({"file":"EXCEL.EXE","name":"Microsoft Excel"}),
            ),
            ("/skills/0/target/kind", json!("program")),
            ("/skills/0/target/program/file", json!("a".repeat(64))),
            ("/skills/0/target/program/name", json!("가".repeat(60))),
            (
                "/automations/0/target",
                json!({"kind":"program","program":{"file":"erp.exe","name":"ERP"}}),
            ),
            ("/automations/0/repeat", json!("manual")),
            ("/automations/0/name", json!("가".repeat(60))),
        ] {
            assert_eq!(check(with(at, value.clone())), Ok(()), "{at} {value}");
        }
    }
    #[test]
    fn new_fields_outside_their_bounds_are_refused() {
        use serde_json::json;
        for (at, value) in [
            ("/skills/0/steps/0/event/role", json!("window")),
            ("/skills/0/steps/0/event/role", json!("")),
            ("/skills/0/steps/0/event/name", json!("가".repeat(41))),
            ("/skills/0/steps/0/event/name", json!("조회\n삭제")),
            ("/skills/0/steps/0/event/name", json!(7)),
            ("/skills/0/steps/0/event/id", json!("")),
            ("/skills/0/steps/0/event/id", json!("9x")),
            ("/skills/0/steps/0/event/id", json!("_x")),
            ("/skills/0/steps/0/event/id", json!("btn 1")),
            ("/skills/0/steps/0/event/id", json!("btn/1")),
            ("/skills/0/steps/0/event/id", json!("조회")),
            ("/skills/0/steps/0/event/id", json!("row-1234")),
            ("/skills/0/steps/0/event/id", json!("a".repeat(65))),
            ("/skills/0/steps/0/event/value", json!("홍길동")),
            ("/skills/0/steps/0/event/x", json!(0.5)),
            (
                "/skills/0/steps/0/event/program",
                json!({"file":"C:\\Office\\EXCEL.EXE","name":"Microsoft Excel"}),
            ),
            (
                "/skills/0/steps/0/event/program",
                json!({"file":"EXCEL.EXE","name":" "}),
            ),
            (
                "/skills/0/steps/0/event/program",
                json!({"file":"EXCEL.EXE","name":"Excel","args":"/x"}),
            ),
            ("/skills/0/target/kind", json!("tab")),
            ("/skills/0/target/path", json!("C:\\ERP\\erp.exe")),
            ("/skills/0/target/program/file", json!("")),
            ("/skills/0/target/program/file", json!(" ")),
            ("/skills/0/target/program/file", json!("C:\\ERP\\erp.exe")),
            ("/skills/0/target/program/file", json!("bin/erp.exe")),
            ("/skills/0/target/program/file", json!("erp.exe:1")),
            ("/skills/0/target/program/file", json!("a".repeat(65))),
            ("/skills/0/target/program/name", json!("")),
            ("/skills/0/target/program/name", json!("가".repeat(61))),
            ("/skills/0/target/program/name", json!("Google\tChrome")),
            ("/skills/0/target/program/args", json!("--profile")),
            ("/automations/0/skillId", json!("s-b")),
            ("/automations/0/skillId", json!("purchase")),
            ("/automations/0/name", json!(" ")),
            ("/automations/0/name", json!("가".repeat(61))),
            ("/automations/0/target", json!({"kind":"browser"})),
            ("/automations/0/target", json!({"kind":"program"})),
            (
                "/automations/0/target",
                json!({"kind":"program","address":"https://mes.example.invalid/"}),
            ),
            (
                "/automations/0/target",
                json!({"kind":"browser","program":{"file":"chrome.exe","name":"Chrome"}}),
            ),
            ("/automations/0/start", json!("2026-12-7")),
            ("/automations/0/time", json!("9:00")),
            ("/automations/0/lastDay", json!("2026-12-17T")),
            ("/automations/0/repeat", json!("hourly")),
            ("/automations/0/signIn", json!("yes")),
            ("/automations/0/password", json!("made-up")),
            ("/automations/0/values", json!({})),
        ] {
            assert_eq!(
                check(with(at, value.clone())),
                Err(BAD.into()),
                "{at} {value}"
            );
        }
        for bad in [
            "ftp://mes.example.invalid/po",
            "file:///C:/po.html",
            "javascript:alert(1)",
            "data:text/html,po",
            "mes.example.invalid/po",
            "//mes.example.invalid/po",
            "https://",
            "https:///po",
            "HTTPS://mes.example.invalid/po",
            "https://kim:made-up@mes.example.invalid/po",
            "https://kim@mes.example.invalid/po",
            "https://mes.example.invalid\\@evil.example.invalid/",
            "https://mes.example.invalid/a b",
            "https://mes.example.invalid/po\n",
            " https://mes.example.invalid/po",
            "https://mes.example.invalid/\u{200b}po",
            "https://mes.example.invalid:99999/po",
            &format!("https://mes.example.invalid/{}", "a".repeat(273)),
        ] {
            assert!(!address(bad), "{bad}");
            for at in [
                "/skills/0/steps/0/event/address",
                "/skills/0/target/address",
                "/automations/0/target/address",
            ] {
                assert_eq!(check(with(at, json!(bad))), Err(BAD.into()), "{at} {bad}");
            }
        }
        assert!(address("https://mes.example.invalid/발주/목록"));
        assert!(ident("btn-query") && ROLES.contains(&"password"));

        // At most twenty automations, apart from the forty draft plans.
        let many = |count: usize| {
            let mut doc = recorded();
            let one = doc["automations"][0].clone();
            doc["automations"] = (0..count).map(|_| one.clone()).collect();
            doc
        };
        assert_eq!(check(many(20)), Ok(()));
        assert_eq!(check(many(21)), Err(BAD.into()));
        // An automation needs its skill, so none is left in an emptied library.
        let mut alone = recorded();
        alone["skills"] = json!([]);
        assert_eq!(check(alone), Err(BAD.into()));
        // A draft is the procedure alone.
        for kept in ["target", "event"] {
            let mut doc = recorded();
            let mut skill = doc["skills"][0].clone();
            let step = skill["steps"][0].as_object_mut().unwrap();
            if kept == "target" {
                step.remove("event");
            } else {
                skill.as_object_mut().unwrap().remove("target");
            }
            doc["drafts"] = json!([{"id":"s-d","skill":skill,"values":{"arg0":"프레스"},
                "created":1,"day":"2026-12-16","planId":""}]);
            assert_eq!(check(doc.clone()), Err(BAD.into()), "{kept}");
            let plain = doc["drafts"][0]["skill"].as_object_mut().unwrap();
            plain.remove("target");
            plain["steps"][0].as_object_mut().unwrap().remove("event");
            assert_eq!(check(doc), Ok(()), "{kept}");
        }
    }
}
