/**
 * Compatibility of an interface contract between two versions (P2, ADR-022 draft): what a client
 * built against the old version would notice. Pure functions over parsed documents; reading files and
 * git is the gate's job.
 */

/** breaking: an existing client can fail; warning: it may behave differently; info: additive. */
export type ChangeSeverity = 'breaking' | 'warning' | 'info';

export interface ContractChange {
  severity: ChangeSeverity;
  /** Stable rule id, e.g. `operation.removed`, `property.required-added`. */
  rule: string;
  /** Where in the contract: `GET /users/{}` › `response 200` › `body.name`. */
  where: string;
  detail: string;
}

/** Who reads the schema: a request is written by clients, a response read by them; `both` for plain data schemas. */
type Direction = 'request' | 'response' | 'both';
type Severities = { request: ChangeSeverity; response: ChangeSeverity };

const RANK: Record<ChangeSeverity, number> = { info: 0, warning: 1, breaking: 2 };
const worst = (a: ChangeSeverity, b: ChangeSeverity) => (RANK[a] >= RANK[b] ? a : b);
const pick = (direction: Direction, severities: Severities) => (direction === 'both' ? worst(severities.request, severities.response) : severities[direction]);

type Node = Record<string, unknown>;
const isNode = (value: unknown): value is Node => typeof value === 'object' && value !== null && !Array.isArray(value);
const MAX_DEPTH = 12;
const METHODS = ['get', 'put', 'post', 'delete', 'patch', 'head', 'options', 'trace'] as const;

/** Follows a local `$ref` (`#/components/schemas/User`); a ref that leaves the document is kept as is. */
function deref(document: unknown, value: unknown, seen = new Set<string>()): unknown {
  if (!isNode(value) || typeof value.$ref !== 'string' || !value.$ref.startsWith('#/')) return value;
  if (seen.has(value.$ref)) return {};
  seen.add(value.$ref);
  let target: unknown = document;
  for (const part of value.$ref.slice(2).split('/')) target = isNode(target) ? target[part.replace(/~1/g, '/').replace(/~0/g, '~')] : undefined;
  return deref(document, target, seen);
}

const typesOf = (schema: Node): string[] => (Array.isArray(schema.type) ? (schema.type as string[]) : typeof schema.type === 'string' ? [schema.type] : []);
/** `integer` values are also `number` values. */
const covers = (wide: string[], narrow: string[]) => narrow.every((type) => wide.includes(type) || (type === 'integer' && wide.includes('number')));

class SchemaDiff {
  constructor(
    private readonly before: unknown,
    private readonly after: unknown,
    private readonly out: ContractChange[],
  ) {}

  private emit(direction: Direction, severities: Severities, rule: string, where: string, detail: string) {
    this.out.push({ severity: pick(direction, severities), rule, where, detail });
  }

  /** Properties and required names, with `allOf` members merged. */
  private shape(document: unknown, raw: unknown, depth: number): Node {
    const schema = deref(document, raw);
    if (!isNode(schema)) return {};
    if (!Array.isArray(schema.allOf) || depth > MAX_DEPTH) return schema;
    const parts = [schema, ...schema.allOf.map((part) => this.shape(document, part, depth + 1))];
    const properties = Object.assign({}, ...parts.map((part) => (isNode(part.properties) ? part.properties : {}))) as Node;
    const required = [...new Set(parts.flatMap((part) => (Array.isArray(part.required) ? (part.required as string[]) : [])))];
    const typed = parts.find((part) => part.type !== undefined);
    return { ...schema, properties, required, ...(typed ? { type: typed.type } : {}) };
  }

