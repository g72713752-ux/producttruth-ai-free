import { existsSync, readdirSync } from 'node:fs';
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
