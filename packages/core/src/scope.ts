import { AppError } from "./errors.js";

/**
 * Variable scopes, resolved in order (roadmap §4):
 * loop variables (innermost first) -> run vars (extracted / setValue) ->
 * run parameters -> scenario values.
 */
export interface Scope {
  values: Record<string, unknown>; // scenario values
  params: Record<string, unknown>; // run parameters (override)
  vars: Record<string, unknown>; // runtime: extracted values, setValue
  loopVars: Record<string, unknown>[]; // stack, innermost last
}

const TEMPLATE_RE = /\{\{\s*([\w.]+)\s*\}\}/g;

export function lookupPath(path: string, scope: Scope): unknown {
  const segments = path.split(".");
  const [head, ...rest] = segments;

  // Rooted references: values.x, params.x, vars.x
  if (head === "values" || head === "params" || head === "vars") {
    const collection = scope[head];
    return rest.length === 0 ? collection : walk(collection, rest);
  }

  // Bare references (e.g. {{room.name}}): search loop vars innermost-first,
  // then top-level keys of vars, params and values.
  for (let i = scope.loopVars.length - 1; i >= 0; i--) {
    const value = walk(scope.loopVars[i]!, segments);
    if (value !== undefined) return value;
  }
  for (const collection of [scope.vars, scope.params, scope.values]) {
    const value = walk(collection, segments);
    if (value !== undefined) return value;
  }
  return undefined;
}

function walk(current: unknown, segments: string[]): unknown {
  for (const seg of segments) {
    if (current !== null && typeof current === "object" && seg in (current as object)) {
      current = (current as Record<string, unknown>)[seg];
    } else {
      return undefined;
    }
  }
  return current;
}

/** Resolve `{{path}}` templates inside a string against the scope. */
export function resolveTemplate(template: string, scope: Scope): string {
  return template.replace(TEMPLATE_RE, (_match, path: string) => {
    const value = lookupPath(path, scope);
    if (value === undefined || typeof value === "object") {
      throw new AppError("E_EXPRESSION", `Unresolved template variable {{${path}}}`, { template });
    }
    return String(value);
  });
}

/** Path lookup exposed for the expression engine. */
export function lookupInScope(path: string, scope: Scope): unknown {
  return lookupPath(path, scope);
}

/** Resolve a value that may itself contain templates (strings, arrays, objects). */
export function resolveValue<T>(value: T, scope: Scope): T {
  if (typeof value === "string") return resolveTemplate(value, scope) as T;
  if (Array.isArray(value)) return value.map((v) => resolveValue(v, scope)) as T;
  if (value !== null && typeof value === "object") {
    const out: Record<string, unknown> = {};
    for (const [k, v] of Object.entries(value)) out[k] = resolveValue(v, scope);
    return out as T;
  }
  return value;
}