  /** `ancestors`: the `$ref` pairs being compared above this point; a recursive schema is compared once. */
  compare(rawBefore: unknown, rawAfter: unknown, direction: Direction, where: string, depth = 0, ancestors: ReadonlySet<string> = new Set()): void {
    if (depth > MAX_DEPTH) return;
    const refs = [rawBefore, rawAfter].map((raw) => (isNode(raw) && typeof raw.$ref === 'string' ? raw.$ref : '')).join(' → ');
    if (refs !== ' → ') {
      if (ancestors.has(refs)) return;
      ancestors = new Set([...ancestors, refs]);
    }
    const before = this.shape(this.before, rawBefore, depth);
    const after = this.shape(this.after, rawAfter, depth);
    if (!Object.keys(before).length || !Object.keys(after).length) return;

    const was = typesOf(before);
    const now = typesOf(after);
    if (was.length && now.length && !(covers(was, now) && covers(now, was))) {
      // A request may accept more; a response may return less.
      const widened = covers(now, was);
      const narrowed = covers(was, now);
      this.emit(direction, { request: widened ? 'info' : 'breaking', response: narrowed ? 'info' : 'breaking' }, 'type.changed', where, `type ${was.join('|')} → ${now.join('|')}`);
      return;
    }

    if (Array.isArray(before.enum) && Array.isArray(after.enum)) {
      const missing = (values: unknown[], from: unknown[]) => values.filter((value) => !from.some((other) => JSON.stringify(other) === JSON.stringify(value)));
      const removed = missing(before.enum as unknown[], after.enum as unknown[]);
      const added = missing(after.enum as unknown[], before.enum as unknown[]);
      if (removed.length) this.emit(direction, { request: 'breaking', response: 'info' }, 'enum.value-removed', where, `no longer allows ${removed.map((value) => JSON.stringify(value)).join(', ')}`);
      if (added.length) this.emit(direction, { request: 'info', response: 'warning' }, 'enum.value-added', where, `now allows ${added.map((value) => JSON.stringify(value)).join(', ')}`);
    } else if (Array.isArray(after.enum) && !Array.isArray(before.enum)) {
      this.emit(direction, { request: 'breaking', response: 'info' }, 'enum.added', where, 'values are now restricted to a list');
    }

    const props = (schema: Node) => (isNode(schema.properties) ? schema.properties : {});
    const required = (schema: Node) => new Set(Array.isArray(schema.required) ? (schema.required as string[]) : []);
    const [oldProps, newProps, oldRequired, newRequired] = [props(before), props(after), required(before), required(after)];
    for (const name of Object.keys(oldProps)) {
      const at = `${where}.${name}`;
      if (!(name in newProps)) {
        this.emit(direction, { request: 'warning', response: 'breaking' }, 'property.removed', at, 'property removed');
        continue;
      }
      if (!oldRequired.has(name) && newRequired.has(name)) this.emit(direction, { request: 'breaking', response: 'info' }, 'property.became-required', at, 'property is now required');
      if (oldRequired.has(name) && !newRequired.has(name)) this.emit(direction, { request: 'info', response: 'breaking' }, 'property.became-optional', at, 'property is no longer required: it may be missing');
      this.compare(oldProps[name], newProps[name], direction, at, depth + 1, ancestors);
    }
    for (const name of Object.keys(newProps).filter((name) => !(name in oldProps))) {
      if (newRequired.has(name)) this.emit(direction, { request: 'breaking', response: 'info' }, 'property.required-added', `${where}.${name}`, 'new required property');
      else this.emit(direction, { request: 'info', response: 'info' }, 'property.added', `${where}.${name}`, 'new optional property');
    }
    if (before.items !== undefined && after.items !== undefined) this.compare(before.items, after.items, direction, `${where}[]`, depth + 1, ancestors);
    if (['oneOf', 'anyOf'].some((key) => before[key] !== undefined || after[key] !== undefined) && JSON.stringify([before.oneOf, before.anyOf]) !== JSON.stringify([after.oneOf, after.anyOf])) {
      this.emit(direction, { request: 'warning', response: 'warning' }, 'schema.alternatives-changed', where, 'oneOf/anyOf changed; alternatives are not compared one by one');
    }
  }
}

interface Parameter {
  name: string;
  location: string;
  required: boolean;
  schema: unknown;
}

const normalizePath = (path: string) => path.replace(/\{[^}]+\}/g, '{}');
const listOf = (value: unknown): unknown[] => (Array.isArray(value) ? (value as unknown[]) : []);

