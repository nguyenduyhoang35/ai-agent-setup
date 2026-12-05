import { describe, expect, it } from 'vitest';
import { diffGraphql, diffJsonSchema, diffOpenApi, type ContractChange } from '../../src/core/contract';

type Json = string | number | boolean | null | Json[] | { [key: string]: Json };
type JsonObject = { [key: string]: Json };

const rules = (changes: ContractChange[], severity?: string) => changes.filter((change) => !severity || change.severity === severity).map((change) => `${change.rule} @ ${change.where}`).sort();

/** The object at a path of keys; throws when the fixture does not have it. */
function at(doc: JsonObject, ...keys: string[]): JsonObject {
  let node: Json = doc;
  for (const key of keys) {
    const next: Json | undefined = Array.isArray(node) ? node[Number(key)] : typeof node === 'object' && node !== null ? node[key] : undefined;
    if (next === undefined) throw new Error(`fixture has no ${keys.join('.')}`);
    node = next;
  }
  if (typeof node !== 'object' || node === null || Array.isArray(node)) throw new Error(`${keys.join('.')} is not an object`);
  return node;
}
const listAt = (doc: JsonObject, ...keys: string[]): Json[] => {
  const parent = at(doc, ...keys.slice(0, -1))[keys[keys.length - 1]!];
  if (!Array.isArray(parent)) throw new Error(`${keys.join('.')} is not a list`);
  return parent;
};

const user: JsonObject = { type: 'object', required: ['id', 'name'], properties: { id: { type: 'integer' }, name: { type: 'string' }, role: { type: 'string', enum: ['admin', 'member'] } } };
const BODY = ['paths', '/users', 'post', 'requestBody', 'content', 'application/json', 'schema'];
const api = (patch: (doc: JsonObject) => void = () => {}) => {
  const doc: JsonObject = structuredClone({
    openapi: '3.1.0',
    paths: {
      '/users/{id}': {
        parameters: [{ name: 'id', in: 'path', required: true, schema: { type: 'integer' } }],
        get: {
          parameters: [{ name: 'fields', in: 'query', schema: { type: 'string' } }],
          responses: { '200': { content: { 'application/json': { schema: { $ref: '#/components/schemas/User' } } } }, '404': { description: 'missing' } },
        },
      },
      '/users': {
        post: {
          requestBody: { required: true, content: { 'application/json': { schema: { type: 'object', required: ['name'], properties: { name: { type: 'string' }, role: { type: 'string', enum: ['admin', 'member'] } } } } } },
          responses: { '201': { content: { 'application/json': { schema: { $ref: '#/components/schemas/User' } } } } },
        },
      },
    },
    components: { schemas: { User: user } },
  });
  patch(doc);
  return doc;
};

describe('OpenAPI compatibility (P2)', () => {
  it('should find nothing between identical documents, and only additions when the API grows', () => {
    expect(diffOpenApi(api(), api())).toEqual([]);
    const grown = diffOpenApi(api(), api((doc) => {
      at(doc, 'paths', '/users').get = { responses: { '200': { description: 'list' } } };
      at(doc, 'components', 'schemas', 'User', 'properties').email = { type: 'string' };
      listAt(doc, 'paths', '/users/{id}', 'get', 'parameters').push({ name: 'expand', in: 'query', schema: { type: 'boolean' } });
    }));
    expect(rules(grown, 'breaking')).toEqual([]);
    expect(rules(grown)).toEqual(['operation.added @ GET /users', 'parameter.added @ GET /users/{id} › query expand', 'property.added @ GET /users/{id} › response 200 body.email', 'property.added @ POST /users › response 201 body.email']);
  });

  it('should report removals, new requirements and narrowed types as breaking, through $ref', () => {
    const changed = diffOpenApi(api(), api((doc) => {
      delete at(doc, 'components', 'schemas', 'User', 'properties').name;
      at(doc, 'components', 'schemas', 'User').required = ['id'];
      at(doc, 'paths', '/users/{id}', 'get', 'parameters', '0').required = true;
      at(doc, ...BODY).required = ['name', 'role'];
      at(doc, ...BODY, 'properties', 'role').enum = ['member'];
      delete at(doc, 'paths', '/users/{id}', 'get', 'responses')['404'];
    }));
    expect(rules(changed, 'breaking')).toEqual([
      'enum.value-removed @ POST /users › request body.role',
      'parameter.became-required @ GET /users/{id} › query fields',
      'property.became-required @ POST /users › request body.role',
      'property.removed @ GET /users/{id} › response 200 body.name',
      'property.removed @ POST /users › response 201 body.name',
    ]);
    expect(rules(changed, 'info')).toContain('response.removed @ GET /users/{id} › response 404');
  });

  it('should judge the same change by direction: a removed enum value breaks requests, an added one is a warning in responses', () => {
    const changed = diffOpenApi(api(), api((doc) => {
      at(doc, 'components', 'schemas', 'User', 'properties', 'role').enum = ['admin', 'member', 'guest'];
    }));
    expect(changed.map((change) => change.severity)).toEqual(['warning', 'warning']);
    const widened = diffOpenApi(api(), api((doc) => {
      at(doc, ...BODY, 'properties', 'name').type = ['string', 'null'];
      at(doc, 'components', 'schemas', 'User', 'properties', 'id').type = 'number';
    }));
    expect(widened.map((change) => `${change.severity} ${change.where}`).sort()).toEqual([
      'breaking GET /users/{id} › response 200 body.id',
      'breaking POST /users › response 201 body.id',
      'info POST /users › request body.name',
    ]);
  });

  it('should match paths whose parameter was renamed, and report a removed operation or success response', () => {
    const renamed = api((doc) => {
      const paths = at(doc, 'paths');
      paths['/users/{userId}'] = paths['/users/{id}']!;
      delete paths['/users/{id}'];
    });
    expect(diffOpenApi(api(), renamed)).toEqual([]);
    const removed = diffOpenApi(api(), api((doc) => {
      delete at(doc, 'paths', '/users').post;
      const responses = at(doc, 'paths', '/users/{id}', 'get', 'responses');
      delete responses['200'];
      responses['204'] = { description: 'empty' };
    }));
    expect(rules(removed, 'breaking')).toEqual(['operation.removed @ POST /users', 'response.removed @ GET /users/{id} › response 200']);
  });

  it('should merge allOf members and read Swagger 2 body parameters', () => {
    const withAllOf = (extra: object) => ({ openapi: '3.0.3', paths: { '/a': { get: { responses: { '200': { content: { 'application/json': { schema: { allOf: [{ $ref: '#/components/schemas/Base' }, extra] } } } } } } } }, components: { schemas: { Base: { type: 'object', required: ['id'], properties: { id: { type: 'string' } } } } } });
    expect(rules(diffOpenApi(withAllOf({ properties: { note: { type: 'string' } } }), withAllOf({ properties: {} })), 'breaking')).toEqual(['property.removed @ GET /a › response 200 body.note']);
    const swagger = (required: string[]) => ({ swagger: '2.0', paths: { '/b': { post: { parameters: [{ in: 'body', name: 'body', schema: { type: 'object', required, properties: { a: { type: 'string' }, b: { type: 'string' } } } }], responses: { '200': { description: 'ok' } } } } } });
    expect(rules(diffOpenApi(swagger(['a']), swagger(['a', 'b'])), 'breaking')).toEqual(['property.became-required @ POST /b › request body.b']);
  });

  it('should compare a recursive schema once, not once per level', () => {
    const tree = (extra: object) => ({ openapi: '3.1.0', paths: { '/t': { get: { responses: { '200': { content: { 'application/json': { schema: { $ref: '#/components/schemas/Node' } } } } } } } }, components: { schemas: { Node: { type: 'object', properties: { children: { type: 'array', items: { $ref: '#/components/schemas/Node' } }, ...extra } } } } });
    expect(rules(diffOpenApi(tree({ label: { type: 'string' } }), tree({})), 'breaking')).toEqual(['property.removed @ GET /t › response 200 body.label']);
  });
});

