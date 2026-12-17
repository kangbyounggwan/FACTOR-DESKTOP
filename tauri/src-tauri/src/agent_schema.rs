//! Server-proposed calls are limited to a small, explicit JSON Schema subset.
//! Reject unsupported constraints instead of assuming the arguments are safe.
//! Manual MCP calls remain available for tools outside this subset.
use serde_json::{Map, Value};
use sha2::{Digest, Sha256};
use std::collections::BTreeSet;

pub(crate) fn digest(schema: &Map<String, Value>) -> String {
    let mut v = Value::Object(schema.clone());
    v.sort_all_objects();
    hex::encode(Sha256::digest(serde_json::to_vec(&v).expect("JSON value")))
}

fn visible(value: &str) -> bool {
    !value
        .chars()
        .any(|c| c.is_control() || crate::policy::hidden(c))
}
// Version 1 hashes must round-trip identically through the Python service,
// JavaScript bridge and serde_json. Use safe integers for schema literals.
fn portable_integer(value: &Value) -> bool {
    value
        .as_i64()
        .is_some_and(|n| n.unsigned_abs() <= 9_007_199_254_740_991)
}
fn literal(value: &Value) -> bool {
    value.is_null() || value.is_boolean() || value.is_string() || portable_integer(value)
}
fn field(schema: &Value, v: Option<&Value>) -> bool {
    let Some(rule) = schema.as_object() else {
        return false;
    };
    let Some(kind) = rule.get("type").and_then(Value::as_str) else {
        return false;
    };
    if !matches!(kind, "number" | "integer" | "string" | "boolean") {
        return false;
    }
    if !rule.iter().all(|(key, value)| match key.as_str() {
        "type" | "title" | "description" => value.is_string(),
        "enum" => value
            .as_array()
            .is_some_and(|a| !a.is_empty() && a.iter().all(literal)),
        "const" | "default" => literal(value),
        "minimum" | "maximum" | "exclusiveMinimum" | "exclusiveMaximum" => {
            matches!(kind, "integer" | "number") && portable_integer(value)
        }
        "minLength" | "maxLength" => kind == "string" && value.is_u64() && portable_integer(value),
        _ => false,
    }) {
        return false;
    }
    let Some(v) = v else { return true };
    if rule
        .get("enum")
        .is_some_and(|items| !items.as_array().unwrap().contains(v))
        || rule.get("const").is_some_and(|expected| v != expected)
    {
        return false;
    }
    match kind {
        "integer" | "number" => {
            let Some(n) = v.as_f64() else { return false };
            if kind == "integer" && !(v.is_i64() || v.is_u64()) {
                return false;
            }
            n.is_finite()
                && n.abs() <= 9_007_199_254_740_991.0
                && !rule
                    .get("minimum")
                    .is_some_and(|bound| n < bound.as_f64().unwrap())
                && !rule
                    .get("maximum")
                    .is_some_and(|bound| n > bound.as_f64().unwrap())
                && !rule
                    .get("exclusiveMinimum")
                    .is_some_and(|bound| n <= bound.as_f64().unwrap())
                && !rule
                    .get("exclusiveMaximum")
                    .is_some_and(|bound| n >= bound.as_f64().unwrap())
        }
        "boolean" => v.is_boolean(),
        "string" => v.as_str().is_some_and(|s| {
            let n = s.chars().count() as u64;
            visible(s)
                && !rule
                    .get("minLength")
                    .is_some_and(|bound| n < bound.as_u64().unwrap())
                && !rule
                    .get("maxLength")
                    .is_some_and(|bound| n > bound.as_u64().unwrap())
        }),
        _ => false,
    }
}
fn matches_schema(schema: &Map<String, Value>, args: &Map<String, Value>) -> bool {
    if schema.get("type").and_then(Value::as_str) != Some("object")
        || !schema.iter().all(|(key, v)| match key.as_str() {
            "type" | "title" | "description" | "$schema" => v.is_string(),
            "properties" => v.is_object(),
            "additionalProperties" => v.is_boolean(),
            "required" => v.is_array(),
            _ => false,
        })
    {
        return false;
    }
    let Some(properties) = schema.get("properties").and_then(Value::as_object) else {
        return false;
    };
    if let Some(keys) = schema.get("required").and_then(Value::as_array) {
        let mut unique = BTreeSet::new();
        for key in keys {
            let Some(name) = key.as_str() else {
                return false;
            };
            if !unique.insert(name) || !args.contains_key(name) {
                return false;
            }
        }
    }
    args.keys().all(|k| properties.contains_key(k))
        && properties.iter().all(|(k, s)| {
            !k.is_empty()
                && visible(k)
                && !matches!(k.as_str(), "__proto__" | "prototype" | "constructor")
                && field(s, args.get(k))
        })
}

