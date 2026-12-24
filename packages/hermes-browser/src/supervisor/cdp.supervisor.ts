import type { BrowserContext, CDPSession, Dialog, Frame, Page } from 'playwright-core';
import { BrowserRedactor } from '../security/redaction.js';
import { BrowserUrlPolicy, type UrlPolicyContext } from '../security/url-policy.js';
import type {
  ConsoleErrorRecord,
  DialogPolicy,
  DialogRecordInfo,
  FrameNodeInfo,
  PendingDialogInfo,
  SupervisorSnapshot,
} from '../types.js';

const MAX_RECENT_DIALOGS = 50;
const MAX_CONSOLE_ERRORS = 50;

const ALWAYS_BINARY_METHODS = new Map<string, Set<string>>([
  ['Page.captureScreenshot', new Set(['data'])],
  ['Page.printToPDF', new Set(['data'])],
  ['HeadlessExperimental.beginFrame', new Set(['screenshotData'])],
  ['Network.streamResourceContent', new Set(['bufferedData'])],
]);

interface PendingDialogHandle {
  info: PendingDialogInfo;
  playwrightDialog?: Dialog;
  timer?: ReturnType<typeof setTimeout>;
  resolveWait?: () => void;
}

export class CdpSupervisor {
  private cdpSession: CDPSession | null = null;
  private readonly childSessions = new Map<string, CDPSession>();
  private readonly pendingDialogs = new Map<string, PendingDialogHandle>();
  private readonly recentDialogs: DialogRecordInfo[] = [];
  private readonly consoleErrors: ConsoleErrorRecord[] = [];
  private readonly redactor = new BrowserRedactor();
  private active = false;
  private dialogSeq = 0;

  constructor(
    public readonly taskId: string,
    public readonly cdpUrl: string,
    private readonly policy: {
      dialogPolicy: DialogPolicy;
      dialogSafetyTimeoutS: number;
      urlPolicy: UrlPolicyContext;
    },
  ) {}

  async attach(context: BrowserContext, page: Page): Promise<void> {
    this.detachListenersOnly();
    const session = await context.newCDPSession(page);
    this.cdpSession = session;
    this.active = true;

    try {
      await session.send('Page.enable');
      await session.send('Runtime.enable');
      await session.send('Target.setAutoAttach', {
        autoAttach: true,
        waitForDebuggerOnStart: false,
        flatten: true,
      });
    } catch {
      // Some minimal remote CDP proxies restrict optional domains; core Playwright page hooks still attach
    }

    session.on(
      'Runtime.consoleAPICalled',
      (ev: { type?: string; args?: Array<{ value?: unknown }> }) => {
        if (ev.type === 'error' || ev.type === 'assert') {
          const text = (ev.args ?? [])
            .map((a) => (a.value !== undefined ? String(a.value) : ''))
            .filter(Boolean)
            .join(' ');
          this.pushConsoleError('console', text || 'Console error');
        }
      },
    );

    session.on(
      'Runtime.exceptionThrown',
      (ev: { exceptionDetails?: { text?: string; exception?: { description?: string } } }) => {
        const text =
          ev.exceptionDetails?.exception?.description ||
          ev.exceptionDetails?.text ||
          'Uncaught runtime exception';
        this.pushConsoleError('exception', text);
      },
    );

    session.on(
      'Target.attachedToTarget',
      async (ev: { sessionId?: string; targetInfo?: { targetId?: string; type?: string } }) => {
        if (ev.sessionId && (ev.targetInfo?.type === 'iframe' || ev.targetInfo?.type === 'page')) {
          try {
            await session.send('Runtime.enable');
          } catch {
            // best-effort for OOPIFs
          }
        }
      },
    );

    page.on('dialog', (dialog) => {
      void this.onPlaywrightDialog(dialog);
    });
  }

  private pushConsoleError(source: string, rawText: string): void {
    this.consoleErrors.push({
      timestamp: new Date().toISOString(),
      source,
      text: this.redactor.redactText(rawText).slice(0, 600),
    });
    if (this.consoleErrors.length > MAX_CONSOLE_ERRORS) {
      this.consoleErrors.shift();
    }
  }