function operations(document: Node): Map<string, { label: string; operation: Node; shared: unknown[] }> {
  const found = new Map<string, { label: string; operation: Node; shared: unknown[] }>();
  for (const [path, rawItem] of Object.entries(isNode(document.paths) ? document.paths : {})) {
    const item = deref(document, rawItem);
    if (!isNode(item)) continue;
    for (const method of METHODS) {
      const operation = item[method];
      if (isNode(operation)) found.set(`${method.toUpperCase()} ${normalizePath(path)}`, { label: `${method.toUpperCase()} ${path}`, operation, shared: listOf(item.parameters) });
    }
  }
  return found;
}

/** Query, header and cookie parameters (path parameters belong to the path, compared by position). */
function parameters(document: Node, shared: unknown[], operation: Node): Map<string, Parameter> {
  const result = new Map<string, Parameter>();
  for (const raw of [...shared, ...listOf(operation.parameters)]) {
    const parameter = deref(document, raw);
    if (!isNode(parameter) || typeof parameter.name !== 'string' || typeof parameter.in !== 'string' || ['path', 'body', 'formData'].includes(parameter.in)) continue;
    const schema = parameter.schema ?? (parameter.type ? { type: parameter.type, enum: parameter.enum, items: parameter.items } : undefined);
    result.set(`${parameter.in}:${parameter.name}`, { name: parameter.name, location: parameter.in, required: parameter.required === true, schema });
  }
  return result;
}

const JSON_TYPES = /json/i;

/** The schema of an OpenAPI 3 `content` map: the JSON media type, else the first one. */
function mediaSchema(document: Node, content: Node): unknown {
  const types = Object.keys(content);
  const chosen = types.find((type) => JSON_TYPES.test(type)) ?? types[0];
  const media = chosen ? deref(document, content[chosen]) : undefined;
  return isNode(media) ? media.schema : undefined;
}

/** The request body schema (OpenAPI 3 `requestBody`, Swagger 2 `in: body`) and whether it is required. */
function requestBody(document: Node, shared: unknown[], operation: Node): { schema: unknown; required: boolean } | null {
  const body = deref(document, operation.requestBody);
  if (isNode(body) && isNode(body.content)) return { schema: mediaSchema(document, body.content), required: body.required === true };
  const legacy = [...shared, ...listOf(operation.parameters)].map((item) => deref(document, item)).find((item) => isNode(item) && item.in === 'body');
  return isNode(legacy) ? { schema: legacy.schema, required: legacy.required === true } : null;
}

function responseSchema(document: Node, raw: unknown): unknown {
  const response = deref(document, raw);
  if (!isNode(response)) return undefined;
  return isNode(response.content) ? mediaSchema(document, response.content) : response.schema;
}

