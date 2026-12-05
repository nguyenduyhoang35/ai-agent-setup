import { spawn, spawnSync } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { createServer } from 'node:net';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { BrowserSession, RuntimeGates, runGates, type GateConfig, type GateRecord, type GateRunContext } from '../../../src/quality';
import { gateById } from '../../../src/quality/gates';
import { SchemaValidator } from '../../../src/registry';
import { writeTree } from '../../helpers/fs-tree';
import { usableBrowser } from '../../helpers/browser';
import type { JourneyResult } from '../../../src/quality';
import { REPO_ROOT } from '../../helpers/v1-cli';

const validator = new SchemaValidator(join(REPO_ROOT, 'catalog', 'schemas'));
const browser = usableBrowser();

function repository(files: Record<string, string>) {
  const root = writeTree(files, 'runtime-gates-');
  const git = (...args: string[]) => spawnSync('git', ['-C', root, '-c', 'user.email=t@example.invalid', '-c', 'user.name=t', '-c', 'commit.gpgsign=false', ...args], { encoding: 'utf8' });
  git('init', '-q');
  git('checkout', '-q', '-b', 'main');
  git('add', '.');
  git('commit', '-qm', 'base', '--allow-empty');
  const write = (path: string, content: string) => {
    mkdirSync(dirname(join(root, path)), { recursive: true });
    writeFileSync(join(root, path), content);
  };
  return { root, git, write };
}

function context(root: string, config: GateConfig, evidence: Map<string, string>): GateRunContext {
  return {
    runId: 'run-20261204T100000Z-abcdef',
    root,
    project: { name: 'demo', commit: null },
    environment: { platform: process.platform, arch: process.arch, node: process.version, ci: false },
    facts: { ecosystems: [], nodePackageManager: null, scripts: {}, lockfiles: [] },
    config,
    evidence: {
      write: (gate, name, content) => {
        evidence.set(`${gate}/${name}`, content);
        return { path: `evidence/${gate}/${name}`, checksum: `sha256:${'0'.repeat(64)}` };
      },
    },
    validate: (record) => validator.validate('urn:ai-agent-setup:contracts:v1:gate-record', record),
  };
}

async function gate(root: string, id: string, config: GateConfig = {}): Promise<{ record: GateRecord; evidence: Map<string, string> }> {
  const evidence = new Map<string, string>();
  const report = await runGates({ gates: [], required: [id] }, context(root, config, evidence));
  return { record: report.records[0]!, evidence };
}

const expectGate = (record: GateRecord, status: GateRecord['status'], reason: string | RegExp) => {
  expect(record.status, record.reason ?? '').toBe(status);
  if (typeof reason === 'string') expect(record.reason).toContain(reason);
  else expect(record.reason).toMatch(reason);
};

const OPENAPI = `openapi: 3.1.0
info: { title: demo, version: "1" }
paths:
  /cases/{id}:
    get:
      responses:
        "200":
          content:
            application/json:
              schema:
                type: object
                required: [id, title]
                properties:
                  id: { type: string }
                  title: { type: string }
`;
const SDL = 'type Case { id: ID! title: String }\ntype Query { case(id: ID!): Case }\n';

