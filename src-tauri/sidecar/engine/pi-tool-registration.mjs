/**
 * Pi SDK tool registration boundary.
 *
 * Pi 0.80 accepts tool names in `tools` and definitions in `customTools`.
 * The validated mapping and runtime assertion are implemented below.
 */

import { createHash } from "node:crypto";

export const PI_TOOL_REGISTRATION_CONTRACT_VERSION = 1;
export const PI_TOOL_DIAGNOSTIC_NAME_LIMIT = 32;
export const PI_TOOL_DIAGNOSTIC_NAME_CHAR_LIMIT = 128;

export class PiToolRegistrationError extends Error {
  constructor(message, { code, contextLabel = "pi-session", diagnostic = {} } = {}) {
    super(message);
    this.name = new.target.name;
    this.code = code || "PI_TOOL_REGISTRATION_ERROR";
    this.contextLabel = contextLabel;
    this.diagnostic = Object.freeze({ ...diagnostic });
  }
}

export class PiToolRegistrationInvalidError extends PiToolRegistrationError {
  constructor(message, options = {}) {
    super(message, { ...options, code: "PI_TOOL_REGISTRATION_INVALID" });
  }
}

export class PiToolRegistrationDuplicateError extends PiToolRegistrationError {
  constructor(message, options = {}) {
    super(message, { ...options, code: "PI_TOOL_REGISTRATION_DUPLICATE" });
  }
}

export class PiToolRegistrationEmptyError extends PiToolRegistrationError {
  constructor(message, options = {}) {
    super(message, { ...options, code: "PI_TOOL_REGISTRATION_EMPTY" });
  }
}

export class PiToolSurfaceMismatchError extends PiToolRegistrationError {
  constructor(message, options = {}) {
    super(message, { ...options, code: "PI_TOOL_SURFACE_MISMATCH" });
  }
}

function boundedToolNames(names) {
  return (Array.isArray(names) ? names : [])
    .filter((name) => typeof name === "string")
    .slice(0, PI_TOOL_DIAGNOSTIC_NAME_LIMIT)
    .map((name) => [...name].slice(0, PI_TOOL_DIAGNOSTIC_NAME_CHAR_LIMIT).join(""));
}

function invalidDefinitionReason(definition) {
  if (!definition || typeof definition !== "object" || Array.isArray(definition)) {
    return "definition must be an object";
  }
  if (typeof definition.name !== "string" || definition.name.length === 0) {
    return "name must be a non-empty string";
  }
  if (definition.name !== definition.name.trim()) {
    return "name must already be trimmed";
  }
  if (
    !definition.parameters ||
    typeof definition.parameters !== "object" ||
    Array.isArray(definition.parameters)
  ) {
    return "parameters must be an object schema";
  }
  if (typeof definition.execute !== "function") {
    return "execute must be callable";
  }
  return null;
}

export function buildPiToolRegistrationFingerprint(
  names,
  contractVersion = PI_TOOL_REGISTRATION_CONTRACT_VERSION,
) {
  const digest = createHash("sha256")
    .update(JSON.stringify({ contractVersion, names }))
    .digest("hex");
  return `pi-tool-registration/v${contractVersion}/${digest}`;
}

/**
 * Convert final Orion-wrapped definitions into the Pi 0.80 registration shape.
 * Every definition is registered as a custom tool so same-named raw Pi built-ins
 * cannot replace Orion's sandboxed/permission-wrapped implementation.
 */
export function preparePiToolRegistration({
  baseTools = [],
  customTools = [],
  contextLabel = "pi-session",
  allowEmpty = false,
} = {}) {
  if (!Array.isArray(baseTools) || !Array.isArray(customTools)) {
    throw new PiToolRegistrationInvalidError(
      "Pi tool registration requires definition arrays.",
      { contextLabel },
    );
  }

  const combined = [];
  const definitionByName = new Map();
  for (const [groupName, definitions] of [
    ["baseTools", baseTools],
    ["customTools", customTools],
  ]) {
    for (let index = 0; index < definitions.length; index += 1) {
      const definition = definitions[index];
      const invalidReason = invalidDefinitionReason(definition);
      if (invalidReason) {
        throw new PiToolRegistrationInvalidError(
          `Pi tool registration rejected ${groupName}[${index}]: ${invalidReason}.`,
          {
            contextLabel,
            diagnostic: {
              registrationVersion: PI_TOOL_REGISTRATION_CONTRACT_VERSION,
              toolNames: boundedToolNames([...definitionByName.keys()]),
            },
          },
        );
      }

      const name = definition.name;
      if (definitionByName.has(name)) {
        throw new PiToolRegistrationDuplicateError(
          `Pi tool registration rejected duplicate tool name "${name}".`,
          {
            contextLabel,
            diagnostic: {
              registrationVersion: PI_TOOL_REGISTRATION_CONTRACT_VERSION,
              toolNames: boundedToolNames([name]),
            },
          },
        );
      }
      definitionByName.set(name, definition);
      combined.push(definition);
    }
  }

  if (combined.length === 0 && !allowEmpty) {
    throw new PiToolRegistrationEmptyError(
      "Pi tool registration rejected an empty tool surface.",
      {
        contextLabel,
        diagnostic: {
          registrationVersion: PI_TOOL_REGISTRATION_CONTRACT_VERSION,
          expectedToolCount: 0,
          toolNames: [],
        },
      },
    );
  }

  const expectedActiveToolNames = combined.map((definition) => definition.name);
  const fingerprint = buildPiToolRegistrationFingerprint(expectedActiveToolNames);

  return {
    contractVersion: PI_TOOL_REGISTRATION_CONTRACT_VERSION,
    tools: [...expectedActiveToolNames],
    customTools: combined,
    expectedActiveToolNames,
    definitionByName,
    fingerprint,
  };
}

