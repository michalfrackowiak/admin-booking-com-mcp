/**
 * Tiny sandboxed expression evaluator (roadmap §Phase 4). Supports literals,
 * dotted identifiers resolved against the run scope, comparison/logical/
 * arithmetic operators, and a fixed set of helper functions. No property
 * access on evaluated values, no function literals, no dynamic member access —
 * user expressions cannot escape the scope.
 */
import { AppError } from "./errors.js";
import { lookupPath, type Scope } from "./scope.js";

type Token =
  | { t: "num"; v: number }
  | { t: "str"; v: string }
  | { t: "id"; v: string }
  | { t: "op"; v: string }
  | { t: "punc"; v: string };

function tokenize(src: string): Token[] {
  const tokens: Token[] = [];
  let i = 0;
  while (i < src.length) {
    const c = src[i]!;
    if (/\s/.test(c)) {
      i++;
      continue;
    }
    if (/[0-9]/.test(c) || (c === "." && /[0-9]/.test(src[i + 1] ?? ""))) {
      let j = i;
      while (j < src.length && /[0-9.]/.test(src[j]!)) j++;
      tokens.push({ t: "num", v: Number(src.slice(i, j)) });
      i = j;
      continue;
    }
    if (c === '"' || c === "'") {
      let j = i + 1;
      let out = "";
      while (j < src.length && src[j] !== c) {
        if (src[j] === "\\") {
          out += src[j + 1];
          j += 2;
        } else {
          out += src[j];
          j++;
        }
      }
      if (j >= src.length) throw new AppError("E_EXPRESSION", "Unterminated string", { src });
      tokens.push({ t: "str", v: out });
      i = j + 1;
      continue;
    }
    if (/[A-Za-z_$]/.test(c)) {
      let j = i;
      while (j < src.length && /[A-Za-z0-9_$.]/.test(src[j]!)) j++;
      tokens.push({ t: "id", v: src.slice(i, j) });
      i = j;
      continue;
    }
    const two = src.slice(i, i + 2);
    if (["==", "!=", "<=", ">=", "&&", "||"].includes(two)) {
      tokens.push({ t: "op", v: two });
      i += 2;
      continue;
    }
    if ("<>+-*/%!".includes(c)) {
      tokens.push({ t: "op", v: c });
      i++;
      continue;
    }
    if ("(),".includes(c)) {
      tokens.push({ t: "punc", v: c });
      i++;
      continue;
    }
    throw new AppError("E_EXPRESSION", `Unexpected character "${c}"`, { src, at: i });
  }
  return tokens;
}

type Node =
  | { k: "num"; v: number }
  | { k: "str"; v: string }
  | { k: "bool"; v: boolean }
  | { k: "null" }
  | { k: "id"; path: string }
  | { k: "unary"; op: string; arg: Node }
  | { k: "bin"; op: string; left: Node; right: Node }
  | { k: "call"; name: string; args: Node[] };

function parse(tokens: Token[], src: string): Node {
  let pos = 0;
  const peek = () => tokens[pos];
  const next = () => tokens[pos++];

  function parseExpr(): Node {
    return parseBinary(0);
  }

  const PRECEDENCE: Record<string, number> = { "||": 1, "&&": 2, "==": 3, "!=": 3, "<": 4, ">": 4, "<=": 4, ">=": 4, "+": 5, "-": 5, "*": 6, "/": 6, "%": 6 };

  function parseBinary(minPrec: number): Node {
    let left = parseUnary();
    for (;;) {
      const tok = peek();
      const op = tok?.t === "op" ? tok.v : undefined;
      if (!op || !(op in PRECEDENCE) || PRECEDENCE[op]! < minPrec) return left;
      next();
      const right = parseBinary(PRECEDENCE[op]! + 1);
      left = { k: "bin", op, left, right };
    }
  }

  function parseUnary(): Node {
    const tok = peek();
    if (tok?.t === "op" && (tok.v === "!" || tok.v === "-")) {
      next();
      return { k: "unary", op: tok.v, arg: parseUnary() };
    }
    return parsePrimary();
  }

  function parsePrimary(): Node {
    const tok = next();
    if (!tok) throw new AppError("E_EXPRESSION", "Unexpected end of expression", { src });
    if (tok.t === "num") return { k: "num", v: tok.v };
    if (tok.t === "str") return { k: "str", v: tok.v };
    if (tok.t === "id") {
      if (tok.v === "true") return { k: "bool", v: true };
      if (tok.v === "false") return { k: "bool", v: false };
      if (tok.v === "null") return { k: "null" };
      if (peek()?.t === "punc" && peek()!.v === "(") {
        next(); // consume "("
        const args: Node[] = [];
        if (peek()?.v !== ")") {
          for (;;) {
            args.push(parseExpr());
            const sep = next();
            if (sep?.t === "punc" && sep.v === ",") continue;
            if (sep?.t === "punc" && sep.v === ")") break;
            throw new AppError("E_EXPRESSION", "Expected , or ) in argument list", { src });
          }
        } else {
          next();
        }
        return { k: "call", name: tok.v, args };
      }
      return { k: "id", path: tok.v };
    }
    if (tok.t === "punc" && tok.v === "(") {
      const inner = parseExpr();
      const close = next();
      if (!close || close.t !== "punc" || close.v !== ")") {
        throw new AppError("E_EXPRESSION", "Expected closing parenthesis", { src });
      }
      return inner;
    }
    throw new AppError("E_EXPRESSION", `Unexpected token`, { src, token: JSON.stringify(tok) });
  }

  const result = parseExpr();
  if (pos !== tokens.length) {
    throw new AppError("E_EXPRESSION", "Unexpected trailing tokens", { src });
  }
  return result;
}