describe('JSON Schema compatibility (P2)', () => {
  it('should apply the stricter rule because the data is both written and read', () => {
    const schema = (patch: object) => ({ type: 'object', required: ['a'], properties: { a: { type: 'string' }, b: { type: 'integer' } }, ...patch });
    expect(diffJsonSchema(schema({}), schema({}))).toEqual([]);
    expect(rules(diffJsonSchema(schema({}), schema({ required: ['a', 'b'] })), 'breaking')).toEqual(['property.became-required @ $.b']);
    expect(rules(diffJsonSchema(schema({}), schema({ properties: { a: { type: 'string' } } })), 'breaking')).toEqual(['property.removed @ $.b']);
    expect(rules(diffJsonSchema(schema({}), schema({ properties: { a: { type: 'string' }, b: { type: 'number' } } })), 'breaking')).toEqual(['type.changed @ $.b']);
  });
});

describe('GraphQL compatibility (P2)', () => {
  const SDL = `
    """A person"""
    type User { id: ID! name: String  # display name
      posts(first: Int = 10): [Post!]! }
    type Post { id: ID! title: String! }
    input NewPost { title: String! body: String }
    enum Role { ADMIN MEMBER }
    union Result = User | Post
    type Query { user(id: ID!): User @deprecated(reason: "use node") }`;

  it('should find nothing between equal schemas and only additions when the schema grows', () => {
    expect(diffGraphql(SDL, SDL)).toEqual([]);
    const grown = diffGraphql(SDL, SDL.replace('title: String! }', 'title: String! tags: [String] }').replace('input NewPost { title: String! body: String }', 'input NewPost { title: String! body: String draft: Boolean = false }'));
    expect(rules(grown, 'breaking')).toEqual([]);
    expect(rules(grown)).toEqual(['field.added @ NewPost.draft', 'field.added @ Post.tags']);
  });

  it('should report removed fields, values, members and new required inputs as breaking', () => {
    const changed = diffGraphql(
      SDL,
      SDL.replace(' name: String', '')
        .replace('ADMIN MEMBER', 'MEMBER GUEST')
        .replace('union Result = User | Post', 'union Result = User')
        .replace('body: String }', 'body: String priority: Int! }')
        .replace('posts(first: Int = 10)', 'posts(first: Int = 10, after: String!)')
        .replace('type Query { user(id: ID!): User', 'type Query { user(id: ID!): User!'),
    );
    expect(rules(changed, 'breaking')).toEqual(['argument.added @ User.posts(after)', 'enum.value-removed @ Role.ADMIN', 'field.added @ NewPost.priority', 'field.removed @ User.name', 'union.member-removed @ Result.Post']);
    expect(rules(changed, 'warning')).toEqual(['enum.value-added @ Role.GUEST']);
    expect(rules(changed, 'info')).toEqual(['field.type-changed @ Query.user']);
  });

  it('should treat a stricter input field and a looser output field as breaking', () => {
    const changed = diffGraphql(SDL, SDL.replace('body: String }', 'body: String! }').replace('title: String! }', 'title: String }'));
    expect(rules(changed, 'breaking')).toEqual(['field.type-changed @ NewPost.body', 'field.type-changed @ Post.title']);
  });
});