/**
 * Spec 6 (A4/A5, brief M4 legs 3-4) — extend a prepared registration record
 * with the @orion/pi-runtime package's extension-registered tools.
 *
 * The package tools NEVER enter `tools`/`customTools` (they register through
 * Pi's extension channel during the package load — adding them to the
 * createAgentSession payload would double-register). They DO join the
 * EXPECTED surface: names for the exact-set equality and the load-time
 * captured GUARD-WRAPPED definitions (adapter-registry registeredToolSink)
 * for the definition-identity check — never adapter-authored pre-guard
 * objects. The fingerprint is recomputed over the combined name list.
 *
 * @param {ReturnType<typeof preparePiToolRegistration>} prepared
 * @param {Array<object>} packageToolDefs - guard-wrapped defs from the sink
 * @param {{ contextLabel?: string }} [options]
 */
export function extendPreparedWithPackageTools(
  prepared,
  packageToolDefs,
  { contextLabel = "pi-session" } = {},
) {
  if (!Array.isArray(packageToolDefs) || packageToolDefs.length === 0) {
    return prepared;
  }
  const definitionByName = new Map(prepared.definitionByName);
  const expectedActiveToolNames = [...prepared.expectedActiveToolNames];
  for (let index = 0; index < packageToolDefs.length; index += 1) {
    const definition = packageToolDefs[index];
    const invalidReason = invalidDefinitionReason(definition);
    if (invalidReason) {
      throw new PiToolRegistrationInvalidError(
        `Pi tool registration rejected packageTools[${index}]: ${invalidReason}.`,
        {
          contextLabel,
          diagnostic: {
            registrationVersion: PI_TOOL_REGISTRATION_CONTRACT_VERSION,
            toolNames: boundedToolNames([...definitionByName.keys()]),
          },
        },
      );
    }
    if (definitionByName.has(definition.name)) {
      throw new PiToolRegistrationDuplicateError(
        `Pi tool registration rejected duplicate package tool name "${definition.name}".`,
        {
          contextLabel,
          diagnostic: {
            registrationVersion: PI_TOOL_REGISTRATION_CONTRACT_VERSION,
            toolNames: boundedToolNames([definition.name]),
          },
        },
      );
    }
    definitionByName.set(definition.name, definition);
    expectedActiveToolNames.push(definition.name);
  }
  return {
    contractVersion: prepared.contractVersion,
    // `tools` is Pi's ACTIVATION ALLOWLIST (createAgentSession filters the
    // registry against it) — extension-registered package tools must be
    // named here to activate. `customTools` stays the un-extended payload:
    // the package extension registers the rest (never double-register).
    tools: [...expectedActiveToolNames],
    customTools: prepared.customTools,
    expectedActiveToolNames,
    definitionByName,
    fingerprint: buildPiToolRegistrationFingerprint(expectedActiveToolNames),
  };
}

function hasExactNames(actualNames, expectedNames) {
  if (!Array.isArray(actualNames) || actualNames.length !== expectedNames.length) {
    return false;
  }
  const actual = new Set(actualNames);
  if (actual.size !== actualNames.length) return false;
  return expectedNames.every((name) => actual.has(name));
}

function registrationDiagnostic(prepared, activeNames, allTools) {
  const registeredTools = Array.isArray(allTools) ? allTools : [];
  return {
    registrationVersion: prepared.contractVersion,
    expectedToolCount: prepared.expectedActiveToolNames.length,
    registeredToolCount: registeredTools.length,
    activeToolCount: Array.isArray(activeNames) ? activeNames.length : 0,
    sdkToolCount: registeredTools.filter((tool) => tool?.sourceInfo?.source === "sdk").length,
    toolNameFingerprint: prepared.fingerprint,
    toolNames: boundedToolNames(prepared.expectedActiveToolNames),
  };
}

/**
 * Assert that Pi registered exactly the prepared surface and retained the exact
 * Orion-wrapped definition objects. Must run before cache insertion or prompt.
 */
export function assertPiToolRegistration(
  session,
  prepared,
  { contextLabel = "pi-session" } = {},
) {
  const canInspect =
    session &&
    typeof session.getActiveToolNames === "function" &&
    typeof session.getAllTools === "function" &&
    typeof session.getToolDefinition === "function";

  let activeNames = [];
  let allTools = [];
  if (canInspect) {
    try {
      activeNames = session.getActiveToolNames();
      allTools = session.getAllTools();
    } catch {
      activeNames = [];
      allTools = [];
    }
  }

  const diagnostic = registrationDiagnostic(prepared, activeNames, allTools);
  const registeredNames = Array.isArray(allTools)
    ? allTools.map((tool) => tool?.name)
    : [];
  const namesMatch =
    canInspect &&
    hasExactNames(activeNames, prepared.expectedActiveToolNames) &&
    hasExactNames(registeredNames, prepared.expectedActiveToolNames);
  const definitionsMatch =
    namesMatch &&
    prepared.expectedActiveToolNames.every(
      (name) => session.getToolDefinition(name) === prepared.definitionByName.get(name),
    );

  if (!namesMatch || !definitionsMatch) {
    throw new PiToolSurfaceMismatchError(
      "Pi tool surface initialization failed.",
      { contextLabel, diagnostic },
    );
  }

  return diagnostic;
}