describe('gate.contract-compat (P2)', () => {
  const files = { gates: { 'gate.contract-compat': { files: ['api/openapi.yaml'] } } };

  it('should be NOT_VERIFIED without a contract, and PASS when the contract only grows', async () => {
    const { root, write } = repository({ 'api/openapi.yaml': OPENAPI });
    expectGate((await gate(root, 'gate.contract-compat')).record, 'NOT_VERIFIED', 'no contract to compare');
    expectGate((await gate(root, 'gate.contract-compat', files)).record, 'PASS', /^1 contract\(s\) compared with main \([0-9a-f]{12}\): no breaking change$/);
    write('api/openapi.yaml', OPENAPI.replace('title: { type: string }', 'title: { type: string }\n                  court: { type: string }'));
    const { record, evidence } = await gate(root, 'gate.contract-compat', files);
    expectGate(record, 'PASS', 'no breaking change');
    expect((JSON.parse(evidence.get('gate.contract-compat/contracts.json')!) as { contracts: unknown[] }).contracts[0]).toMatchObject({ path: 'api/openapi.yaml', kind: 'openapi', status: 'compared', additions: 1, breaking: [] });
  });

  it('should FAIL a breaking change against the base commit, and PASS only once a person accepts it in gates.json', async () => {
    const { root, write } = repository({ 'api/openapi.yaml': OPENAPI });
    write('api/openapi.yaml', OPENAPI.replace('required: [id, title]', 'required: [id]').replace('                  title: { type: string }\n', ''));
    const failed = (await gate(root, 'gate.contract-compat', files)).record;
    expectGate(failed, 'FAIL', 'api/openapi.yaml GET /cases/{id} › response 200 body.title: property removed (property.removed)');
    expect(failed.reason).toContain('have a person accept it in gates["gate.contract-compat"].allow');
    const accepted = { gates: { 'gate.contract-compat': { files: ['api/openapi.yaml'], allow: ['api/openapi.yaml#property.removed@GET /cases/{id} › response 200 body.title'] } } };
    expectGate((await gate(root, 'gate.contract-compat', accepted)).record, 'PASS', '1 breaking change(s) accepted in gates.json');
  });

  it('should read contracts named by a locked spec, and fail a removed or unreadable contract', async () => {
    const lock = { schemaVersion: 'spec-lock/v2', id: 'cases', specSha256: 'x', requirements: [], tasks: [], contracts: [{ id: 'C-001', kind: 'graphql', path: 'api/schema.graphql' }] };
    const { root, write, git } = repository({ 'api/schema.graphql': SDL, 'api/openapi.yaml': OPENAPI, 'specs/cases/spec.lock.json': JSON.stringify(lock) });
    expectGate((await gate(root, 'gate.contract-compat')).record, 'PASS', '1 contract(s) compared');
    write('api/schema.graphql', SDL.replace(' title: String', ''));
    expectGate((await gate(root, 'gate.contract-compat')).record, 'FAIL', 'Case.title: field removed (field.removed)');
    git('checkout', '-q', '--', 'api/schema.graphql');
    git('rm', '-q', 'api/openapi.yaml');
    expectGate((await gate(root, 'gate.contract-compat', files)).record, 'FAIL', 'the whole contract was removed');
    git('checkout', '-q', 'HEAD', '--', 'api/openapi.yaml');
    write('api/openapi.yaml', 'openapi: [unclosed');
    expectGate((await gate(root, 'gate.contract-compat', files)).record, 'FAIL', 'api/openapi.yaml: does not parse');
  });

  it('should not claim a protobuf contract is compatible, and PASS a contract that is new since the base', async () => {
    const { root, write } = repository({ 'api/case.proto': 'syntax = "proto3";\nmessage Case { string id = 1; }\n' });
    expectGate((await gate(root, 'gate.contract-compat', { gates: { 'gate.contract-compat': { files: ['api/case.proto'] } } })).record, 'NOT_VERIFIED', 'api/case.proto: proto contracts are not compared');
    write('api/new.json', JSON.stringify({ type: 'object', properties: { a: { type: 'string' } } }));
    expectGate((await gate(root, 'gate.contract-compat', { gates: { 'gate.contract-compat': { files: ['api/new.json'] } } })).record, 'PASS', '1 new contract(s) without a base version');
  });
});

const FORM = `<!doctype html><html lang="en"><head><title>Sign in</title></head><body>
<form id="f"><label for="name">Name</label><input id="name"><label for="secret">Secret</label><input id="secret" type="password"><button type="submit">Sign in</button></form>
<p id="out"></p>
<script>document.getElementById('f').addEventListener('submit', function (e) { e.preventDefault();
  var n = document.getElementById('name').value, s = document.getElementById('secret').value;
  document.getElementById('out').textContent = s === 'open-sesame' ? 'Welcome ' + n : 'Wrong secret';
  if (location.hash !== '#quiet' && n === 'boom') console.error('render failed for', n);
});</script></body></html>`;

