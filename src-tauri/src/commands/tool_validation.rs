use serde::Deserialize;
use std::collections::HashMap;

const CROSS_ENGINE_TOOLS_JSON: &str =
    include_str!("../../../src/lib/generated/cross-engine-tools.json");

#[derive(Debug, Deserialize)]
struct CrossEngineManifest {
    tools: HashMap<String, ToolAvailability>,
}

/// Spec 9 Task 13: Orion is Pi-only. The manifest no longer carries `claude`
/// or `pi` booleans — PRESENCE in the map IS the availability signal, so a
/// tool that resolves on nothing is simply absent and the lookup below
/// rejects it. The gate stays fail-closed.
#[derive(Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
struct ToolAvailability {
    pi_proxy_only: bool,
}

fn manifest() -> Result<CrossEngineManifest, String> {
    serde_json::from_str(CROSS_ENGINE_TOOLS_JSON)
        .map_err(|e| format!("parse cross-engine tool manifest: {}", e))
}

fn strip_inline_comment(value: &str) -> &str {
    let mut in_single = false;
    let mut in_double = false;
    for (idx, ch) in value.char_indices() {
        if ch == '\'' && !in_double {
            in_single = !in_single;
        } else if ch == '"' && !in_single {
            in_double = !in_double;
        } else if ch == '#' && !in_single && !in_double {
            return &value[..idx];
        }
    }
    value
}

fn normalize_tool_token(raw: &str) -> Option<String> {
    let mut token = strip_inline_comment(raw)
        .trim()
        .trim_matches(|c: char| {
            c.is_whitespace()
                || c == ','
                || c == '['
                || c == ']'
                || c == '`'
                || c == '"'
                || c == '\''
                || c == '{'
                || c == '}'
        })
        .trim()
        .to_string();
    if token.ends_with("(*)") {
        token.truncate(token.len() - 3);
    } else if let Some(open) = token.find('(') {
        if token.ends_with(')') {
            token.truncate(open);
        }
    }
    let token = token.trim();
    if token.is_empty()
        || token == "[]"
        || token == "-"
        || token.starts_with("skill:")
        || token.starts_with('<')
        || token.ends_with(':')
    {
        return None;
    }
    Some(token.to_string())
}

fn split_tool_list(value: &str) -> Vec<String> {
    let cleaned = strip_inline_comment(value).trim();
    if cleaned.is_empty() {
        return Vec::new();
    }
    let without_brackets = cleaned.trim_start_matches('[').trim_end_matches(']');
    let parts: Vec<&str> = if without_brackets.contains(',') {
        without_brackets.split(',').collect()
    } else {
        without_brackets.split_whitespace().collect()
    };
    parts.into_iter().filter_map(normalize_tool_token).collect()
}

fn value_to_tool_names(value: &serde_yaml::Value) -> Vec<String> {
    match value {
        serde_yaml::Value::Sequence(seq) => seq
            .iter()
            .filter_map(|item| item.as_str())
            .filter_map(normalize_tool_token)
            .collect(),
        serde_yaml::Value::String(s) => split_tool_list(s),
        _ => Vec::new(),
    }
}

fn split_frontmatter(content: &str) -> Option<&str> {
    let normalized = content.strip_prefix('\u{FEFF}').unwrap_or(content);
    let after_open = normalized.strip_prefix("---\n")?;
    let end = after_open.find("\n---")?;
    Some(&after_open[..end])
}

fn banned_reason(token: &str) -> Option<String> {
    if token == "mcp__orion__knowledge_search" {
        return Some(
            "Pi drops mcp__orion__knowledge_search; declare bare knowledge_search instead"
                .to_string(),
        );
    }
    if token.starts_with("mcp__orion__")
        || token.starts_with("mcp__canvas__")
        || token.starts_with("mcp__orion-tools__")
    {
        return Some(format!(
            "prefixed internal tool '{}' is legacy-compatible only; declare the bare tool name",
            token
        ));
    }
    if token == "recall" {
        return Some(
            "recall is a removed legacy alias; declare knowledge_search instead".to_string(),
        );
    }
    if token == "remember_memory" {
        return Some(
            "remember_memory was removed; use the current memory/CLI authoring path instead"
                .to_string(),
        );
    }
    None
}

