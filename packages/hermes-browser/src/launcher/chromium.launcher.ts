import { spawn, type ChildProcess } from 'node:child_process';
import {
  chmodSync,
  existsSync,
  mkdirSync,
  readdirSync,
  readFileSync,
  rmSync,
  unlinkSync,
  writeFileSync,
} from 'node:fs';
import { homedir, tmpdir } from 'node:os';
import { basename, join, resolve, sep } from 'node:path';
import { chromium, type Browser, type BrowserContext } from 'playwright-core';
import { sanitizeChildProcessEnv } from '../security/redaction.js';
import type { BrowserRuntimeSettings } from '../types.js';

export interface LaunchedChromiumRecord {
  launchId: string;
  pid: number;
  cdpWsUrl: string;
  httpUrl: string;
  userDataDir: string;
  ephemeral: boolean;
  ownerId: string;
  startedAt: string;
}

export interface ActiveLaunchedChromium {
  record: LaunchedChromiumRecord;
  process: ChildProcess;
  browser: Browser;
  context: BrowserContext;
  close: () => Promise<void>;
}

const BASE_CHROMIUM_FLAGS = [
  '--no-first-run',
  '--no-default-browser-check',
  '--disable-background-networking',
  '--disable-component-update',
  '--disable-default-apps',
  '--disable-sync',
  '--disable-features=Translate',
  '--disable-dev-shm-usage',
];

export function resolveChromiumExecutablePath(configuredPath?: string): string {
  const candidates: string[] = [];
  if (configuredPath && configuredPath.trim().length > 0) {
    if (!existsSync(configuredPath.trim())) {
      throw new Error(
        `Configured BROWSER_EXECUTABLE_PATH does not exist: ${configuredPath}. Install Chromium (e.g., "pnpm exec playwright install chromium") or update the path.`,
      );
    }
    return configuredPath.trim();
  }

  const envConfigured = process.env.BROWSER_EXECUTABLE_PATH || process.env.CHROME_EXECUTABLE_PATH;
  if (envConfigured && envConfigured.trim().length > 0) {
    if (existsSync(envConfigured.trim())) {
      return envConfigured.trim();
    }
    throw new Error(
      `Configured BROWSER_EXECUTABLE_PATH/CHROME_EXECUTABLE_PATH does not exist: ${envConfigured}. Install Chromium (e.g., "pnpm exec playwright install chromium") or update the path.`,
    );
  }

  try {
    const pwPath = chromium.executablePath();
    if (pwPath && existsSync(pwPath)) {
      return pwPath;
    }
  } catch {
    // Fall through to cache directory/platform lookup
  }

  // Playwright package versions in the workspace can differ, so the exact browser
  // revision this playwright-core expects may be absent while another installed
  // Chromium revision is already present in the Playwright browser cache.
  const cacheDirs = new Set<string>();
  if (process.env.PLAYWRIGHT_BROWSERS_PATH) cacheDirs.add(process.env.PLAYWRIGHT_BROWSERS_PATH);
  if (process.env.XDG_CACHE_HOME) cacheDirs.add(join(process.env.XDG_CACHE_HOME, 'ms-playwright'));
  cacheDirs.add(join(homedir(), '.cache', 'ms-playwright'));
  for (const cacheDir of cacheDirs) {
    try {
      const revisions = readdirSync(cacheDir)
        .filter((entry) => entry.startsWith('chromium-'))
        .sort()
        .reverse();
      for (const revision of revisions) {
        const base = join(cacheDir, revision);
        if (process.platform === 'win32') {
          candidates.push(join(base, 'chrome-win64', 'chrome.exe'));
          candidates.push(join(base, 'chrome-win32', 'chrome.exe'));
        } else if (process.platform === 'darwin') {
          candidates.push(
            join(base, 'chrome-mac', 'Chromium.app', 'Contents', 'MacOS', 'Chromium'),
          );
          candidates.push(
            join(base, 'chrome-mac-arm64', 'Chromium.app', 'Contents', 'MacOS', 'Chromium'),
          );
        } else {
          candidates.push(join(base, 'chrome-linux64', 'chrome'));
          candidates.push(join(base, 'chrome-linux', 'chrome'));
        }
      }
    } catch {
      // Ignore missing/unreadable cache directories.
    }
  }

  if (process.platform === 'win32') {
    const localAppData = process.env.LOCALAPPDATA ?? '';
    if (localAppData) {
      const pwDir = join(localAppData, 'ms-playwright');
      if (existsSync(pwDir)) {
        try {
          for (const entry of readdirSync(pwDir)) {
            if (entry.startsWith('chromium-')) {
              candidates.push(join(pwDir, entry, 'chrome-win64', 'chrome.exe'));
            }
          }
        } catch {
          // ignore
        }
      }
    }
    candidates.push(
      'C:\\Program Files\\Google\\Chrome\\Application\\chrome.exe',
      'C:\\Program Files (x86)\\Google\\Chrome\\Application\\chrome.exe',
      'C:\\Program Files (x86)\\Microsoft\\Edge\\Application\\msedge.exe',
      'C:\\Program Files\\Microsoft\\Edge\\Application\\msedge.exe',
    );
  } else if (process.platform === 'darwin') {
    candidates.push(
      '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome',
      '/Applications/Chromium.app/Contents/MacOS/Chromium',
    );
  } else {
    candidates.push('/usr/bin/chromium', '/usr/bin/chromium-browser', '/usr/bin/google-chrome');
  }

  for (const candidate of candidates) {
    if (existsSync(candidate)) {
      return candidate;
    }
  }

  throw new Error(
    'No local Chromium/Chrome executable found. Run "pnpm exec playwright install chromium" or set CHROME_EXECUTABLE_PATH.',
  );
}

