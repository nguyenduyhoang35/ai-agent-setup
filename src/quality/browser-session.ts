import { spawn, type ChildProcess } from 'node:child_process';
import type { Readable, Writable } from 'node:stream';
import { killTree } from './execute';

/** A Chrome DevTools Protocol message from the browser. */
interface Message {
  id?: number;
  method?: string;
  params?: Record<string, unknown>;
  sessionId?: string;
  result?: Record<string, unknown>;
  error?: { message: string };
}

type Listener = (params: Record<string, unknown>, sessionId: string | undefined) => void;

const STDERR_KEPT = 4096;

/**
 * Why the browser stopped, from its stderr. A sandbox that cannot start is named, because the fix is
 * on the host: the toolkit never turns Chrome's sandbox off.
 */
export function explainExit(stderr: string): string {
  if (/No usable sandbox/i.test(stderr)) {
    return ": Chrome's sandbox cannot start on this host (unprivileged user namespaces are restricted, for example by AppArmor on Ubuntu 23.10 and later). The toolkit does not run Chrome without its sandbox; allow user namespaces for the browser, or run this gate where it can start";
  }
  const last = stderr.split('\n').map((line) => line.trim()).filter(Boolean).pop();
  return last ? `: ${last.slice(0, 300)}` : '';
}

/**
 * Headless Chrome driven over `--remote-debugging-pipe` (file descriptors 3 and 4, messages separated
 * by NUL): no port is opened and no WebSocket client is needed. One browser per gate run, with a
 * throwaway profile.
 */
export class BrowserSession {
  private nextId = 1;
  private readonly pending = new Map<number, { resolve: (value: Record<string, unknown>) => void; reject: (error: Error) => void }>();
  private readonly listeners = new Map<string, Listener[]>();
  private buffer = '';
  private exited: string | null = null;
  private gone = false;
  private readonly exit: Promise<void>;
  /** The end of what the browser wrote to stderr, to say why it stopped. */
  private stderr = '';

  private constructor(private readonly child: ChildProcess) {
    this.exit = new Promise((resolve) => child.once('exit', () => resolve()));
    const input = child.stdio[4] as Readable;
    const errors = child.stdio[2];
    input.setEncoding('utf8');
    input.on('data', (chunk: string) => this.receive(chunk));
    // A browser that dies resets its pipes; that is reported as its exit, never thrown.
    for (const stream of [errors, child.stdio[3], input]) stream?.on('error', () => undefined);
    errors?.setEncoding('utf8');
    errors?.on('data', (chunk: string) => (this.stderr = (this.stderr + chunk).slice(-STDERR_KEPT)));
    child.on('error', (error) => this.stop(`the browser could not start (${error.message})`));
    child.on('exit', (code, signal) => {
      this.gone = true;
      const finish = () => this.stop(`the browser exited (${signal ?? `code ${code}`})${explainExit(this.stderr)}`);
      if (!errors || errors.readableEnded) return finish();
      // Its last words may still be in the pipe; wait for them briefly.
      const timer = setTimeout(finish, 200).unref();
      errors.once('end', () => (clearTimeout(timer), finish()));
    });
  }

  private stop(reason: string) {
    this.gone = true;
    this.exited ??= reason;
    for (const waiting of this.pending.values()) waiting.reject(new Error(this.exited));
    this.pending.clear();
  }

  static launch(browser: string, profileDir: string): BrowserSession {
    const flags = ['--headless=new', '--remote-debugging-pipe', `--user-data-dir=${profileDir}`, '--no-first-run', '--no-default-browser-check', '--disable-gpu', '--disable-extensions', '--disable-background-networking', '--disable-sync', '--mute-audio', '--hide-scrollbars', 'about:blank'];
    const child = spawn(browser, flags, { stdio: ['ignore', 'ignore', 'pipe', 'pipe', 'pipe'], detached: process.platform !== 'win32' });
    return new BrowserSession(child);
  }

  private receive(chunk: string) {
    this.buffer += chunk;
    let end = this.buffer.indexOf('\0');
    while (end >= 0) {
      const raw = this.buffer.slice(0, end);
      this.buffer = this.buffer.slice(end + 1);
      end = this.buffer.indexOf('\0');
      let message: Message;
      try {
        message = JSON.parse(raw) as Message;
      } catch {
        continue;
      }
      if (message.id !== undefined) {
        const waiting = this.pending.get(message.id);
        this.pending.delete(message.id);
        if (message.error) waiting?.reject(new Error(message.error.message));
        else waiting?.resolve(message.result ?? {});
      } else if (message.method) {
        for (const listener of this.listeners.get(message.method) ?? []) listener(message.params ?? {}, message.sessionId);
      }
    }
  }

  send(method: string, params: Record<string, unknown> = {}, sessionId?: string, timeoutMs = 30_000): Promise<Record<string, unknown>> {
    if (this.gone) return Promise.reject(new Error(this.exited ?? 'the browser exited'));
    const id = this.nextId++;
    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => {
        this.pending.delete(id);
        reject(new Error(`${method} got no answer within ${timeoutMs} ms`));
      }, timeoutMs);
      this.pending.set(id, {
        resolve: (value) => (clearTimeout(timer), resolve(value)),
        reject: (error) => (clearTimeout(timer), reject(error)),
      });
      (this.child.stdio[3] as Writable).write(`${JSON.stringify({ id, method, params, ...(sessionId ? { sessionId } : {}) })}\0`);
    });
  }

  on(method: string, listener: Listener): () => void {
    const list = this.listeners.get(method) ?? [];
    list.push(listener);
    this.listeners.set(method, list);
    return () => this.listeners.set(method, (this.listeners.get(method) ?? []).filter((item) => item !== listener));
  }

  /** Waits for one event of a session; rejects after the timeout. */
  once(method: string, sessionId: string, timeoutMs: number): Promise<Record<string, unknown>> {
    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => (off(), reject(new Error(`no ${method} within ${timeoutMs} ms`))), timeoutMs);
      const off = this.on(method, (params, from) => {
        if (from !== sessionId) return;
        clearTimeout(timer);
        off();
        resolve(params);
      });
    });
  }

  /** A new page with its own session. */
  async newPage(): Promise<string> {
    const { targetId } = await this.send('Target.createTarget', { url: 'about:blank' });
    const { sessionId } = await this.send('Target.attachToTarget', { targetId, flatten: true });
    return sessionId as string;
  }

  /** True once the browser process has exited. */
  get closed(): boolean {
    return this.gone;
  }

  /** Closes the browser and waits until its process has exited, so its profile can be removed. */
  async close(): Promise<void> {
    const exited = (ms: number) => Promise.race([this.exit.then(() => true), new Promise<boolean>((resolve) => setTimeout(() => resolve(false), ms).unref())]);
    if (this.gone) return;
    await this.send('Browser.close', {}, undefined, 5_000).catch(() => undefined);
    if (await exited(5_000)) return;
    if (this.child.pid !== undefined) killTree(this.child.pid, 'SIGKILL');
    await exited(2_000);
  }
}