/** A journey summary as the gate stores it. */
type Stored = Omit<JourneyResult, 'screenshots'> & { screenshots: Array<{ artifact: string; checksum: string }> };

const journey = (id: string, steps: unknown[], extra: object = {}) => JSON.stringify({ schemaVersion: 'journey/v1', id, title: id, steps, ...extra });

async function freePort(): Promise<number> {
  return new Promise((resolve) => {
    const server = createServer();
    server.listen(0, '127.0.0.1', () => {
      const { port } = server.address() as { port: number };
      server.close(() => resolve(port));
    });
  });
}

const SERVER = `const http = require('http'); const port = Number(process.argv[2]);
if (process.argv[3] === 'crash') { console.error('cannot start: missing config'); process.exit(3); }
http.createServer((req, res) => {
  if (req.url === '/') { res.setHeader('content-type', 'text/html'); res.end('<!doctype html><html lang="en"><body><h1>Cases</h1><a href="/list">Open list</a><script>fetch("/api/cases?token=abc").then(function(){})</script></body></html>'); return; }
  if (req.url === '/list') { res.setHeader('content-type', 'text/html'); res.end('<!doctype html><html lang="en"><body><h1>List</h1></body></html>'); return; }
  if (req.url.indexOf('/api/cases') === 0) { res.statusCode = process.argv[3] === 'broken' ? 500 : 200; res.end('[]'); return; }
  res.statusCode = 404; res.end('missing');
}).listen(port, '127.0.0.1');
`;

/** A stand-in for a browser that cannot start: it says why on stderr and exits, as Chromium does. */
function brokenBrowser(message: string): string {
  const dir = mkdtempSync(join(tmpdir(), 'runtime-gates-broken-'));
  const path = join(dir, 'chromium');
  writeFileSync(path, `#!/bin/sh\necho '${message}' >&2\nexit 1\n`, { mode: 0o755 });
  return path;
}

const NO_SANDBOX = '[1:1:ERROR:zygote_host_impl_linux.cc(130)] No usable sandbox! If you want to live dangerously, try --no-sandbox.';