function needsSandboxBypass(): boolean {
  if (typeof process.getuid === 'function' && process.getuid() === 0) return true;
  if (existsSync('/.dockerenv')) return true;
  return false;
}

function isProcessAlive(pid: number): boolean {
  try {
    process.kill(pid, 0);
    return true;
  } catch {
    return false;
  }
}

export class ChromiumLauncher {
  private static getRecordsDir(dataDir?: string): string {
    const base = dataDir ? resolve(dataDir) : join(tmpdir(), 'producttruth-hermes-browser');
    const dir = join(base, 'chromium-records');
    mkdirSync(dir, { recursive: true, mode: 0o700 });
    return dir;
  }

  static async reapOrphans(dataDir?: string): Promise<number> {
    const dir = this.getRecordsDir(dataDir);
    let reaped = 0;
    let files: string[];
    try {
      files = readdirSync(dir).filter((f) => f.endsWith('.json'));
    } catch {
      return 0;
    }

    for (const file of files) {
      const fullPath = join(dir, file);
      try {
        const rec = JSON.parse(readFileSync(fullPath, 'utf8')) as LaunchedChromiumRecord;
        // Skip processes still alive ONLY if they belong to this running process? No, if an old crashed process left a pid file, inspect liveness.
        if (rec.pid && !isProcessAlive(rec.pid)) {
          if (rec.ephemeral && rec.userDataDir && existsSync(rec.userDataDir)) {
            rmSync(rec.userDataDir, { recursive: true, force: true });
          }
          unlinkSync(fullPath);
          reaped++;
        }
      } catch {
        try {
          unlinkSync(fullPath);
        } catch {
          // ignore
        }
      }
    }
    return reaped;
  }

  static async forceKillOrphanByRecord(recordFilePath: string): Promise<boolean> {
    if (!existsSync(recordFilePath)) return false;
    try {
      const rec = JSON.parse(readFileSync(recordFilePath, 'utf8')) as LaunchedChromiumRecord;
      if (rec.pid && isProcessAlive(rec.pid)) {
        try {
          process.kill(rec.pid, 'SIGTERM');
        } catch {
          // ignore
        }
      }
      const tempRoot = resolve(tmpdir());
      const resolvedDataDir = rec.userDataDir ? resolve(rec.userDataDir) : '';
      const safeEphemeralDir =
        Boolean(resolvedDataDir) &&
        resolvedDataDir.startsWith(`${tempRoot}${sep}`) &&
        basename(resolvedDataDir).startsWith('pt-browser-');
      if (rec.ephemeral && safeEphemeralDir && existsSync(resolvedDataDir)) {
        rmSync(resolvedDataDir, { recursive: true, force: true });
      }
      unlinkSync(recordFilePath);
      return true;
    } catch {
      return false;
    }
  }