  private async onPlaywrightDialog(dialog: Dialog): Promise<void> {
    const id = `dlg-${++this.dialogSeq}`;
    const info: PendingDialogInfo = {
      id,
      type: dialog.type() as PendingDialogInfo['type'],
      message: this.redactor.redactText(dialog.message()).slice(0, 500),
      defaultPrompt: this.redactor.redactText(dialog.defaultValue()).slice(0, 500),
      sessionId: this.taskId,
      openedAt: new Date().toISOString(),
    };

    if (this.policy.dialogPolicy === 'auto_dismiss') {
      await dialog.dismiss().catch(() => {});
      this.recordResolved(info, 'dismissed');
      return;
    }

    if (this.policy.dialogPolicy === 'auto_accept') {
      await dialog.accept(dialog.defaultValue() || undefined).catch(() => {});
      this.recordResolved(info, 'accepted', dialog.defaultValue());
      return;
    }

    // must_respond policy: hold open until agent responds or safety timeout elapses
    const handle: PendingDialogHandle = {
      info,
      playwrightDialog: dialog,
    };
    const safetyMs = Math.max(1000, this.policy.dialogSafetyTimeoutS * 1000);
    handle.timer = setTimeout(() => {
      if (this.pendingDialogs.has(id)) {
        this.pendingDialogs.delete(id);
        void dialog.dismiss().catch(() => {});
        this.recordResolved(info, 'auto_timeout');
      }
    }, safetyMs);

    this.pendingDialogs.set(id, handle);
  }

  private recordResolved(
    info: PendingDialogInfo,
    resolution: DialogRecordInfo['resolution'],
    promptText?: string,
  ): void {
    this.recentDialogs.push({
      ...info,
      resolution,
      ...(promptText !== undefined ? { promptText: this.redactor.redactText(promptText) } : {}),
      resolvedAt: new Date().toISOString(),
    });
    if (this.recentDialogs.length > MAX_RECENT_DIALOGS) {
      this.recentDialogs.shift();
    }
  }

  async respondToDialog(params: {
    action: 'accept' | 'dismiss';
    promptText?: string;
    dialogId?: string;
  }): Promise<{ ok: boolean; dialog?: DialogRecordInfo; error?: string }> {
    if (!this.active) {
      return { ok: false, error: 'CDP supervisor is not active.' };
    }
    const pending = Array.from(this.pendingDialogs.values());
    if (pending.length === 0) {
      return { ok: false, error: 'No JavaScript dialog is currently open.' };
    }

    let handle: PendingDialogHandle | undefined;
    if (params.dialogId) {
      handle = this.pendingDialogs.get(params.dialogId);
      if (!handle) {
        return {
          ok: false,
          error: `Dialog ID "${params.dialogId}" not found. Pending: ${pending.map((p) => p.info.id).join(', ')}`,
        };
      }
    } else if (pending.length > 1) {
      return {
        ok: false,
        error: `${pending.length} pending dialogs open; specify dialog_id from [${pending.map((p) => p.info.id).join(', ')}].`,
      };
    } else {
      handle = pending[0];
    }

    if (!handle) {
      return { ok: false, error: 'Pending dialog handle missing.' };
    }

    const safetyMs = Math.max(1000, this.policy.dialogSafetyTimeoutS * 1000);
    if (handle.timer) clearTimeout(handle.timer);
    this.pendingDialogs.delete(handle.info.id);

    try {
      if (handle.playwrightDialog) {
        if (params.action === 'accept') {
          await handle.playwrightDialog.accept(params.promptText);
        } else {
          await handle.playwrightDialog.dismiss();
        }
      } else if (this.cdpSession) {
        await this.cdpSession.send('Page.handleJavaScriptDialog', {
          accept: params.action === 'accept',
          ...(params.promptText !== undefined ? { promptText: params.promptText } : {}),
        });
      }

      const resolved: DialogRecordInfo = {
        ...handle.info,
        resolution: params.action === 'accept' ? 'accepted' : 'dismissed',
        ...(params.promptText !== undefined
          ? { promptText: this.redactor.redactText(params.promptText) }
          : {}),
        resolvedAt: new Date().toISOString(),
      };
      this.recentDialogs.push(resolved);
      if (this.recentDialogs.length > MAX_RECENT_DIALOGS) {
        this.recentDialogs.shift();
      }
      return { ok: true, dialog: resolved };
    } catch (error) {
      if (!this.pendingDialogs.has(handle.info.id)) {
        handle.timer = setTimeout(() => {
          if (this.pendingDialogs.has(handle.info.id)) {
            this.pendingDialogs.delete(handle.info.id);
            void handle.playwrightDialog?.dismiss().catch(() => {});
            this.recordResolved(handle.info, 'auto_timeout');
          }
        }, safetyMs);
        this.pendingDialogs.set(handle.info.id, handle);
      }
      return { ok: false, error: error instanceof Error ? error.message : String(error) };
    }
  }

