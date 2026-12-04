import { redactText } from '../shared/redact';
import type { BrowserSession } from './browser-session';

/** Contract `urn:ai-agent-setup:contracts:v1:journey` (catalog/schemas/journey.schema.json). */
export type JourneyValue = string | { env: string };
export type JourneyStep =
  | { goto: string; timeoutMs?: number }
  | { click: string; timeoutMs?: number }
  | { fill: string; value: JourneyValue; timeoutMs?: number }
  | { expectText: string; timeoutMs?: number }
  | { expectVisible: string; timeoutMs?: number }
  | { expectUrl: string; timeoutMs?: number }
  | { screenshot: string };

export interface Journey {
  schemaVersion: 'journey/v1';
  id: string;
  title: string;
  steps: JourneyStep[];
  allowConsole?: string[];
  allowRequests?: string[];
}

export interface StepResult {
  /** What was done, without values: `fill #password`. */
  step: string;
  status: 'PASS' | 'FAIL' | 'NOT_RUN';
  durationMs: number;
  detail: string | null;
}

export interface JourneyResult {
  id: string;
  title: string;
  status: 'PASS' | 'FAIL';
  steps: StepResult[];
  /** Console errors and page exceptions that no allow pattern accepts. */
  consoleErrors: string[];
  /** Failed requests (`METHOD url status`) that no allow pattern accepts. */
  failedRequests: string[];
  /** Accepted by an allow pattern; reported, not failed. */
  allowed: string[];
  screenshots: Array<{ name: string; png: Buffer }>;
}

export interface JourneyEnvironment {
  /** Turns a `goto` value into a URL; throws with a reason when it cannot. */
  resolveUrl: (target: string) => string;
  /** Values of `{env}` references. */
  env: Record<string, string | undefined>;
  /** The gate's deadline (epoch ms). */
  deadline: number;
  signal?: AbortSignal;
}

export const DEFAULT_STEP_TIMEOUT = 10_000;
const POLL_MS = 100;
const SETTLE_QUIET_MS = 250;
const SETTLE_MAX_MS = 3_000;
const KEPT = 50;
const MESSAGE_CHARS = 300;

/** Finds an element by CSS selector, or by `text=` among links, buttons and labels; and tells if it is shown. */
const FIND = `function __find(s){if(s.indexOf('text=')===0){var t=s.slice(5).trim(),c=document.querySelectorAll('a,button,[role=button],[role=link],[role=tab],[role=menuitem],input[type=submit],input[type=button],label,summary');for(var i=0;i<c.length;i++){var v=(c[i].innerText||c[i].value||'').trim();if(v===t)return c[i]}return null}return document.querySelector(s)}function __shown(e){if(!e)return false;var r=e.getBoundingClientRect(),st=getComputedStyle(e);return r.width>0&&r.height>0&&st.visibility!=='hidden'&&st.display!=='none'}`;

export function describeStep(step: JourneyStep): string {
  if ('goto' in step) return `goto ${step.goto}`;
  if ('click' in step) return `click ${step.click}`;
  if ('fill' in step) return `fill ${step.fill}`;
  if ('expectText' in step) return `expect text ${JSON.stringify(step.expectText)}`;
  if ('expectVisible' in step) return `expect visible ${step.expectVisible}`;
  if ('expectUrl' in step) return `expect url ${step.expectUrl}`;
  return `screenshot ${step.screenshot}`;
}

/** Environment variables a journey needs and that are not set. */
export function missingEnv(journey: Journey, env: Record<string, string | undefined>): string[] {
  return [...new Set(journey.steps.flatMap((step) => ('fill' in step && typeof step.value === 'object' && env[step.value.env] === undefined ? [step.value.env] : [])))];
}

const short = (text: string) => {
  const clean = redactText(text.replace(/\s+/g, ' ').trim()).text;
  return clean.length > MESSAGE_CHARS ? `${clean.slice(0, MESSAGE_CHARS)}…` : clean;
};