describe.skipIf(process.platform === 'win32')('a browser that cannot start (P2)', () => {
  it('should say why it stopped, and not throw from its closed pipes', async () => {
    const profile = mkdtempSync(join(tmpdir(), 'runtime-gates-profile-'));
    const session = BrowserSession.launch(brokenBrowser(NO_SANDBOX), profile);
    await expect(session.newPage()).rejects.toThrow(/exited \(code 1\): Chrome's sandbox cannot start on this host/);
    expect(session.closed).toBe(true);
    await session.close();
  });

  it('should make the journey gate NOT_VERIFIED with that reason, never run Chrome without its sandbox', async () => {
    const { root, write } = repository({ 'app.html': FORM });
    write('.ai-agent-setup/journeys/sign-in.json', journey('sign-in', [{ goto: 'app.html' }]));
    const ctx = context(root, {}, new Map());
    const exec = () => Promise.resolve({ exitCode: 0, output: '', interrupted: null, error: null, truncated: false });
    const outcome = await new RuntimeGates({ root, config: {}, evidence: ctx.evidence, exec, browser: brokenBrowser(NO_SANDBOX) }).run(gateById('gate.runtime-journey')!);
    expect(outcome).toMatchObject({ status: 'NOT_VERIFIED', reason: expect.stringContaining("Chrome's sandbox cannot start on this host") as unknown });
    expect(outcome.reason).toContain('does not run Chrome without its sandbox');
  });

  it('should pass on the last line the browser wrote when the cause is something else', async () => {
    const profile = mkdtempSync(join(tmpdir(), 'runtime-gates-profile-'));
    const session = BrowserSession.launch(brokenBrowser('cannot open display'), profile);
    await expect(session.newPage()).rejects.toThrow('the browser exited (code 1): cannot open display');
  });
});

describe.skipIf(!browser)('gate.runtime-journey (P2, real headless Chrome)', () => {
  it('should be NOT_VERIFIED without a journey, and list journeys that are not valid', async () => {
    const { root, write } = repository({ 'app.html': FORM });
    expectGate((await gate(root, 'gate.runtime-journey')).record, 'NOT_VERIFIED', 'no journey in .ai-agent-setup/journeys/');
    write('.ai-agent-setup/journeys/bad.json', JSON.stringify({ schemaVersion: 'journey/v1', id: 'bad', title: 'bad', steps: [{ hover: '#x' }] }));
    expectGate((await gate(root, 'gate.runtime-journey')).record, 'NOT_VERIFIED', 'no valid journey: .ai-agent-setup/journeys/bad.json');
  });

  it('should PASS a journey through a project page, with screenshots, and FAIL the step that does not hold', async () => {
    const { root, write } = repository({ 'app.html': FORM });
    write('.ai-agent-setup/journeys/sign-in.json', journey('sign-in', [{ goto: 'app.html' }, { fill: '#name', value: 'Lan' }, { fill: '#secret', value: 'open-sesame' }, { click: 'text=Sign in' }, { expectText: 'Welcome Lan' }, { expectVisible: '#out' }, { screenshot: 'signed-in' }]));
    const { record, evidence } = await gate(root, 'gate.runtime-journey');
    expectGate(record, 'PASS', '1 journey(s), 7 step(s) passed');
    const summary = JSON.parse(evidence.get('gate.runtime-journey/sign-in.json')!) as Stored;
    expect(summary.steps.map((step) => `${step.status} ${step.step}`)).toEqual(['PASS goto app.html', 'PASS fill #name', 'PASS fill #secret', 'PASS click text=Sign in', 'PASS expect text "Welcome Lan"', 'PASS expect visible #out', 'PASS screenshot signed-in']);
    expect(JSON.stringify(summary)).not.toContain('open-sesame');
    for (const shot of summary.screenshots) expect(readFileSync(join(root, shot.artifact)).subarray(1, 4).toString()).toBe('PNG');

    write('.ai-agent-setup/journeys/sign-in.json', journey('sign-in', [{ goto: 'app.html' }, { fill: '#secret', value: 'wrong' }, { click: 'button' }, { expectText: 'Welcome', timeoutMs: 500 }, { expectVisible: '#out' }]));
    const failed = await gate(root, 'gate.runtime-journey');
    expectGate(failed.record, 'FAIL', 'sign-in: step "expect text "Welcome"" failed: the text did not appear within 500 ms');
    expect((JSON.parse(failed.evidence.get('gate.runtime-journey/sign-in.json')!) as Stored).steps.map((step) => step.status)).toEqual(['PASS', 'PASS', 'PASS', 'FAIL', 'NOT_RUN']);
  });

  it('should FAIL on a console error even when every step passes, unless the journey accepts it', async () => {
    const { root, write } = repository({ 'app.html': FORM });
    const steps = [{ goto: 'app.html' }, { fill: '#name', value: 'boom' }, { click: 'button' }, { expectText: 'Wrong secret' }];
    write('.ai-agent-setup/journeys/noisy.json', journey('noisy', steps));
    expectGate((await gate(root, 'gate.runtime-journey')).record, 'FAIL', 'noisy: console: console.error: render failed for boom');
    write('.ai-agent-setup/journeys/noisy.json', journey('noisy', steps, { allowConsole: ['^console\\.error: render failed'] }));
    expectGate((await gate(root, 'gate.runtime-journey')).record, 'PASS', '(1 accepted by allow patterns)');
  });

  it('should start the configured server, follow links, and FAIL a request that fails, reported without its query', async () => {
    const port = await freePort();
    const url = `http://127.0.0.1:${port}`;
    const { root, write } = repository({ 'server.js': SERVER });
    write('.ai-agent-setup/journeys/browse.json', journey('browse', [{ goto: '/' }, { expectText: 'Cases' }, { click: 'text=Open list' }, { expectUrl: '/list' }, { expectText: 'List' }]));
    const ok = { gates: { 'gate.runtime-journey': { command: `node server.js ${port}`, url } } };
    const passed = await gate(root, 'gate.runtime-journey', ok);
    expectGate(passed.record, 'PASS', '1 journey(s), 5 step(s) passed');
    expect(passed.evidence.get('gate.runtime-journey/server.log')).toContain(`$ node server.js ${port}`);

    const broken = { gates: { 'gate.runtime-journey': { command: `node server.js ${port} broken`, url } } };
    const failed = (await gate(root, 'gate.runtime-journey', broken)).record;
    expectGate(failed, 'FAIL', `requests: GET ${url}/api/cases 500`);
    expect(failed.reason).not.toContain('token=abc');
  });

  it('should not test a server it did not start, and FAIL a server that stops before answering', async () => {
    const port = await freePort();
    const url = `http://127.0.0.1:${port}`;
    const { root, write } = repository({ 'server.js': SERVER });
    write('.ai-agent-setup/journeys/browse.json', journey('browse', [{ goto: '/' }]));
    const crash = { gates: { 'gate.runtime-journey': { command: `node server.js ${port} crash`, url } } };
    expectGate((await gate(root, 'gate.runtime-journey', crash)).record, 'FAIL', 'the server stopped before it answered');
    const squatter = spawn(process.execPath, [join(root, 'server.js'), String(port)], { stdio: 'ignore' });
    try {
      for (let i = 0; i < 50; i += 1) {
        if (await fetch(url).then(() => true, () => false)) break;
        await new Promise((resolve) => setTimeout(resolve, 100));
      }
      expectGate((await gate(root, 'gate.runtime-journey', { gates: { 'gate.runtime-journey': { command: `node server.js ${port}`, url } } })).record, 'NOT_VERIFIED', 'something already answers');
    } finally {
      squatter.kill();
    }
  });

  it('should take secrets from the environment, and be NOT_VERIFIED when one is not set', async () => {
    const { root, write } = repository({ 'app.html': FORM });
    write('.ai-agent-setup/journeys/sign-in.json', journey('sign-in', [{ goto: 'app.html' }, { fill: '#name', value: 'Lan' }, { fill: '#secret', value: { env: 'JOURNEY_SECRET' } }, { click: 'button' }, { expectText: 'Welcome Lan' }]));
    const definition = gateById('gate.runtime-journey')!;
    const run = async (env: Record<string, string>) => {
      const evidence = new Map<string, string>();
      const ctx = context(root, {}, evidence);
      return new RuntimeGates({ root, config: {}, evidence: ctx.evidence, exec: () => Promise.resolve({ exitCode: 0, output: '', interrupted: null, error: null, truncated: false }), env }).run(definition);
    };
    expect(await run({})).toMatchObject({ status: 'NOT_VERIFIED', reason: expect.stringContaining('sign-in needs JOURNEY_SECRET') as unknown });
    expect(await run({ JOURNEY_SECRET: 'open-sesame' })).toMatchObject({ status: 'PASS' });
  });

  it('should have the browser gone when close() returns, so its profile can be removed at once', async () => {
    for (let round = 0; round < 5; round += 1) {
      const profile = mkdtempSync(join(tmpdir(), 'runtime-gates-profile-'));
      const session = BrowserSession.launch(browser!, profile);
      await session.newPage();
      await session.close();
      expect(session.closed).toBe(true);
      rmSync(profile, { recursive: true });
      expect(existsSync(profile)).toBe(false);
    }
  });

  it('should refuse addresses that are neither http(s) nor project files', async () => {
    const { root, write } = repository({ 'app.html': FORM });
    write('.ai-agent-setup/journeys/odd.json', journey('odd', [{ goto: 'javascript:alert(1)' }]));
    expectGate((await gate(root, 'gate.runtime-journey')).record, 'FAIL', 'javascript: addresses are not opened');
    write('.ai-agent-setup/journeys/odd.json', journey('odd', [{ goto: '../outside.html' }]));
    expectGate((await gate(root, 'gate.runtime-journey')).record, 'FAIL', 'step "goto ../outside.html" failed');
  });
});