/** Changes between two OpenAPI (3.x or Swagger 2) documents, from a client's point of view. */
export function diffOpenApi(before: unknown, after: unknown): ContractChange[] {
  if (!isNode(before) || !isNode(after)) return [];
  const out: ContractChange[] = [];
  const schemas = new SchemaDiff(before, after, out);
  const oldOps = operations(before);
  const newOps = operations(after);
  for (const [key, old] of oldOps) {
    const current = newOps.get(key);
    if (!current) {
      out.push({ severity: 'breaking', rule: 'operation.removed', where: old.label, detail: 'operation removed' });
      continue;
    }
    const where = current.label;
    const oldParams = parameters(before, old.shared, old.operation);
    const newParams = parameters(after, current.shared, current.operation);
    for (const [id, parameter] of oldParams) {
      const next = newParams.get(id);
      const at = `${where} › ${parameter.location} ${parameter.name}`;
      if (!next) {
        out.push({ severity: 'warning', rule: 'parameter.removed', where: at, detail: 'parameter removed; clients that send it may be rejected or ignored' });
        continue;
      }
      if (!parameter.required && next.required) out.push({ severity: 'breaking', rule: 'parameter.became-required', where: at, detail: 'parameter is now required' });
      schemas.compare(parameter.schema, next.schema, 'request', at);
    }
    for (const [id, parameter] of newParams) {
      if (oldParams.has(id)) continue;
      const at = `${where} › ${parameter.location} ${parameter.name}`;
      out.push(parameter.required ? { severity: 'breaking', rule: 'parameter.required-added', where: at, detail: 'new required parameter' } : { severity: 'info', rule: 'parameter.added', where: at, detail: 'new optional parameter' });
    }

    const oldBody = requestBody(before, old.shared, old.operation);
    const newBody = requestBody(after, current.shared, current.operation);
    if (!oldBody && newBody?.required) out.push({ severity: 'breaking', rule: 'request.body-required-added', where, detail: 'a request body is now required' });
    if (oldBody && newBody) {
      if (!oldBody.required && newBody.required) out.push({ severity: 'breaking', rule: 'request.body-became-required', where, detail: 'the request body is now required' });
      schemas.compare(oldBody.schema, newBody.schema, 'request', `${where} › request body`);
    }

    const oldResponses = isNode(old.operation.responses) ? old.operation.responses : {};
    const newResponses = isNode(current.operation.responses) ? current.operation.responses : {};
    for (const [code, raw] of Object.entries(oldResponses)) {
      const at = `${where} › response ${code}`;
      if (!(code in newResponses)) {
        out.push({ severity: /^2/.test(code) ? 'breaking' : 'info', rule: 'response.removed', where: at, detail: 'response removed' });
        continue;
      }
      schemas.compare(responseSchema(before, raw), responseSchema(after, newResponses[code]), 'response', `${at} body`);
    }
    for (const code of Object.keys(newResponses).filter((code) => !(code in oldResponses))) {
      out.push({ severity: /^2/.test(code) ? 'warning' : 'info', rule: 'response.added', where: `${where} › response ${code}`, detail: 'new response status' });
    }
  }
  for (const [key, operation] of newOps) if (!oldOps.has(key)) out.push({ severity: 'info', rule: 'operation.added', where: operation.label, detail: 'new operation' });
  return out;
}

/** Changes between two JSON Schemas used as data both written and read: the stricter rule applies. */
export function diffJsonSchema(before: unknown, after: unknown): ContractChange[] {
  const out: ContractChange[] = [];
  new SchemaDiff(before, after, out).compare(before, after, 'both', '$');
  return out;
}

interface GraphField {
  type: string;
  args: Map<string, { type: string; hasDefault: boolean }>;
  hasDefault: boolean;
}

interface GraphType {
  kind: string;
  fields: Map<string, GraphField>;
  /** Enum values or union members. */
  members: string[];
}

/** A small reader for GraphQL SDL type definitions; directives, descriptions and comments are ignored. */
export function parseGraphqlTypes(sdl: string): Map<string, GraphType> {
  const text = sdl
    .replace(/"""[\s\S]*?"""/g, ' ')
    .replace(/"(?:\\.|[^"\\])*"/g, '""')
    .replace(/#[^\n]*/g, ' ')
    .replace(/@\w+(\s*\([^)]*\))?/g, ' ');
  const types = new Map<string, GraphType>();
  const get = (kind: string, name: string) => {
    const existing = types.get(name);
    if (existing) return existing;
    const created: GraphType = { kind, fields: new Map(), members: [] };
    types.set(name, created);
    return created;
  };
  for (const match of text.matchAll(/\b(?:extend\s+)?(type|input|interface|enum)\s+(\w+)[^{]*\{([^}]*)\}/g)) {
    const [, kind, name, body] = match as unknown as [string, string, string, string];
    const type = get(kind, name);
    if (kind === 'enum') {
      type.members.push(...(body.match(/\b[A-Za-z_]\w*\b/g) ?? []));
      continue;
    }
    for (const field of body.matchAll(/(\w+)\s*(?:\(([^)]*)\))?\s*:\s*([[\]\w!]+)(\s*=\s*[^\s,)]+)?/g)) {
      const [, fieldName, rawArgs, fieldType, fieldDefault] = field as unknown as [string, string, string | undefined, string, string | undefined];
      const args = new Map<string, { type: string; hasDefault: boolean }>();
      for (const arg of (rawArgs ?? '').matchAll(/(\w+)\s*:\s*([[\]\w!]+)(\s*=\s*[^\s,)]+)?/g)) args.set(arg[1]!, { type: arg[2]!, hasDefault: arg[3] !== undefined });
      type.fields.set(fieldName, { type: fieldType, args, hasDefault: fieldDefault !== undefined });
    }
  }
  for (const match of text.matchAll(/\bunion\s+(\w+)\s*=\s*\|?\s*([\w\s|]+?)(?=\s+(?:type|input|interface|enum|union|scalar|schema|extend|directive)\b|\s*$)/g)) {
    get('union', match[1]!).members.push(...match[2]!.split('|').map((member) => member.trim()).filter(Boolean));
  }
  for (const match of text.matchAll(/\bscalar\s+(\w+)/g)) get('scalar', match[1]!);
  return types;
}