const HELPERS: Record<string, (args: unknown[]) => unknown> = {
  contains: (a) => {
    const [h, n] = a as [string, string];
    return String(h ?? "").includes(String(n ?? ""));
  },
  startsWith: (a) => String(a[0] ?? "").startsWith(String(a[1] ?? "")),
  endsWith: (a) => String(a[0] ?? "").endsWith(String(a[1] ?? "")),
  lower: (a) => String(a[0] ?? "").toLowerCase(),
  upper: (a) => String(a[0] ?? "").toUpperCase(),
  trim: (a) => String(a[0] ?? "").trim(),
  toNumber: (a) => Number(a[0]),
  count: (a) => (Array.isArray(a[0]) ? a[0].length : String(a[0] ?? "").length),
  isEmpty: (a) => (a[0] === undefined || a[0] === null || a[0] === "" || (Array.isArray(a[0]) && a[0].length === 0)),
  abs: (a) => Math.abs(Number(a[0])),
  min: (a) => Math.min(...a.map(Number)),
  max: (a) => Math.max(...a.map(Number)),
  round: (a) => Math.round(Number(a[0])),
};

function truthy(v: unknown): boolean {
  return Boolean(v);
}

function evalNode(node: Node, scope: Scope, src: string): unknown {
  switch (node.k) {
    case "num":
      return node.v;
    case "str":
      return node.v;
    case "bool":
      return node.v;
    case "null":
      return null;
    case "id": {
      // unknown identifiers resolve to undefined (falsy); templates stay strict
      return lookupPath(node.path, scope);
    }
    case "unary": {
      const v = evalNode(node.arg, scope, src);
      return node.op === "!" ? !truthy(v) : -Number(v);
    }
    case "bin": {
      const op = node.op;
      if (op === "&&") return truthy(evalNode(node.left, scope, src)) ? evalNode(node.right, scope, src) : false;
      if (op === "||") {
        const l = evalNode(node.left, scope, src);
        return truthy(l) ? l : evalNode(node.right, scope, src);
      }
      const l = evalNode(node.left, scope, src);
      const r = evalNode(node.right, scope, src);
      switch (op) {
        case "==":
          return l === r || String(l) === String(r);
        case "!=":
          return !(l === r || String(l) === String(r));
        case "<":
          return (l as number) < (r as number);
        case ">":
          return (l as number) > (r as number);
        case "<=":
          return (l as number) <= (r as number);
        case ">=":
          return (l as number) >= (r as number);
        case "+":
          return typeof l === "string" || typeof r === "string" ? String(l) + String(r) : (l as number) + (r as number);
        case "-":
          return (l as number) - (r as number);
        case "*":
          return (l as number) * (r as number);
        case "/":
          return (l as number) / (r as number);
        case "%":
          return (l as number) % (r as number);
      }
      throw new AppError("E_EXPRESSION", `Unknown operator ${op}`, { src });
    }
    case "call": {
      const helper = HELPERS[node.name];
      if (!helper) {
        throw new AppError("E_EXPRESSION", `Unknown function "${node.name}"`, { src });
      }
      return helper(node.args.map((a) => evalNode(a, scope, src)));
    }
  }
}

/** Evaluate an expression string against the run scope. */
export function evaluateExpression(expr: string, scope: Scope): unknown {
  const ast = parse(tokenize(expr), expr);
  return evalNode(ast, scope, expr);
}

/** Evaluate and coerce to boolean (for `when` guards and if conditions). */
export function evaluateCondition(expr: string, scope: Scope): boolean {
  return truthy(evaluateExpression(expr, scope));
}
