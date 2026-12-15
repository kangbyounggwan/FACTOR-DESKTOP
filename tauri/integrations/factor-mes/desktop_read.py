"""Optional server-side adapter for FACTOR desktop v1 read suggestions.

Use a server-owned per-company registry, after resolving employee permissions.
This module has no discovery, invocation, or persistence side effects. It never
takes an executable path, URL, credentials, or a company ID from the model.
"""
from __future__ import annotations

import hashlib
import json
import re
from typing import Any, Mapping


def schema_hash(schema: dict) -> str:
    # Portable contract v1 uses integral schema bounds. No floating-point
    # spelling differences between Python JSON and serde_json.
    def check(value: Any) -> None:
        if isinstance(value, dict):
            if not all(isinstance(k, str) for k in value):
                raise ValueError("string keys required")
            for v in value.values():
                check(v)
        elif isinstance(value, list):
            for v in value:
                check(v)
        elif isinstance(value, float) or (isinstance(value, int) and abs(value) > 9007199254740991):
            raise ValueError("nonportable schema number")

    check(schema)
    raw = json.dumps(schema, ensure_ascii=False, allow_nan=False, separators=(",", ":"), sort_keys=True)
    return hashlib.sha256(raw.encode("utf-8")).hexdigest()


_SHAPE = {"type", "title", "description", "$schema", "properties", "required", "additionalProperties"}
_BOUNDS = {"minimum", "maximum", "exclusiveMinimum", "exclusiveMaximum"}
_LENGTHS = {"minLength", "maxLength"}
_TYPES = {"integer": (int,), "number": (int, float), "boolean": (bool,), "string": (str,)}
_UNCLEAR = re.compile(r"[\x00-\x1f\x7f-\x9f\u061c\u200b-\u200f\u2028-\u202e\u2060-\u2069\ud800-\udfff\ufeff]")


def _scalar(value: Any) -> bool:
    return value is None or type(value) in (bool, int, str)


def _same(a: Any, b: Any) -> bool:
    # Python's bool subclasses int. JSON booleans and numbers are distinct.
    return (type(a) is bool) == (type(b) is bool) and a == b


def _validate_schema(schema: dict) -> dict:
    props = schema.get("properties")
    required = schema.get("required", [])
    if (schema.get("type") != "object" or not isinstance(props, dict)
            or not schema.keys() <= _SHAPE
            or not isinstance(schema.get("additionalProperties", False), bool)
            or any(not isinstance(schema[k], str) for k in ("title", "description", "$schema") if k in schema)
            or not isinstance(required, list)
            or any(not isinstance(k, str) or k not in props for k in required)
            or len(set(required)) != len(required)):
        raise ValueError("unsupported input schema")
    for name, rule in props.items():
        if (not isinstance(name, str) or not name or _UNCLEAR.search(name)
                or name in ("__proto__", "constructor", "prototype")
                or not isinstance(rule, dict) or not isinstance(rule.get("type"), str)
                or rule["type"] not in _TYPES):
            raise ValueError("unsupported input field")
        kind = rule["type"]
        for key, value in rule.items():
            if key in ("title", "description", "type"):
                accepted = isinstance(value, str)
            elif key in _BOUNDS:
                accepted = kind in ("integer", "number") and type(value) is int
            elif key in _LENGTHS:
                accepted = kind == "string" and type(value) is int and value >= 0
            elif key == "enum":
                accepted = isinstance(value, list) and bool(value) and all(map(_scalar, value))
            elif key in ("const", "default"):
                accepted = _scalar(value)
            else:
                accepted = False
            if not accepted:
                raise ValueError("unsupported field rule")
    return props


def propose_read(
    *,
    permitted_reads: Mapping[tuple[str, str], dict],
    server: str,
    tool: str,
    arguments: dict,
    call_id: str,
) -> dict:
    """Return a terminal UI suggestion for this authorized turn. No tool result is expected."""
    schema = permitted_reads.get((server, tool))
    if not isinstance(schema, dict) or not isinstance(call_id, str) or not re.fullmatch(r"[A-Za-z0-9_-]{1,96}", call_id):
        raise PermissionError("unavailable read")
    props = _validate_schema(schema)
    if not isinstance(arguments, dict):
        raise ValueError("invalid arguments")
    if not set(schema.get("required", ())) <= arguments.keys() or not arguments.keys() <= props.keys():
        raise ValueError("unexpected or missing arguments")
    for k, value in arguments.items():
        rule = props[k]
        if type(value) not in _TYPES[rule["type"]]:
            raise ValueError("unsupported argument")
        if "enum" in rule and not any(_same(value, candidate) for candidate in rule["enum"]):
            raise ValueError("unsupported value")
        if "const" in rule and not _same(value, rule["const"]):
            raise ValueError("wrong constant")
        if type(value) in (float, int) and (
            abs(value) > 9007199254740991 or
            ("minimum" in rule and value < rule["minimum"]) or
            ("maximum" in rule and value > rule["maximum"]) or
            ("exclusiveMinimum" in rule and value <= rule["exclusiveMinimum"]) or
            ("exclusiveMaximum" in rule and value >= rule["exclusiveMaximum"])
        ):
            raise ValueError("out of range")
        if isinstance(value, str) and (
            _UNCLEAR.search(value) or len(value) < rule.get("minLength", 0) or len(value) > rule.get("maxLength", 2048)
        ):
            raise ValueError("out of range")
    raw = json.dumps(arguments, ensure_ascii=False, allow_nan=False, separators=(",", ":"))
    if len(raw.encode("utf-8")) > 2048:
        raise ValueError("arguments too large")
    return {"type": "desktop_tool_call", "payload": {
        "version": 1, "callId": call_id, "server": server, "tool": tool,
        "arguments": json.loads(raw), "schemaHash": schema_hash(schema),
    }}
