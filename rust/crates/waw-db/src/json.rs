//! JSON compatibility helpers.
//!
//! Prisma `Json` columns are PostgreSQL `jsonb`. `jsonb` reorders object keys
//! and normalizes numbers, so tests and callers must compare **structure**,
//! not serialized bytes or key order. Arrays stay order-sensitive. JSON
//! numbers follow JavaScript `Number` semantics (an integer and the same value
//! written with a decimal point are equal).

use serde_json::Value;

/// Empty JSON array used by Prisma defaults such as `@default("[]")`.
pub fn empty_array() -> Value {
    Value::Array(Vec::new())
}

/// Empty JSON object used by Prisma defaults such as `@default("{}")`.
pub fn empty_object() -> Value {
    Value::Object(serde_json::Map::new())
}

/// Structural equality: object key order is irrelevant, array order is not.
pub fn json_structurally_eq(left: &Value, right: &Value) -> bool {
    match (left, right) {
        (Value::Object(left), Value::Object(right)) => {
            left.len() == right.len()
                && left.iter().all(|(key, left_value)| {
                    right
                        .get(key)
                        .is_some_and(|right_value| json_structurally_eq(left_value, right_value))
                })
        }
        (Value::Array(left), Value::Array(right)) => {
            left.len() == right.len()
                && left
                    .iter()
                    .zip(right)
                    .all(|(left_value, right_value)| json_structurally_eq(left_value, right_value))
        }
        (Value::Number(left), Value::Number(right)) => {
            left == right
                || match (left.as_f64(), right.as_f64()) {
                    (Some(left), Some(right)) => left == right,
                    _ => false,
                }
        }
        _ => left == right,
    }
}

/// Arrays decoded from the database are always JSON arrays, but a legacy row
/// could hold `null` or a scalar. This keeps callers on the `Vec` contract.
pub fn as_array_or_empty(value: Option<Value>) -> Value {
    match value {
        Some(value @ Value::Array(_)) => value,
        _ => empty_array(),
    }
}

/// Objects decoded from the database default to `{}` when absent or `null`.
pub fn as_object_or_empty(value: Option<Value>) -> Value {
    match value {
        Some(value @ Value::Object(_)) => value,
        _ => empty_object(),
    }
}

#[cfg(test)]
mod tests {
    use serde_json::json;

    use super::*;

    #[test]
    fn ignores_object_key_order() {
        let left = json!({"b": 2, "a": {"z": [1, 2], "y": null}});
        let right = json!({"a": {"y": null, "z": [1, 2]}, "b": 2});
        assert!(json_structurally_eq(&left, &right));
        assert!(!json_structurally_eq(
            &left,
            &json!({"b": 2, "a": {"z": [2, 1], "y": null}})
        ));
    }

    #[test]
    fn arrays_are_order_sensitive() {
        assert!(!json_structurally_eq(&json!([1, 2]), &json!([2, 1])));
        assert!(json_structurally_eq(&json!([1, 2]), &json!([1, 2])));
    }

    #[test]
    fn nested_objects_are_checked_recursively() {
        assert!(!json_structurally_eq(
            &json!({"a": {"b": 1}}),
            &json!({"a": {"b": 2}})
        ));
        assert!(!json_structurally_eq(
            &json!({"a": 1}),
            &json!({"a": 1, "b": 2})
        ));
    }

    #[test]
    fn numbers_follow_javascript_semantics() {
        assert!(json_structurally_eq(&json!(1), &json!(1.0)));
        assert!(json_structurally_eq(&json!(-0.0), &json!(0)));
        assert!(!json_structurally_eq(&json!(1), &json!(2)));
    }

    #[test]
    fn scalars_and_nulls_compare_normally() {
        assert!(json_structurally_eq(&Value::Null, &Value::Null));
        assert!(!json_structurally_eq(&Value::Null, &json!(0)));
        assert!(!json_structurally_eq(&json!("1"), &json!(1)));
    }

    #[test]
    fn defaults_are_filled_for_wrong_shapes() {
        assert_eq!(as_array_or_empty(None), json!([]));
        assert_eq!(as_array_or_empty(Some(Value::Null)), json!([]));
        assert_eq!(as_array_or_empty(Some(json!({"a": 1}))), json!([]));
        assert_eq!(as_array_or_empty(Some(json!([1]))), json!([1]));

        assert_eq!(as_object_or_empty(None), json!({}));
        assert_eq!(as_object_or_empty(Some(json!([]))), json!({}));
        assert_eq!(as_object_or_empty(Some(json!({"a": 1}))), json!({"a": 1}));
    }
}