/** Query strings may carry tokens; requests are reported by origin and path only. */
const withoutQuery = (url: string) => url.replace(/[?#].*$/, '');

class StepError extends Error {}

/** One journey in its own browser context (cookies and storage are not shared between journeys). */
export async function runJourney(browser: BrowserSession, journey: Journey, environment: JourneyEnvironment): Promise<JourneyResult> {
  const sleep = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));
  const { browserContextId } = await browser.send('Target.createBrowserContext', { disposeOnDetach: true });
  const { targetId } = await browser.send('Target.createTarget', { url: 'about:blank', browserContextId });
  const { sessionId: rawSession } = await browser.send('Target.attachToTarget', { targetId, flatten: true });
  const session = rawSession as string;
  const send = (method: string, params: Record<string, unknown> = {}, timeoutMs?: number) => browser.send(method, params, session, timeoutMs);

  const consoleMessages: string[] = [];
  const requestFailures: string[] = [];
  const inflight = new Map<string, string>();
  const mine = (handler: (params: Record<string, unknown>) => void) => (params: Record<string, unknown>, from: string | undefined) => from === session && handler(params);
  const offs = [
    browser.on('Runtime.consoleAPICalled', mine((params) => {
      if (params.type !== 'error' && params.type !== 'assert') return;
      const args = (params.args as Array<{ value?: unknown; description?: string; type: string }> | undefined) ?? [];
      consoleMessages.push(`console.${String(params.type)}: ${short(args.map((arg) => (typeof arg.value === 'string' || typeof arg.value === 'number' || typeof arg.value === 'boolean' ? String(arg.value) : (arg.description ?? arg.type))).join(' '))}`);
    })),
    browser.on('Runtime.exceptionThrown', mine((params) => {
      const details = params.exceptionDetails as { text?: string; exception?: { description?: string } } | undefined;
      consoleMessages.push(`uncaught: ${short((details?.exception?.description ?? details?.text ?? 'exception').split('\n')[0]!)}`);
    })),
    browser.on('Log.entryAdded', mine((params) => {
      const entry = params.entry as { level?: string; source?: string; text?: string } | undefined;
      if (entry?.level === 'error' && !['network', 'javascript', 'console-api'].includes(entry.source ?? '')) consoleMessages.push(`${entry.source ?? 'log'}: ${short(entry.text ?? '')}`);
    })),
    browser.on('Network.requestWillBeSent', mine((params) => {
      const request = params.request as { method: string; url: string };
      // The icon the browser asks for by itself is not a request of the page.
      const browserIcon = params.type === 'Other' && /\/favicon\.ico$/.test(withoutQuery(request.url));
      if (!/^data:|^blob:/.test(request.url) && !browserIcon) inflight.set(params.requestId as string, `${request.method} ${withoutQuery(request.url)}`);
    })),
    browser.on('Network.responseReceived', mine((params) => {
      const response = params.response as { status: number };
      const request = inflight.get(params.requestId as string);
      if (request && response.status >= 400) requestFailures.push(`${request} ${response.status}`);
    })),
    browser.on('Network.loadingFinished', mine((params) => void inflight.delete(params.requestId as string))),
    browser.on('Network.loadingFailed', mine((params) => {
      const request = inflight.get(params.requestId as string);
      inflight.delete(params.requestId as string);
      if (request && params.canceled !== true) requestFailures.push(`${request} ${typeof params.blockedReason === 'string' ? params.blockedReason : typeof params.errorText === 'string' ? params.errorText : 'failed'}`);
    })),
  ];

  const evaluate = async (expression: string): Promise<unknown> => {
    const answer = await send('Runtime.evaluate', { expression, returnByValue: true, awaitPromise: true });
    const thrown = answer.exceptionDetails as { exception?: { description?: string }; text?: string } | undefined;
    if (thrown) throw new StepError((thrown.exception?.description ?? thrown.text ?? 'script error').split('\n')[0]);
    return (answer.result as { value?: unknown } | undefined)?.value;
  };
  const budget = (step: JourneyStep) => Math.min(('timeoutMs' in step && step.timeoutMs) || DEFAULT_STEP_TIMEOUT, Math.max(0, environment.deadline - Date.now()));
  /** Polls until the expression gives a truthy value; the last value explains a timeout. */
  const until = async (expression: string, timeoutMs: number, what: string): Promise<unknown> => {
    const end = Date.now() + timeoutMs;
    for (;;) {
      if (environment.signal?.aborted) throw new StepError('cancelled');
      const value = await evaluate(expression);
      if (value) return value;
      if (Date.now() >= end) throw new StepError(`${what} within ${timeoutMs} ms`);
      await sleep(POLL_MS);
    }
  };
  /** Waits until no request of the page has been open for a short while (bounded). */
  const settle = async () => {
    const end = Date.now() + SETTLE_MAX_MS;
    let quietSince = Date.now();
    while (Date.now() < end) {
      if (inflight.size) quietSince = Date.now();
      else if (Date.now() - quietSince >= SETTLE_QUIET_MS) return;
      await sleep(50);
    }
  };
  const screenshot = async () => Buffer.from((await send('Page.captureScreenshot', { format: 'png' })).data as string, 'base64');
  const located = (selector: string) => `(function(){${FIND} return __find(${JSON.stringify(selector)})})()`;

  const perform = async (step: JourneyStep): Promise<string | null> => {
    const timeoutMs = budget(step);
    if (timeoutMs <= 0) throw new StepError('the gate ran out of time');
    if ('goto' in step) {
      const url = environment.resolveUrl(step.goto);
      const loaded = browser.once('Page.loadEventFired', session, timeoutMs);
      const navigation = await send('Page.navigate', { url }, timeoutMs);
      if (typeof navigation.errorText === 'string' && navigation.errorText) {
        loaded.catch(() => undefined);
        throw new StepError(`cannot open ${withoutQuery(url)}: ${navigation.errorText}`);
      }
      if (navigation.loaderId) await loaded.catch(() => Promise.reject(new StepError(`${withoutQuery(url)} did not finish loading within ${timeoutMs} ms`)));
      else loaded.catch(() => undefined);
      return null;
    }
    if ('click' in step) {
      const point = (await until(`(function(){${FIND} var e=__find(${JSON.stringify(step.click)});if(!__shown(e)||e.disabled)return null;e.scrollIntoView({block:'center',inline:'center'});var r=e.getBoundingClientRect();return {x:r.left+r.width/2,y:r.top+r.height/2}})()`, timeoutMs, `${step.click} was not shown and enabled`)) as { x: number; y: number };
      for (const type of ['mouseMoved', 'mousePressed', 'mouseReleased']) await send('Input.dispatchMouseEvent', { type, x: point.x, y: point.y, button: 'left', clickCount: 1 });
      return null;
    }
    if ('fill' in step) {
      const value = typeof step.value === 'string' ? step.value : environment.env[step.value.env];
      if (value === undefined) throw new StepError(`environment variable ${(step.value as { env: string }).env} is not set`);
      const kind = await until(`(function(){${FIND} var e=__find(${JSON.stringify(step.fill)});if(!__shown(e)||e.disabled||e.readOnly)return null;e.focus();if(e.tagName==='SELECT')return 'select';if(e.select)e.select();else document.execCommand('selectAll');return 'text'})()`, timeoutMs, `${step.fill} was not shown and editable`);
      if (kind === 'select') {
        const chosen = await evaluate(`(function(){var e=${located(step.fill)},v=${JSON.stringify(value)};for(var i=0;i<e.options.length;i++){var o=e.options[i];if(o.value===v||o.text.trim()===v){e.value=o.value;e.dispatchEvent(new Event('input',{bubbles:true}));e.dispatchEvent(new Event('change',{bubbles:true}));return true}}return false})()`);
        if (!chosen) throw new StepError(`${step.fill} has no such option`);
      } else if (value === '') {
        for (const type of ['keyDown', 'keyUp']) await send('Input.dispatchKeyEvent', { type, key: 'Delete', code: 'Delete', windowsVirtualKeyCode: 46 });
      } else {
        await send('Input.insertText', { text: value });
      }
      return null;
    }
    if ('expectText' in step) {
      await until(`!!document.body&&document.body.innerText.indexOf(${JSON.stringify(step.expectText)})>=0`, timeoutMs, 'the text did not appear');
      return null;
    }
    if ('expectVisible' in step) {
      await until(`(function(){${FIND} return __shown(__find(${JSON.stringify(step.expectVisible)}))})()`, timeoutMs, `${step.expectVisible} was not shown`);
      return null;
    }
    if ('expectUrl' in step) {
      const expected = JSON.stringify(step.expectUrl);
      const check = step.expectUrl.startsWith('/') ? `location.pathname===${expected}` : `location.href.indexOf(${expected})===0`;
      try {
        await until(check, timeoutMs, 'the page did not reach the address');
      } catch (error) {
        throw new StepError(`${(error as Error).message}; it is at ${withoutQuery(String(await evaluate('location.href')))}`);
      }
      return null;
    }
    return step.screenshot;
  };

  const steps: StepResult[] = [];
  const screenshots: JourneyResult['screenshots'] = [];
  let failed = false;
  try {
    await Promise.all([send('Page.enable'), send('Runtime.enable'), send('Network.enable'), send('Log.enable')]);
    for (const step of journey.steps) {
      if (failed) {
        steps.push({ step: describeStep(step), status: 'NOT_RUN', durationMs: 0, detail: null });
        continue;
      }
      const started = Date.now();
      try {
        const shot = await perform(step);
        await settle();
        if (shot) screenshots.push({ name: shot, png: await screenshot() });
        steps.push({ step: describeStep(step), status: 'PASS', durationMs: Date.now() - started, detail: null });
      } catch (error) {
        failed = true;
        steps.push({ step: describeStep(step), status: 'FAIL', durationMs: Date.now() - started, detail: short((error as Error).message) });
      }
    }
    await settle();
    screenshots.push({ name: failed ? 'failed' : 'final', png: await screenshot() });
  } finally {
    for (const off of offs) off();
    await browser.send('Target.disposeBrowserContext', { browserContextId }).catch(() => undefined);
  }

  const accepts = (patterns: string[] | undefined) => {
    const compiled = (patterns ?? []).map((pattern) => new RegExp(pattern));
    return (text: string) => compiled.some((pattern) => pattern.test(text));
  };
  const consoleAllowed = accepts(journey.allowConsole);
  const requestAllowed = accepts(journey.allowRequests);
  const consoleErrors = [...new Set(consoleMessages)].filter((text) => !consoleAllowed(text));
  const failedRequests = [...new Set(requestFailures)].filter((text) => !requestAllowed(text));
  const allowed = [...new Set([...consoleMessages.filter(consoleAllowed), ...requestFailures.filter(requestAllowed)])];
  return {
    id: journey.id,
    title: journey.title,
    status: failed || consoleErrors.length || failedRequests.length ? 'FAIL' : 'PASS',
    steps,
    consoleErrors: consoleErrors.slice(0, KEPT),
    failedRequests: failedRequests.slice(0, KEPT),
    allowed: allowed.slice(0, KEPT),
    screenshots,
  };
}