  async sendCdpCommand(params: {
    method: string;
    cdpParams?: Record<string, unknown>;
    page?: Page;
    frameId?: string;
  }): Promise<{ ok: boolean; result?: unknown; error?: string }> {
    if (!this.active || !this.cdpSession) {
      return { ok: false, error: 'No active CDP session attached.' };
    }

    const method = params.method.trim();
    const args = params.cdpParams ?? {};

    const deniedPrefixes = ['Target.', 'Browser.', 'Storage.', 'SystemInfo.', 'Fetch.'];
    const deniedMethods = new Set([
      'Network.loadNetworkResource',
      'Network.getAllCookies',
      'Network.getCookies',
      'Network.setCookie',
      'Network.setCookies',
      'Network.deleteCookies',
      'Runtime.callFunctionOn',
      'Runtime.runScript',
      'Page.addScriptToEvaluateOnNewDocument',
      'Page.setDownloadBehavior',
      'Page.setBypassCSP',
      'Security.setIgnoreCertificateErrors',
    ]);
    if (deniedPrefixes.some((prefix) => method.startsWith(prefix)) || deniedMethods.has(method)) {
      return {
        ok: false,
        error: `CDP method "${method}" is not permitted by browser security policy.`,
      };
    }

    // Enforce SSRF & website policy on CDP commands that navigate or run JS with URL literals
    if (method === 'Page.navigate' || method === 'Target.createTarget') {
      const targetUrl = typeof args.url === 'string' ? args.url.trim() : '';
      if (targetUrl) {
        const verdict = await BrowserUrlPolicy.evaluateWithDns(targetUrl, this.policy.urlPolicy);
        if (!verdict.allowed) {
          return { ok: false, error: verdict.reason ?? 'Blocked URL in CDP call.' };
        }
      }
    }

    if (method === 'Runtime.evaluate' || method === 'Page.addScriptToEvaluateOnNewDocument') {
      const expr =
        typeof args.expression === 'string'
          ? args.expression
          : typeof args.source === 'string'
            ? args.source
            : '';
      for (const lit of BrowserUrlPolicy.extractHttpUrlLiterals(expr)) {
        const verdict = await BrowserUrlPolicy.evaluateWithDns(lit, this.policy.urlPolicy);
        if (!verdict.allowed) {
          return {
            ok: false,
            error: `Blocked URL literal inside CDP ${method}: ${verdict.reason}`,
          };
        }
      }
    }

    try {
      let targetSession = this.cdpSession;
      if (params.frameId && params.page) {
        const cachedChild = this.childSessions.get(params.frameId);
        if (cachedChild) {
          targetSession = cachedChild;
        } else {
          const matchedFrame = params.page
            .frames()
            .find((f) => this.extractFrameId(f) === params.frameId);
          if (!matchedFrame) {
            return { ok: false, error: `Requested CDP frame "${params.frameId}" was not found.` };
          }
          try {
            const child = await params.page
              .context()
              .newCDPSession(matchedFrame as unknown as Page);
            this.childSessions.set(params.frameId, child);
            targetSession = child;
          } catch (error) {
            return {
              ok: false,
              error: `Unable to attach CDP session to frame "${params.frameId}": ${error instanceof Error ? error.message : String(error)}`,
            };
          }
        }
      }

      // eslint-disable-next-line @typescript-eslint/no-explicit-any
      const rawResult = await targetSession.send(method as any, args as any);
      const opaqueKeys = ALWAYS_BINARY_METHODS.get(method);
      const redacted = this.redactor.redactCdpValue(rawResult, { opaqueBinaryKeys: opaqueKeys });
      return { ok: true, result: redacted };
    } catch (error) {
      return {
        ok: false,
        error: this.redactor.redactText(error instanceof Error ? error.message : String(error)),
      };
    }
  }

