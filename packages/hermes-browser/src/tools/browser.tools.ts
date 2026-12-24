import { existsSync, mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import type { BrowserManager, ManagedBrowserSession } from '../session/browser.manager.js';
import { BrowserUrlPolicy } from '../security/url-policy.js';
import {
  BrowserCdpInputSchema,
  BrowserDialogInputSchema,
  BrowserExecInputSchema,
  type BrowserActionStep,
  type BrowserExecResult,
  type BrowserVaultAdapter,
} from '../types.js';

const MAX_OUTPUT_CHARS = 12_000;

export interface BrowserToolDefinition {
  name: string;
  description: string;
  parameters: Record<string, unknown>;
}

/**
 * Parses safe, single-statement Hermes-style browser helper calls
 * (new_tab, goto_url, wait_for_load, page_info, js, fill_input, click_selector,
 * click_at_xy, capture_screenshot, cdp, ensure_real_tab, print) WITHOUT executing
 * arbitrary Python or Node host code.
 */
export function parseConstrainedBrowserCode(code: string): {
  steps: BrowserActionStep[];
  stepLabel?: string;
} {
  const lines = code.split(/\r?\n/);
  const steps: BrowserActionStep[] = [];
  let stepLabel: string | undefined;

  for (let i = 0; i < lines.length; i++) {
    const line = lines[i]!.trim();
    if (!line) continue;
    if (line.startsWith('#')) {
      if (!stepLabel) {
        const label = line.replace(/^#+\s*/, '').trim();
        if (label) stepLabel = label.slice(0, 140);
      }
      continue;
    }

    const callMatch = line.match(/^([a-zA-Z_][a-zA-Z0-9_]*)\s*\(([^;]*)\)\s*;?$/);
    if (!callMatch) {
      throw new Error(
        `Unsupported statement on line ${i + 1}: "${line.slice(0, 80)}". Only Hermes browser helpers (new_tab, goto_url, wait_for_load, page_info, js, fill_input, click_selector, click_at_xy, capture_screenshot, ensure_real_tab, cdp, print) are permitted in restricted mode.`,
      );
    }

    const fn = callMatch[1]!;
    const rawArgs = callMatch[2]!.trim();
    const ALLOWED_HELPERS = new Set([
      'print',
      'new_tab',
      'goto_url',
      'wait_for_load',
      'page_info',
      'ensure_real_tab',
      'js',
      'fill_input',
      'click_selector',
      'click_at_xy',
      'capture_screenshot',
      'cdp',
    ]);
    if (!ALLOWED_HELPERS.has(fn)) {
      throw new Error(
        `Unsupported statement/helper "${fn}" on line ${i + 1}. Only safe Hermes browser helpers are permitted.`,
      );
    }

    if (fn === 'print') {
      const inner = rawArgs.replace(/^["']|["']$/g, '');
      // Support print(js("...")) or print(page_info()) convenience pattern
      if (/^(?:js|page_info|capture_screenshot)\s*\(/.test(rawArgs)) {
        const nested = parseConstrainedBrowserCode(rawArgs);
        steps.push(...nested.steps);
        continue;
      }
      steps.push({ type: 'print', message: inner });
      continue;
    }

    if (fn === 'new_tab' || fn === 'goto_url') {
      const arg = unquoteStringLiteral(rawArgs);
      if (!arg) throw new Error(`${fn}() requires a URL string literal.`);
      steps.push({ type: fn, url: arg });
      continue;
    }

    if (fn === 'wait_for_load') {
      const timeoutMs = rawArgs ? Number.parseInt(rawArgs, 10) : undefined;
      steps.push({
        type: 'wait_for_load',
        ...(timeoutMs && Number.isFinite(timeoutMs) ? { timeoutMs } : {}),
      });
      continue;
    }

    if (fn === 'page_info') {
      steps.push({ type: 'page_info' });
      continue;
    }

    if (fn === 'ensure_real_tab') {
      steps.push({ type: 'ensure_real_tab' });
      continue;
    }

    if (fn === 'js') {
      const expr = unquoteStringLiteral(rawArgs);
      if (!expr) throw new Error('js() requires a JS expression string literal.');
      steps.push({ type: 'js', expression: expr });
      continue;
    }

    if (fn === 'fill_input') {
      const parts = splitTopLevelArgs(rawArgs);
      if (parts.length !== 2) throw new Error('fill_input(selector, text) requires 2 arguments.');
      const selector = unquoteStringLiteral(parts[0]!);
      const text = unquoteStringLiteral(parts[1]!) ?? '';
      if (!selector) throw new Error('fill_input selector must be a string literal.');
      steps.push({ type: 'fill_input', selector, text });
      continue;
    }

    if (fn === 'click_selector') {
      const selector = unquoteStringLiteral(rawArgs);
      if (!selector) throw new Error('click_selector() requires a selector string literal.');
      steps.push({ type: 'click_selector', selector });
      continue;
    }

    if (fn === 'click_at_xy') {
      const parts = splitTopLevelArgs(rawArgs);
      if (parts.length !== 2) throw new Error('click_at_xy(x, y) requires 2 numeric arguments.');
      const x = Number.parseFloat(parts[0]!);
      const y = Number.parseFloat(parts[1]!);
      if (!Number.isFinite(x) || !Number.isFinite(y)) {
        throw new Error('click_at_xy(x, y) coordinates must be finite numbers.');
      }
      steps.push({ type: 'click_at_xy', x, y });
      continue;
    }

    if (fn === 'capture_screenshot') {
      const label = rawArgs ? (unquoteStringLiteral(rawArgs) ?? undefined) : undefined;
      steps.push({ type: 'capture_screenshot', ...(label ? { label } : {}) });
      continue;
    }

    if (fn === 'cdp') {
      const parts = splitTopLevelArgs(rawArgs);
      const method = parts[0] ? unquoteStringLiteral(parts[0]) : null;
      if (!method) throw new Error('cdp(method, paramsJson?) requires a method string literal.');
      let cdpParams: Record<string, unknown> | undefined;
      if (parts[1]) {
        cdpParams = JSON.parse(parts[1]) as Record<string, unknown>;
      }
      steps.push({ type: 'cdp', method, ...(cdpParams ? { params: cdpParams } : {}) });
      continue;
    }

    throw new Error(`Unknown browser helper "${fn}".`);
  }

  return { steps, stepLabel };
}

function unquoteStringLiteral(raw: string): string | null {
  const s = raw.trim();
  if (s.length < 2) return null;
  const q = s[0];
  if ((q === '"' || q === "'" || q === '`') && s[s.length - 1] === q) {
    return s.slice(1, -1).replace(/\\(["'`\\])/g, '$1');
  }
  return null;
}

function splitTopLevelArgs(raw: string): string[] {
  const args: string[] = [];
  let current = '';
  let quote: string | null = null;
  let depth = 0;

  for (let i = 0; i < raw.length; i++) {
    const ch = raw[i]!;
    if (quote) {
      current += ch;
      if (ch === '\\' && i + 1 < raw.length) {
        current += raw[++i]!;
        continue;
      }
      if (ch === quote) quote = null;
      continue;
    }
    if (ch === '"' || ch === "'" || ch === '`') {
      quote = ch;
      current += ch;
      continue;
    }
    if (ch === '{' || ch === '[' || ch === '(') {
      depth++;
      current += ch;
      continue;
    }
    if (ch === '}' || ch === ']' || ch === ')') {
      depth = Math.max(0, depth - 1);
      current += ch;
      continue;
    }
    if (ch === ',' && depth === 0) {
      args.push(current.trim());
      current = '';
      continue;
    }
    current += ch;
  }
  if (current.trim()) args.push(current.trim());
  return args;
}

export class HermesBrowserToolset {
  constructor(
    private readonly manager: BrowserManager,
    private readonly settings: {
      enabled: boolean;
      allowRealProfileRoute?: boolean;
      pageTimeoutMs: number;
      execTimeoutS: number;
    },
    private readonly vault?: BrowserVaultAdapter,
  ) {}

  getToolSchemas(options?: { ownerId?: string }): BrowserToolDefinition[] {
    if (!this.settings.enabled || !this.manager.checkHealth().healthy) {
      return [];
    }

    const browserExecProps: Record<string, unknown> = {
      code: {
        type: 'string',
        description:
          'Constrained helper commands (one per line, starting with a # label), e.g.:\n# Navigate and inspect product page\nnew_tab("https://www.amazon.in/dp/B09XS7JWHH")\nwait_for_load()\npage_info()',
      },
      actions: {
        type: 'array',
        description: 'Structured browser action plan alternative to helper code.',
      },
      session: {
        type: 'string',
        description: 'Optional named session key (isolates cookies, tabs, workspace).',
      },
      timeout_s: {
        type: 'number',
        description: 'Execution timeout in seconds (5..1800).',
      },
    };

    if (this.settings.allowRealProfileRoute) {
      browserExecProps.local = {
        type: 'boolean',
        description: 'Opt-in route for local profile when explicitly permitted by user.',
      };
    }

    const tools: BrowserToolDefinition[] = [
      {
        name: 'browser_exec',
        description:
          'Drive an isolated headless Chromium session over CDP (navigate, inspect, evaluate JS, fill inputs, click, take screenshots). Session tabs & cookies persist across calls per named session.',
        parameters: {
          type: 'object',
          properties: browserExecProps,
        },
      },
    ];

    const hasLiveSession = options?.ownerId
      ? this.manager.listSessionsForOwner(options.ownerId).length > 0
      : false;

    if (hasLiveSession) {
      tools.push(
        {
          name: 'browser_cdp',
          description:
            'Send a validated raw Chrome DevTools Protocol (CDP) command against an active browser session.',
          parameters: {
            type: 'object',
            properties: {
              method: { type: 'string' },
              params: { type: 'object' },
              frame_id: { type: 'string' },
              session: { type: 'string' },
            },
            required: ['method'],
          },
        },
        {
          name: 'browser_dialog',
          description:
            'Accept or dismiss a blocking JavaScript alert/confirm/prompt/beforeunload dialog.',
          parameters: {
            type: 'object',
            properties: {
              action: { type: 'string', enum: ['accept', 'dismiss'] },
              prompt_text: { type: 'string' },
              dialog_id: { type: 'string' },
              session: { type: 'string' },
            },
            required: ['action'],
          },
        },
      );
    }

    if (this.vault?.enabled && hasLiveSession) {
      tools.push({
        name: 'browser_vault',
        description:
          'List opaque credential handles or server-side autofill into the matching origin page without exposing secrets.',
        parameters: {
          type: 'object',
          properties: {
            action: { type: 'string', enum: ['list', 'fill'] },
            handle: { type: 'string' },
            session: { type: 'string' },
          },
          required: ['action'],
        },
      });
    }

    return tools;
  }

  async executeBrowserExec(params: {
    ownerId: string;
    input: unknown;
    allowedOrigins?: string[];
  }): Promise<BrowserExecResult> {
    const parsed = BrowserExecInputSchema.safeParse(params.input);
    if (!parsed.success) {
      return {
        success: false,
        sessionKey: `${params.ownerId}::default`,
        sessionName: 'default',
        workspaceDir: '',
        output: '',
        screenshotPaths: [],
        error: `Invalid browser_exec input: ${parsed.error.issues.map((i) => i.message).join('; ')}`,
        code: 'INVALID_ARGS',
      };
    }

    const input = parsed.data;
    const sessionName = input.session ?? 'default';
    const sessionKey = this.manager.buildSessionKey(params.ownerId, sessionName);

    let steps: BrowserActionStep[] = input.actions ? [...input.actions] : [];
    let stepLabel = input.step_label;

    if (input.code && steps.length === 0) {
      try {
        const parsedCode = parseConstrainedBrowserCode(input.code);
        steps = parsedCode.steps;
        if (!stepLabel && parsedCode.stepLabel) {
          stepLabel = parsedCode.stepLabel;
        }
      } catch (err) {
        return {
          success: false,
          sessionKey,
          sessionName,
          workspaceDir: '',
          output: '',
          screenshotPaths: [],
          error: err instanceof Error ? err.message : String(err),
          code: 'UNSAFE_CODE_REJECTED',
        };
      }
    }

    if (steps.length === 0) {
      return {
        success: false,
        sessionKey,
        sessionName,
        workspaceDir: '',
        output: '',
        screenshotPaths: [],
        error: 'browser_exec requires either non-empty "actions" or helper "code".',
        code: 'MISSING_ACTIONS',
      };
    }

    const session = await this.manager.getOrCreateSession({
      ownerId: params.ownerId,
      sessionName,
      urlPolicyOverrides: params.allowedOrigins
        ? { allowedOrigins: params.allowedOrigins }
        : undefined,
      usePersistentProfile: Boolean(input.local && this.settings.allowRealProfileRoute),
    });

    const timeoutMs = Math.min((input.timeout_s ?? this.settings.execTimeoutS) * 1000, 1_800_000);

    return this.manager.withSessionLock(session.info.sessionKey, async () => {
      const deadline = Date.now() + timeoutMs;
      const outputs: string[] = [];
      const screenshotPaths: string[] = [];

      const runSteps = async (): Promise<void> => {
        for (const step of steps) {
          if (Date.now() > deadline) {
            throw new Error(`browser_exec timed out after ${timeoutMs}ms`);
          }
          await this.executeStep(session, step, outputs, screenshotPaths);
        }
      };

      try {
        await runSteps();
        session.info.lastActiveAt = new Date().toISOString();
        const combined = session.redactor.redactText(outputs.join('\n')).slice(0, MAX_OUTPUT_CHARS);
        let pageTitle = '';
        let currentUrl = '';
        try {
          if (
            !session.page.isClosed() &&
            session.supervisor.snapshot(session.page).pendingDialogs.length === 0
          ) {
            currentUrl = session.redactor.redactUrl(session.page.url());
            pageTitle = session.redactor.redactText(
              await Promise.race([
                session.page.title(),
                new Promise<string>((resolveTimeout) => setTimeout(() => resolveTimeout(''), 1500)),
              ]),
            );
          }
        } catch {
          // ignore read error if dialog blocks page
        }

        return {
          success: true,
          sessionKey: session.info.sessionKey,
          sessionName: session.info.sessionName,
          workspaceDir: session.info.workspaceDir,
          ...(stepLabel ? { stepLabel } : {}),
          output: combined,
          currentUrl,
          pageTitle,
          screenshotPaths,
          supervisor: session.supervisor.snapshot(session.page),
        };
      } catch (error) {
        const errMsg = session.redactor.redactText(
          error instanceof Error ? error.message : String(error),
        );
        return {
          success: false,
          sessionKey: session.info.sessionKey,
          sessionName: session.info.sessionName,
          workspaceDir: session.info.workspaceDir,
          ...(stepLabel ? { stepLabel } : {}),
          output: session.redactor.redactText(outputs.join('\n')).slice(0, MAX_OUTPUT_CHARS),
          screenshotPaths,
          supervisor: session.supervisor.snapshot(session.page),
          error: errMsg.slice(0, 4000),
          code: 'EXEC_FAILED',
        };
      }
    });
  }

  private async executeStep(
    session: ManagedBrowserSession,
    step: BrowserActionStep,
    outputs: string[],
    screenshotPaths: string[],
  ): Promise<void> {
    const pageTimeout = this.settings.pageTimeoutMs;

    switch (step.type) {
      case 'new_tab':
      case 'goto_url':
      case 'navigate': {
        const verdict = await BrowserUrlPolicy.evaluateWithDns(step.url, session.urlPolicy);
        if (!verdict.allowed) {
          throw new Error(verdict.reason ?? `Blocked navigation URL: ${step.url}`);
        }
        session.info.state = 'NAVIGATING';
        const targetUrl = verdict.normalizedUrl!;
        if (
          step.type === 'new_tab' &&
          session.page.url() !== 'about:blank' &&
          session.createdTargets.size > 0
        ) {
          const nextPage = await session.context.newPage();
          session.page = nextPage;
        }
        session.createdTargets.add(targetUrl);
        await session.page.goto(targetUrl, {
          waitUntil: 'domcontentloaded',
          timeout: pageTimeout,
        });
        const landed = session.page.url();
        const redirectVerdict = await BrowserUrlPolicy.evaluateWithDns(landed, session.urlPolicy);
        if (!redirectVerdict.allowed) {
          await session.page.goto('about:blank').catch(() => {});
          throw new Error(redirectVerdict.reason ?? `Blocked redirect destination: ${landed}`);
        }
        session.info.state = 'READY';
        outputs.push(`Navigated to ${session.redactor.redactUrl(landed)}`);
        return;
      }

      case 'wait_for_load': {
        await session.page.waitForLoadState('domcontentloaded', {
          timeout: step.timeoutMs ?? pageTimeout,
        });
        outputs.push('Page load state satisfied');
        return;
      }

      case 'ensure_real_tab': {
        if (session.page.isClosed()) {
          session.page = await session.context.newPage();
        }
        outputs.push(`Active tab URL: ${session.redactor.redactUrl(session.page.url())}`);
        return;
      }

      case 'page_info': {
        const summary = await session.page.evaluate(() => {
          const links = Array.from(document.querySelectorAll('a[href]'))
            .slice(0, 15)
            .map((a) => ({
              text: (a.textContent ?? '').trim().slice(0, 80),
              href: (a as HTMLAnchorElement).href,
            }));
          const inputs = Array.from(document.querySelectorAll('input, textarea, select'))
            .slice(0, 15)
            .map((el) => ({
              tag: el.tagName.toLowerCase(),
              id: el.id || undefined,
              name: el.getAttribute('name') || undefined,
              type: el.getAttribute('type') || undefined,
            }));
          return {
            url: window.location.href,
            title: document.title,
            textPreview: (document.body?.innerText ?? '').slice(0, 2000),
            links,
            inputs,
          };
        });
        outputs.push(JSON.stringify(session.redactor.redactCdpValue(summary)));
        return;
      }

      case 'js': {
        for (const lit of BrowserUrlPolicy.extractHttpUrlLiterals(step.expression)) {
          const verdict = await BrowserUrlPolicy.evaluateWithDns(lit, session.urlPolicy);
          if (!verdict.allowed) {
            throw new Error(`Blocked URL literal in js(): ${verdict.reason}`);
          }
        }
        session.info.state = 'EXTRACTING';
        const res = await session.page.evaluate((code) => {
          // Executed exclusively inside the remote/isolated Chromium browser page context
          return (0, eval)(code) as unknown;
        }, step.expression);
        session.info.state = 'READY';
        const safe = session.redactor.redactCdpValue(res);
        outputs.push(typeof safe === 'string' ? safe : JSON.stringify(safe));
        return;
      }

      case 'fill_input': {
        await session.page.locator(step.selector).first().fill(step.text, { timeout: pageTimeout });
        outputs.push(`Filled input "${step.selector}"`);
        return;
      }

      case 'click_selector': {
        let onDialog: (() => void) | null = null;
        const dialogOpened = new Promise<'dialog'>((resolveDlg) => {
          onDialog = () => resolveDlg('dialog');
          session.page.once('dialog', onDialog);
        });
        const clickPromise = session.page
          .locator(step.selector)
          .first()
          .click({ timeout: pageTimeout, noWaitAfter: true })
          .then(() => 'clicked' as const);
        // Prevent late unhandled rejection if dialogOpened resolves first under must_respond policy
        clickPromise.catch(() => undefined);

        const outcome = await Promise.race([clickPromise, dialogOpened]);
        if (onDialog) {
          session.page.off('dialog', onDialog);
        }
        outputs.push(
          outcome === 'dialog'
            ? `Clicked "${step.selector}" (native JS dialog opened)`
            : `Clicked "${step.selector}"`,
        );
        return;
      }

      case 'click_at_xy': {
        await session.page.mouse.click(step.x, step.y);
        outputs.push(`Clicked coordinates (${step.x}, ${step.y})`);
        return;
      }

      case 'capture_screenshot': {
        if (!existsSync(session.info.workspaceDir)) {
          mkdirSync(session.info.workspaceDir, { recursive: true, mode: 0o700 });
        }
        const safeLabel = (step.label ?? 'shot').replace(/[^A-Za-z0-9._-]/g, '_').slice(0, 40);
        const filePath = join(session.info.workspaceDir, `${safeLabel}-${Date.now()}.png`);
        const buf = await session.page.screenshot({ fullPage: false, type: 'png' });
        writeFileSync(filePath, buf, { mode: 0o600 });
        screenshotPaths.push(filePath);
        outputs.push(`Screenshot saved: ${filePath}`);
        return;
      }

      case 'cdp': {
        const res = await session.supervisor.sendCdpCommand({
          method: step.method,
          cdpParams: step.params,
          page: session.page,
        });
        if (!res.ok) {
          throw new Error(res.error ?? `CDP call ${step.method} failed`);
        }
        outputs.push(JSON.stringify(res.result));
        return;
      }

      case 'print': {
        outputs.push(step.message);
        return;
      }
    }
  }

  async executeBrowserCdp(params: { ownerId: string; input: unknown }) {
    const parsed = BrowserCdpInputSchema.safeParse(params.input);
    if (!parsed.success) {
      return { success: false, error: parsed.error.issues.map((i) => i.message).join('; ') };
    }
    const session = this.manager.getSessionForOwner(
      params.ownerId,
      parsed.data.session ?? 'default',
    );
    if (!session) {
      return { success: false, error: 'No active browser session found for this session name.' };
    }
    const res = await session.supervisor.sendCdpCommand({
      method: parsed.data.method,
      cdpParams: parsed.data.params,
      page: session.page,
      frameId: parsed.data.frame_id,
    });
    return { success: res.ok, ...(res.ok ? { result: res.result } : { error: res.error }) };
  }

  async executeBrowserDialog(params: { ownerId: string; input: unknown }) {
    const parsed = BrowserDialogInputSchema.safeParse(params.input);
    if (!parsed.success) {
      return { success: false, error: parsed.error.issues.map((i) => i.message).join('; ') };
    }
    const session = this.manager.getSessionForOwner(
      params.ownerId,
      parsed.data.session ?? 'default',
    );
    if (!session) {
      return { success: false, error: 'No active browser session found for this session name.' };
    }
    const res = await session.supervisor.respondToDialog({
      action: parsed.data.action,
      promptText: parsed.data.prompt_text,
      dialogId: parsed.data.dialog_id,
    });
    return { success: res.ok, ...(res.ok ? { dialog: res.dialog } : { error: res.error }) };
  }

  async executeBrowserVault(params: {
    ownerId: string;
    action: 'list' | 'fill';
    handle?: string;
    session?: string;
  }) {
    if (!this.vault || !this.vault.enabled) {
      return {
        success: false,
        error: 'Browser credential vault autofill is disabled.',
      };
    }

    const sessionName = params.session ?? 'default';
    const sessionKey = this.manager.buildSessionKey(params.ownerId, sessionName);
    const readOrigin = (pageUrl: string): string => {
      try {
        const origin = new URL(pageUrl).origin;
        return origin && origin !== 'null' ? origin : '';
      } catch {
        return '';
      }
    };

    return this.manager.withSessionLock(sessionKey, async () => {
      const active = this.manager.getSessionForOwner(params.ownerId, sessionName);
      const currentOrigin = active && !active.page.isClosed() ? readOrigin(active.page.url()) : '';

      if (params.action === 'list') {
        const items = await this.vault!.listItems(params.ownerId, currentOrigin || undefined);
        return { success: true, items };
      }

      if (!active || !currentOrigin) {
        return { success: false, error: 'No active browser page open for vault fill.' };
      }
      if (!params.handle) {
        return { success: false, error: 'Vault handle is required for fill.' };
      }

      const resolved = await this.vault!.resolveForFill({
        ownerId: params.ownerId,
        handle: params.handle,
        currentOrigin,
      });
      if (!resolved.allowed || !resolved.fields) {
        return {
          success: false,
          error: resolved.reason ?? 'Vault fill refused for current page origin.',
        };
      }

      for (const secret of resolved.secretValuesToRedact ?? []) {
        active.redactor.registerSecret(secret);
      }

      const filledFields: string[] = [];
      for (const [selector, value] of Object.entries(resolved.fields)) {
        if (active.page.isClosed()) {
          return { success: false, error: 'Browser page closed during vault fill.', filledFields };
        }
        if (readOrigin(active.page.url()) !== resolved.origin) {
          return {
            success: false,
            error: 'Page origin changed during vault fill; remaining fields were not filled.',
            filledFields,
          };
        }
        await active.page.locator(selector).first().fill(value);
        filledFields.push(selector);
      }

      return {
        success: true,
        kind: resolved.kind,
        origin: resolved.origin,
        filledFields,
      };
    });
  }
}