/** Changes between two GraphQL schemas (SDL), from a client's point of view. */
export function diffGraphql(beforeSdl: string, afterSdl: string): ContractChange[] {
  const before = parseGraphqlTypes(beforeSdl);
  const after = parseGraphqlTypes(afterSdl);
  const out: ContractChange[] = [];
  const add = (severity: ChangeSeverity, rule: string, where: string, detail: string) => out.push({ severity, rule, where, detail });
  const required = (type: string) => type.endsWith('!');
  for (const [name, old] of before) {
    const current = after.get(name);
    if (!current) {
      add('breaking', 'type.removed', name, `${old.kind} removed`);
      continue;
    }
    if (current.kind !== old.kind) {
      add('breaking', 'type.kind-changed', name, `${old.kind} → ${current.kind}`);
      continue;
    }
    if (old.kind === 'enum' || old.kind === 'union') {
      const what = old.kind === 'enum' ? 'value' : 'member';
      for (const member of old.members.filter((member) => !current.members.includes(member))) add('breaking', `${old.kind}.${what}-removed`, `${name}.${member}`, `${what} removed`);
      for (const member of current.members.filter((member) => !old.members.includes(member))) add('warning', `${old.kind}.${what}-added`, `${name}.${member}`, `new ${what}; clients that handle every case may not know it`);
      continue;
    }
    const input = old.kind === 'input';
    for (const [fieldName, field] of old.fields) {
      const at = `${name}.${fieldName}`;
      const next = current.fields.get(fieldName);
      if (!next) {
        add('breaking', 'field.removed', at, 'field removed');
        continue;
      }
      if (next.type !== field.type) {
        // Output fields may become stricter (T → T!); input fields may become looser (T! → T).
        const safe = input ? field.type === `${next.type}!` : next.type === `${field.type}!`;
        add(safe ? 'info' : 'breaking', 'field.type-changed', at, `${field.type} → ${next.type}`);
      }
      for (const [argName, arg] of field.args) {
        const nextArg = next.args.get(argName);
        if (!nextArg) add('breaking', 'argument.removed', `${at}(${argName})`, 'argument removed');
        else if (nextArg.type !== arg.type) add(arg.type === `${nextArg.type}!` ? 'info' : 'breaking', 'argument.type-changed', `${at}(${argName})`, `${arg.type} → ${nextArg.type}`);
      }
      for (const [argName, arg] of next.args) {
        if (field.args.has(argName)) continue;
        add(required(arg.type) && !arg.hasDefault ? 'breaking' : 'info', 'argument.added', `${at}(${argName})`, required(arg.type) && !arg.hasDefault ? 'new required argument' : 'new optional argument');
      }
    }
    for (const [fieldName, field] of current.fields) {
      if (old.fields.has(fieldName)) continue;
      const breaking = input && required(field.type) && !field.hasDefault;
      add(breaking ? 'breaking' : 'info', 'field.added', `${name}.${fieldName}`, breaking ? 'new required input field' : 'new field');
    }
  }
  for (const [name, type] of after) if (!before.has(name)) add('info', 'type.added', name, `new ${type.kind}`);
  return out;
}