  private extractFrameId(frame: Frame): string {
    const anyFrame = frame as unknown as { _guid?: string };
    return anyFrame._guid || frame.name() || frame.url();
  }

  snapshot(page?: Page): SupervisorSnapshot {
    const frames: FrameNodeInfo[] = [];
    let mainFrameId: string | null = null;

    if (page && !page.isClosed()) {
      const mainFrame = page.mainFrame();
      mainFrameId = this.extractFrameId(mainFrame);
      let mainOrigin: string;
      try {
        mainOrigin = new URL(mainFrame.url()).origin;
      } catch {
        mainOrigin = '';
      }

      for (const frame of page.frames().slice(0, 64)) {
        const fid = this.extractFrameId(frame);
        const parent = frame.parentFrame();
        let origin: string;
        try {
          origin = new URL(frame.url()).origin;
        } catch {
          origin = '';
        }
        frames.push({
          frameId: fid,
          parentId: parent ? this.extractFrameId(parent) : null,
          url: this.redactor.redactUrl(frame.url()),
          origin,
          sessionId: this.taskId,
          crossOrigin: Boolean(origin && mainOrigin && origin !== mainOrigin),
        });
      }
    }

    return {
      pendingDialogs: Array.from(this.pendingDialogs.values()).map((h) => h.info),
      recentDialogs: [...this.recentDialogs],
      frameTree: {
        mainFrameId,
        frames,
      },
      recentConsoleErrors: [...this.consoleErrors],
      active: this.active,
      cdpUrl: this.redactor.redactUrl(this.cdpUrl),
      taskId: this.taskId,
    };
  }

  private detachListenersOnly(): void {
    for (const h of this.pendingDialogs.values()) {
      if (h.timer) clearTimeout(h.timer);
    }
    this.pendingDialogs.clear();
  }

  async stop(): Promise<void> {
    this.active = false;
    this.detachListenersOnly();
    for (const child of this.childSessions.values()) {
      await child.detach().catch(() => {});
    }
    this.childSessions.clear();
    if (this.cdpSession) {
      await this.cdpSession.detach().catch(() => {});
      this.cdpSession = null;
    }
  }
}

export class SupervisorRegistry {
  private readonly supervisors = new Map<string, CdpSupervisor>();

  async getOrStart(params: {
    taskId: string;
    cdpUrl: string;
    context: BrowserContext;
    page: Page;
    dialogPolicy: DialogPolicy;
    dialogSafetyTimeoutS: number;
    urlPolicy: UrlPolicyContext;
  }): Promise<CdpSupervisor> {
    const existing = this.supervisors.get(params.taskId);
    if (existing) {
      if (existing.cdpUrl === params.cdpUrl) {
        return existing;
      }
      // Endpoint changed (e.g. reconnect to new Chrome): rebind cleanly
      await existing.stop();
      this.supervisors.delete(params.taskId);
    }

    const sup = new CdpSupervisor(params.taskId, params.cdpUrl, {
      dialogPolicy: params.dialogPolicy,
      dialogSafetyTimeoutS: params.dialogSafetyTimeoutS,
      urlPolicy: params.urlPolicy,
    });
    await sup.attach(params.context, params.page);
    this.supervisors.set(params.taskId, sup);
    return sup;
  }

  get(taskId: string): CdpSupervisor | undefined {
    return this.supervisors.get(taskId);
  }

  async stop(taskId: string): Promise<void> {
    const existing = this.supervisors.get(taskId);
    if (!existing) return;
    this.supervisors.delete(taskId);
    await existing.stop();
  }

  async stopAll(): Promise<void> {
    const keys = Array.from(this.supervisors.keys());
    for (const key of keys) {
      await this.stop(key);
    }
  }
}