pub(crate) fn validate_tool_names<I, S>(names: I, context: &str) -> Result<Vec<String>, String>
where
    I: IntoIterator<Item = S>,
    S: AsRef<str>,
{
    let manifest = manifest()?;
    let mut warnings = Vec::new();

    for raw in names {
        let Some(token) = normalize_tool_token(raw.as_ref()) else {
            continue;
        };
        if let Some(reason) = banned_reason(&token) {
            return Err(format!("{}: invalid tool '{}': {}", context, token, reason));
        }
        let availability = manifest.tools.get(&token).ok_or_else(|| {
            format!(
                "{}: declared tool '{}' does not resolve on the Pi runtime (absent from src/lib/generated/cross-engine-tools.json)",
                context, token
            )
        })?;
        if availability.pi_proxy_only {
            warnings.push(format!(
                "{}: declared tool '{}' resolves on Pi through the OpenAI-route MCP proxy; non-OpenAI Pi routes bridge it directly",
                context, token
            ));
        }
    }

    Ok(warnings)
}

pub(crate) fn validate_skill_markdown_tools(
    content: &str,
    context: &str,
) -> Result<Vec<String>, String> {
    let Some(frontmatter) = split_frontmatter(content) else {
        return Ok(Vec::new());
    };
    let parsed: serde_yaml::Value = serde_yaml::from_str(frontmatter)
        .map_err(|e| format!("{}: invalid SKILL.md frontmatter: {}", context, e))?;
    let Some(tools) = parsed.get("allowed-tools") else {
        return Ok(Vec::new());
    };
    validate_tool_names(value_to_tool_names(tools), context)
}

pub(crate) fn validate_agent_config_tools(raw: &str, context: &str) -> Result<Vec<String>, String> {
    let parsed: serde_yaml::Value = serde_yaml::from_str(raw)
        .map_err(|e| format!("{}: invalid config.yaml: {}", context, e))?;
    let Some(tools) = parsed.get("tools") else {
        return Ok(Vec::new());
    };
    validate_tool_names(value_to_tool_names(tools), context)
}

pub(crate) fn log_tool_validation_warnings(warnings: &[String]) {
    for warning in warnings {
        eprintln!("[tool-validation] WARN: {}", warning);
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn skill_frontmatter_rejects_prefixed_tool() {
        let content = "---\nallowed-tools: [mcp__orion__knowledge_search]\n---\n";
        let err = validate_skill_markdown_tools(content, "skill test").unwrap_err();
        assert!(err.contains("knowledge_search"));
        assert!(err.contains("bare"));
    }

    #[test]
    fn skill_frontmatter_rejects_tool_that_resolves_on_no_engine() {
        // MultiEdit was a Claude Agent SDK built-in. Spec 9 Task 13 dropped it
        // from the manifest along with the other seven that Pi never provided.
        let content = "---\nallowed-tools: [MultiEdit]\n---\n";
        let err = validate_skill_markdown_tools(content, "skill test").unwrap_err();
        assert!(err.contains("does not resolve on the Pi runtime"));
    }

    #[test]
    fn skill_frontmatter_accepts_compat_alias_and_internal_tools() {
        let content =
            "---\nallowed-tools: [Read(*), knowledge_search, skill:media-generation]\n---\n";
        let warnings = validate_skill_markdown_tools(content, "skill test").unwrap();
        assert!(warnings.is_empty());
    }

    #[test]
    fn skill_frontmatter_warns_for_proxy_only_tools() {
        let content = "---\nallowed-tools: [query_para]\n---\n";
        let warnings = validate_skill_markdown_tools(content, "skill test").unwrap();
        assert_eq!(warnings.len(), 1);
        assert!(warnings[0].contains("proxy"));
    }

    #[test]
    fn agent_config_rejects_unknown_tool() {
        let raw = "name: Scout\ndescription: d\ntools:\n  - not_a_tool\n";
        let err = validate_agent_config_tools(raw, "agent test").unwrap_err();
        assert!(err.contains("not_a_tool"));
    }

    #[test]
    fn agent_config_accepts_block_list_and_skips_skill_refs() {
        let raw = "name: Scout\ndescription: d\ntools:\n  - Read\n  - query_para\n  - skill:media-generation\n";
        let warnings = validate_agent_config_tools(raw, "agent test").unwrap();
        assert_eq!(warnings.len(), 1);
        assert!(warnings[0].contains("query_para"));
    }
}