  static async launch(params: {
    launchId: string;
    ownerId: string;
    settings: BrowserRuntimeSettings;
    usePersistentProfile?: boolean;
  }): Promise<ActiveLaunchedChromium> {
    const { launchId, ownerId, settings } = params;
    const executablePath = resolveChromiumExecutablePath(settings.executablePath);
    const recordsDir = this.getRecordsDir(settings.dataDir);

    const persistentRequested = Boolean(
      params.usePersistentProfile && settings.allowPersistentProfile && settings.userDataDir,
    );
    const userDataDir = persistentRequested
      ? resolve(settings.userDataDir!)
      : join(tmpdir(), `pt-browser-${launchId.replace(/[^A-Za-z0-9_-]/g, '').slice(0, 24)}`);

    mkdirSync(userDataDir, { recursive: true, mode: 0o700 });
    try {
      chmodSync(userDataDir, 0o700);
    } catch {
      // Windows NTFS ignores POSIX chmod cleanly
    }

    const args = [
      `--user-data-dir=${userDataDir}`,
      '--remote-debugging-port=0',
      '--remote-debugging-address=127.0.0.1',
      ...BASE_CHROMIUM_FLAGS,
      ...(needsSandboxBypass() ? ['--no-sandbox'] : []),
      ...(settings.headless ? ['--headless=new'] : []),
      ...(settings.proxyUrl ? [`--proxy-server=${settings.proxyUrl}`] : []),
      ...(process.platform !== 'win32' && !persistentRequested ? ['--password-store=basic'] : []),
      ...(settings.chromiumArgs ?? []),
      'about:blank',
    ];

    const child = spawn(executablePath, args, {
      env: sanitizeChildProcessEnv(process.env),
      stdio: ['ignore', 'ignore', 'pipe'],
      detached: false,
    });

    const stderrChunks: string[] = [];
    child.stderr?.on('data', (chunk: Buffer | string) => {
      stderrChunks.push(chunk.toString());
      if (stderrChunks.length > 25) stderrChunks.shift();
    });

    const recordPath = join(recordsDir, `${launchId.replace(/[^A-Za-z0-9._-]/g, '_')}.json`);
    let browser: Browser | null = null;
    try {
      const devToolsFile = join(userDataDir, 'DevToolsActivePort');
      const cdpWsUrl = await this.waitForDevToolsEndpoint(
        child,
        devToolsFile,
        settings.startTimeoutMs,
        () => stderrChunks.join(''),
      );

      const portMatch = cdpWsUrl.match(/:(\d+)\//);
      const httpUrl = portMatch ? `http://127.0.0.1:${portMatch[1]}` : '';

      const record: LaunchedChromiumRecord = {
        launchId,
        pid: child.pid ?? 0,
        cdpWsUrl,
        httpUrl,
        userDataDir,
        ephemeral: !persistentRequested,
        ownerId,
        startedAt: new Date().toISOString(),
      };

      writeFileSync(recordPath, JSON.stringify(record, null, 2), { mode: 0o600 });

      browser = await chromium.connectOverCDP(cdpWsUrl, {
        timeout: settings.startTimeoutMs,
      });

      const context =
        browser.contexts()[0] ??
        (await browser.newContext({
          viewport: { width: 1366, height: 900 },
          locale: 'en-IN',
          ignoreHTTPSErrors: false,
        }));

      let closed = false;
      const connectedBrowser = browser;
      const close = async () => {
        if (closed) return;
        closed = true;
        try {
          await connectedBrowser.close();
        } catch {
          // Ignore if CDP already disconnected
        }
        await this.terminateChild(child, userDataDir, !persistentRequested, recordPath);
      };

      return { record, process: child, browser: connectedBrowser, context, close };
    } catch (error) {
      if (browser) {
        await browser.close().catch(() => undefined);
      }
      await this.terminateChild(child, userDataDir, !persistentRequested, recordPath);
      throw error;
    }
  }

  private static async waitForDevToolsEndpoint(
    child: ChildProcess,
    devToolsFile: string,
    timeoutMs: number,
    getStderr: () => string,
  ): Promise<string> {
    const deadline = Date.now() + timeoutMs;
    while (Date.now() < deadline) {
      if (child.exitCode !== null || child.signalCode !== null) {
        const stderrTail = getStderr().slice(-800);
        throw new Error(
          `Chromium exited prematurely with code ${child.exitCode ?? child.signalCode}${stderrTail ? `: ${stderrTail}` : ''}`,
        );
      }

      if (existsSync(devToolsFile)) {
        try {
          const content = readFileSync(devToolsFile, 'utf8').trim();
          const lines = content.split(/\r?\n/).map((l) => l.trim());
          const port = lines[0];
          const wsPath = lines[1];
          if (port && wsPath && /^\d+$/.test(port)) {
            return `ws://127.0.0.1:${port}${wsPath.startsWith('/') ? wsPath : '/' + wsPath}`;
          }
        } catch {
          // Wait until Chromium finishes writing both lines
        }
      }

      // Also check stderr DevTools listening banner in case --headless=new prints it before DevToolsActivePort
      const stderrText = getStderr();
      const wsMatch = stderrText.match(/DevTools listening on (ws:\/\/[^\s]+)/i);
      if (wsMatch?.[1]) {
        return wsMatch[1].trim();
      }

      await new Promise((r) => setTimeout(r, 80));
    }

    throw new Error(`Timed out after ${timeoutMs}ms waiting for Chromium DevToolsActivePort.`);
  }

  private static async terminateChild(
    child: ChildProcess,
    userDataDir: string,
    ephemeral: boolean,
    recordPath: string,
  ): Promise<void> {
    if (child.exitCode === null && child.signalCode === null && child.pid) {
      await new Promise<void>((resolveWait) => {
        let settled = false;
        const finish = () => {
          if (settled) return;
          settled = true;
          clearTimeout(timer);
          resolveWait();
        };
        const timer = setTimeout(() => {
          if (child.exitCode === null && child.signalCode === null && child.pid) {
            try {
              child.kill('SIGKILL');
            } catch {
              // ignore
            }
          }
          finish();
        }, 2500);
        child.once('exit', finish);
        child.once('close', finish);
        try {
          child.kill('SIGTERM');
        } catch {
          finish();
        }
      });
    }

    if (ephemeral && existsSync(userDataDir)) {
      for (let i = 0; i < 4; i++) {
        try {
          rmSync(userDataDir, { recursive: true, force: true });
          break;
        } catch {
          await new Promise((r) => setTimeout(r, 150));
        }
      }
    }

    if (existsSync(recordPath)) {
      try {
        unlinkSync(recordPath);
      } catch {
        // ignore
      }
    }
  }
}