/// Whether `check` can hold arguments to this input schema at all: a flat
/// object of plain fields, each required name among them.
pub(crate) fn supported(schema: &Map<String, Value>) -> bool {
    if schema.get("type").and_then(Value::as_str) != Some("object")
        || !schema.iter().all(|(key, v)| match key.as_str() {
            "type" | "title" | "description" | "$schema" => v.is_string(),
            "properties" => v.is_object(),
            "additionalProperties" => v.is_boolean(),
            "required" => v.is_array(),
            _ => false,
        })
    {
        return false;
    }
    let Some(properties) = schema.get("properties").and_then(Value::as_object) else {
        return false;
    };
    let mut unique = BTreeSet::new();
    let required = schema
        .get("required")
        .and_then(Value::as_array)
        .is_none_or(|keys| {
            keys.iter().all(|key| {
                key.as_str()
                    .is_some_and(|name| unique.insert(name) && properties.contains_key(name))
            })
        });
    required
        && properties.len() <= 32
        && properties.iter().all(|(k, s)| {
            !k.is_empty()
                && visible(k)
                && !matches!(k.as_str(), "__proto__" | "prototype" | "constructor")
                && field(s, None)
        })
}

pub fn check(
    schema: &Map<String, Value>,
    args: &Map<String, Value>,
    expected: &str,
) -> Result<(), String> {
    if digest(schema) != expected {
        return Err("도구 입력 규격이 변경되어 실행하지 않았습니다. 새로 요청하세요.".into());
    }
    if serde_json::to_vec(args).map_or(true, |s| s.len() > 2048) || !matches_schema(schema, args) {
        return Err("승인된 입력 규격으로 확인할 수 없어 실행하지 않았습니다. MCP 도구 연결에서 직접 확인하세요.".into());
    }
    Ok(())
}
#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;
    #[test]
    fn python_and_rust_accept_the_same_proposal_inputs() {
        let cases: Vec<Value> =
            serde_json::from_str(include_str!("../../tests/fixtures/read-input-cases.json"))
                .unwrap();
        assert_eq!(cases.len(), 16);
        for c in cases {
            let schema = json!({"type":"object","properties":{"x":c["field"]},"required":c.get("required").cloned().unwrap_or(json!([]))});
            let args = c
                .get("value")
                .map_or_else(Map::new, |v| Map::from_iter([("x".to_owned(), v.clone())]));
            let schema = schema.as_object().unwrap();
            assert_eq!(
                check(schema, &args, &digest(schema)).is_ok(),
                c["accepted"].as_bool().unwrap(),
                "{}",
                c["name"]
            );
        }
    }
    #[test]
    fn approved_schema_and_arguments_must_match_at_execution() {
        let schema = json!({"required":["target"],"properties":{"label":{"type":"string","minLength":1,"maxLength":4},"target":{"type":"integer","minimum":1,"maximum":100}},"type":"object"});
        let schema = schema.as_object().unwrap();
        let expected = digest(schema);
        let args = json!({"target":10,"label":"서한"});
        assert!(check(schema, args.as_object().unwrap(), &expected).is_ok());
        assert!(check(schema, args.as_object().unwrap(), "wrong").is_err());
        for bad in [
            json!({}),
            json!({"target":"10"}),
            json!({"target":1.25}),
            json!({"target":101}),
            json!({"target":0}),
            json!({"target":1,"hidden":true}),
            json!({"target":1,"label":"길이가 초과됨"}),
        ] {
            assert!(check(schema, bad.as_object().unwrap(), &expected).is_err());
        }
        for unsupported in [
            json!({"type":"string","pattern":"."}),
            json!({"type":"object"}),
            json!({"type":"boolean","enum":true}),
            json!({"type":"string","maxLength":"1"}),
        ] {
            let s = json!({"type":"object","properties":{"x":unsupported}});
            let s = s.as_object().unwrap();
            assert!(check(s, &Map::new(), &digest(s)).is_err());
        }
    }
    #[test]
    fn supported_schemas_are_flat_objects_of_plain_fields() {
        let fastmcp = json!({"type":"object","title":"query_metricArguments","properties":{
            "metric":{"type":"string","enum":["defect_rate","output"],"title":"Metric"},
            "period":{"type":"string","enum":["yesterday","last_7d"],"default":"yesterday"},
            "line":{"type":"string","maxLength":40,"default":""},
            "limit":{"type":"integer","minimum":1,"maximum":50,"default":10}},
            "required":["metric"],"additionalProperties":false});
        assert!(supported(fastmcp.as_object().unwrap()));
        assert!(supported(
            json!({"type":"object","properties":{}})
                .as_object()
                .unwrap()
        ));
        for bad in [
            json!({"type":"object"}),
            json!({"type":"array","properties":{}}),
            json!({"type":"object","properties":{"x":{"type":"string"}},"required":["y"]}),
            json!({"type":"object","properties":{"x":{"type":"string"}},"required":["x","x"]}),
            json!({"type":"object","properties":{"x":{"anyOf":[{"type":"string"},{"type":"null"}]}}}),
            json!({"type":"object","properties":{"x":{"type":"array","items":{"type":"string"}}}}),
            json!({"type":"object","properties":{"x":{"type":"string","pattern":"^a$"}}}),
            json!({"type":"object","properties":{"x":{"type":"string"}},"$defs":{}}),
        ] {
            assert!(!supported(bad.as_object().unwrap()), "{bad}");
        }
    }
    #[test]
    fn canonical_hash_matches_flat_sorted_json() {
        let a = json!({"type":"object","properties":{"z":{"type":"integer","maximum":20},"a":{"type":"string"}}});
        let canonical = r#"{"properties":{"a":{"type":"string"},"z":{"maximum":20,"type":"integer"}},"type":"object"}"#;
        assert_eq!(
            digest(a.as_object().unwrap()),
            hex::encode(Sha256::digest(canonical))
        );
    }
}
