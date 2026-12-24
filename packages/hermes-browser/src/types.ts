import { z } from 'zod/v4';

export type BrowserProviderKind =
  'local' | 'cdp' | 'browserbase' | 'browser-use' | 'firecrawl' | 'mock';

export type DialogPolicy = 'must_respond' | 'auto_dismiss' | 'auto_accept';

export interface BrowserRuntimeSettings {
  enabled: boolean;
  provider: BrowserProviderKind;
  headless: boolean;
  maxConcurrency: number;
  startTimeoutMs: number;
  pageTimeoutMs: number;
  jobTimeoutMs: number;
  inactivityTimeoutS: number;
  execTimeoutS: number;
  executablePath?: string;
  userDataDir?: string;
  allowPersistentProfile?: boolean;
  chromiumArgs?: string[];
  cdpUrl?: string;
  proxyUrl?: string;
  allowPrivateUrls?: boolean;
  websiteAllowlist?: string[];
  websiteDenylist?: string[];
  dataDir?: string;
  dialogPolicy: DialogPolicy;
  dialogSafetyTimeoutS: number;
  browserbaseApiKey?: string;
  browserbaseProjectId?: string;
  browserUseApiKey?: string;
  firecrawlApiKey?: string;
  firecrawlApiUrl?: string;
}

export interface BrowserProviderSessionMetadata {
  sessionName: string;
  bbSessionId: string;
  cdpUrl: string;
  expiresAt?: string;
  features: Record<string, boolean>;
  externalCallId?: string;
}

export interface BrowserProviderAdapter {
  readonly name: string;
  readonly displayName: string;
  isAvailable(): boolean;
  createSession(taskId: string): Promise<BrowserProviderSessionMetadata>;
  closeSession(providerSessionId: string): Promise<boolean>;
  emergencyCleanup(providerSessionId: string): Promise<void>;
}

export interface PendingDialogInfo {
  id: string;
  type: 'alert' | 'confirm' | 'prompt' | 'beforeunload';
  message: string;
  defaultPrompt: string;
  sessionId: string;
  openedAt: string;
}

export interface DialogRecordInfo extends PendingDialogInfo {
  resolution: 'accepted' | 'dismissed' | 'auto_timeout';
  promptText?: string;
  resolvedAt: string;
}

export interface FrameNodeInfo {
  frameId: string;
  parentId: string | null;
  url: string;
  origin: string;
  sessionId: string;
  crossOrigin: boolean;
}

export interface ConsoleErrorRecord {
  timestamp: string;
  source: string;
  text: string;
}

export interface SupervisorSnapshot {
  pendingDialogs: PendingDialogInfo[];
  recentDialogs: DialogRecordInfo[];
  frameTree: {
    mainFrameId: string | null;
    frames: FrameNodeInfo[];
  };
  recentConsoleErrors: ConsoleErrorRecord[];
  active: boolean;
  cdpUrl: string;
  taskId: string;
}

export interface VaultItemMetadata {
  handle: string;
  kind: 'login' | 'card' | 'address';
  origin: string;
  label: string;
  identifier?: string;
}

export interface BrowserVaultAdapter {
  readonly enabled: boolean;
  listItems(ownerId: string, origin?: string): Promise<VaultItemMetadata[]>;
  resolveForFill(params: { ownerId: string; handle: string; currentOrigin: string }): Promise<{
    allowed: boolean;
    origin: string;
    kind: 'login' | 'card' | 'address';
    fields?: Record<string, string>;
    secretValuesToRedact?: string[];
    reason?: string;
  }>;
}

export const BrowserActionStepSchema = z.discriminatedUnion('type', [
  z.object({ type: z.literal('new_tab'), url: z.string().min(1) }),
  z.object({ type: z.literal('goto_url'), url: z.string().min(1) }),
  z.object({ type: z.literal('navigate'), url: z.string().min(1) }),
  z.object({ type: z.literal('wait_for_load'), timeoutMs: z.number().int().positive().optional() }),
  z.object({ type: z.literal('page_info') }),
  z.object({ type: z.literal('js'), expression: z.string().min(1).max(16000) }),
  z.object({
    type: z.literal('fill_input'),
    selector: z.string().min(1).max(500),
    text: z.string().max(4000),
  }),
  z.object({ type: z.literal('click_selector'), selector: z.string().min(1).max(500) }),
  z.object({ type: z.literal('click_at_xy'), x: z.number(), y: z.number() }),
  z.object({ type: z.literal('capture_screenshot'), label: z.string().max(120).optional() }),
  z.object({ type: z.literal('ensure_real_tab') }),
  z.object({
    type: z.literal('cdp'),
    method: z.string().min(3).max(120),
    params: z.record(z.string(), z.unknown()).optional(),
  }),
  z.object({ type: z.literal('print'), message: z.string().max(4000) }),
]);

export type BrowserActionStep = z.infer<typeof BrowserActionStepSchema>;

export const BrowserExecInputSchema = z.object({
  code: z.string().max(32000).optional(),
  actions: z.array(BrowserActionStepSchema).max(40).optional(),
  step_label: z.string().max(160).optional(),
  session: z
    .string()
    .regex(/^[A-Za-z0-9][A-Za-z0-9_-]{0,63}$/)
    .optional(),
  timeout_s: z.number().int().min(5).max(1800).optional(),
  local: z.boolean().optional(),
});

export type BrowserExecInput = z.infer<typeof BrowserExecInputSchema>;

export const BrowserCdpInputSchema = z.object({
  method: z.string().min(3).max(120),
  params: z.record(z.string(), z.unknown()).optional(),
  frame_id: z.string().max(200).optional(),
  session: z
    .string()
    .regex(/^[A-Za-z0-9][A-Za-z0-9_-]{0,63}$/)
    .optional(),
});

export const BrowserDialogInputSchema = z.object({
  action: z.enum(['accept', 'dismiss']),
  prompt_text: z.string().max(2000).optional(),
  dialog_id: z.string().max(120).optional(),
  session: z
    .string()
    .regex(/^[A-Za-z0-9][A-Za-z0-9_-]{0,63}$/)
    .optional(),
});

export interface BrowserExecResult {
  success: boolean;
  sessionKey: string;
  sessionName: string;
  workspaceDir: string;
  stepLabel?: string;
  output: string;
  stderr?: string;
  currentUrl?: string;
  pageTitle?: string;
  screenshotPaths: string[];
  supervisor?: SupervisorSnapshot;
  error?: string;
  code?: string;
}
