import { existsSync, readdirSync } from 'node:fs';
import { homedir } from 'node:os';
import { join } from 'node:path';
import type { StagehandRuntimeConfig } from './stagehand.config.js';

export function resolveLocalChromeExecutable(configuredPath?: string): string | undefined {
  if (configuredPath && configuredPath.trim().length > 0) {
    if (!existsSync(configuredPath)) {
      throw new Error(`Configured CHROME_EXECUTABLE_PATH does not exist: ${configuredPath}`);
    }
    return configuredPath;
  }

  const envPath = process.env.CHROME_EXECUTABLE_PATH || process.env.BROWSER_EXECUTABLE_PATH;
  if (envPath && envPath.trim().length > 0) {
    if (!existsSync(envPath)) {
      throw new Error(`Configured CHROME_EXECUTABLE_PATH does not exist: ${envPath}`);
    }
    return envPath;
  }

  const staticCandidates: string[] = [];
  if (process.platform === 'win32') {
    const localAppData = process.env.LOCALAPPDATA ?? '';
    if (localAppData) {
      const playwrightDir = join(localAppData, 'ms-playwright');
      if (existsSync(playwrightDir)) {
        try {
          for (const entry of readdirSync(playwrightDir)) {
            if (entry.startsWith('chromium-')) {
              const candidate = join(playwrightDir, entry, 'chrome-win64', 'chrome.exe');
              staticCandidates.push(candidate);
            }
          }
        } catch {
          // ignore readdir error
        }
      }
    }
    staticCandidates.push(
      'C:\\Program Files\\Google\\Chrome\\Application\\chrome.exe',
      'C:\\Program Files (x86)\\Google\\Chrome\\Application\\chrome.exe',
      'C:\\Program Files (x86)\\Microsoft\\Edge\\Application\\msedge.exe',
      'C:\\Program Files\\Microsoft\\Edge\\Application\\msedge.exe',
    );
  } else if (process.platform === 'darwin') {
    staticCandidates.push(
      '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome',
      '/Applications/Chromium.app/Contents/MacOS/Chromium',
    );
  } else {
    staticCandidates.push(
      '/usr/bin/google-chrome',
      '/usr/bin/chromium',
      '/usr/bin/chromium-browser',
    );
  }

  // Playwright package revisions can differ across workspace installs; scan installed
  // Chromium revisions in the standard Playwright cache directories.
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
          staticCandidates.push(join(base, 'chrome-win64', 'chrome.exe'));
          staticCandidates.push(join(base, 'chrome-win32', 'chrome.exe'));
        } else if (process.platform === 'darwin') {
          staticCandidates.push(
            join(base, 'chrome-mac', 'Chromium.app', 'Contents', 'MacOS', 'Chromium'),
          );
          staticCandidates.push(
            join(base, 'chrome-mac-arm64', 'Chromium.app', 'Contents', 'MacOS', 'Chromium'),
          );
        } else {
          staticCandidates.push(join(base, 'chrome-linux64', 'chrome'));
          staticCandidates.push(join(base, 'chrome-linux', 'chrome'));
        }
      }
    } catch {
      // Ignore missing/unreadable cache directories.
    }
  }

  for (const candidate of staticCandidates) {
    if (existsSync(candidate)) {
      return candidate;
    }
  }

  return undefined;
}

function needsSandboxBypass(): boolean {
  if (typeof process.getuid === 'function' && process.getuid() === 0) return true;
  if (existsSync('/.dockerenv')) return true;
  return false;
}

export function buildLocalBrowserLaunchOptions(config: StagehandRuntimeConfig) {
  const executablePath = resolveLocalChromeExecutable(config.chromeExecutablePath);
  return {
    headless: config.headless,
    ...(executablePath ? { executablePath } : {}),
    viewport: { width: 1366, height: 900 },
    locale: 'en-IN',
    ignoreHTTPSErrors: false,
    args: [
      '--disable-dev-shm-usage',
      '--no-first-run',
      '--no-default-browser-check',
      ...(needsSandboxBypass() ? ['--no-sandbox'] : []),
    ],
  };
}
