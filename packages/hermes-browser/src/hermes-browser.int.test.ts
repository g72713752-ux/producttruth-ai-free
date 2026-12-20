import http from 'node:http';
import { existsSync, mkdirSync, rmSync, writeFileSync } from 'node:fs';
import type { AddressInfo } from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import {
  BrowserManager,
  ChromiumLauncher,
  HermesBrowserToolset,
  type BrowserRuntimeSettings,
} from './index.js';

function makeTestSettings(
  dataDir: string,
  overrides: Partial<BrowserRuntimeSettings> = {},
): BrowserRuntimeSettings {
  return {
    enabled: true,
    provider: 'local',
    headless: true,
    maxConcurrency: 3,
    startTimeoutMs: 30_000,
    pageTimeoutMs: 15_000,
    jobTimeoutMs: 60_000,
    inactivityTimeoutS: 60,
    execTimeoutS: 45,
    allowPrivateUrls: false,
    dataDir,
    dialogPolicy: 'must_respond',
    dialogSafetyTimeoutS: 30,
    ...overrides,
  };
}

describe('Hermes Local Chromium, Session Isolation, Dialog Supervisor, and Lifecycle Integration', () => {
  let server: http.Server;
  let origin = '';
  const dataDir = join(tmpdir(), `pt-hermes-browser-test-${Date.now()}`);

  beforeAll(async () => {
    mkdirSync(dataDir, { recursive: true });
    server = http.createServer((req, res) => {
      const reqUrl = new URL(req.url ?? '/', origin || 'http://127.0.0.1');
      if (reqUrl.pathname === '/set-cookie') {
        const val = reqUrl.searchParams.get('val') ?? 'default';
        res.writeHead(200, {
          'Content-Type': 'text/html',
          'Set-Cookie': `pt_user=${val}; Path=/`,
        });
        res.end(
          `<html><title>Cookie Page</title><body><div id="cookie-val">${val}</div></body></html>`,
        );
        return;
      }
      if (reqUrl.pathname === '/read-cookie') {
        res.writeHead(200, { 'Content-Type': 'text/html' });
        res.end(
          `<html><title>Read Cookie</title><body><div id="server-cookie">${req.headers.cookie ?? ''}</div></body></html>`,
        );
        return;
      }
      if (reqUrl.pathname === '/dialog') {
        res.writeHead(200, { 'Content-Type': 'text/html' });
        res.end(`<html><title>Dialog Page</title><body>
          <button id="btn-confirm" onclick="setTimeout(() => { window.__res = confirm('Proceed?'); }, 150)">Open Confirm</button>
          <div id="out">ready</div>
        </body></html>`);
        return;
      }
      res.writeHead(200, { 'Content-Type': 'text/html' });
      res.end(`<html><title>Hermes Test Form</title><body>
        <h1>Product Demo Page</h1>
        <input id="search-box" type="text" />
        <button id="submit-btn" onclick="document.getElementById('status').textContent = 'submitted:' + document.getElementById('search-box').value">Submit</button>
        <div id="status">idle</div>
      </body></html>`);
    });
    await new Promise<void>((resolveListen) => server.listen(0, '127.0.0.1', resolveListen));
    const addr = server.address() as AddressInfo;
    origin = `http://127.0.0.1:${addr.port}`;
  });

  afterAll(async () => {
    server.closeAllConnections?.();
    await new Promise<void>((resolveClose) => server.close(() => resolveClose()));
    rmSync(dataDir, { recursive: true, force: true });
  });

  it(
    'drives local Chromium: navigate, inspect, fill, click, screenshot, reuse named session, isolate users, and clean up',
    { timeout: 60_000 },
    async () => {
      const manager = new BrowserManager(makeTestSettings(dataDir));
      const toolset = new HermesBrowserToolset(manager, {
        enabled: true,
        pageTimeoutMs: 15_000,
        execTimeoutS: 45,
      });

      try {
        // Companion CDP/dialog tools are hidden before session starts
        expect(toolset.getToolSchemas({ ownerId: 'user-a' }).map((t) => t.name)).toEqual([
          'browser_exec',
        ]);

        // 1. User A navigates, sets cookie, fills input, clicks button, takes screenshot
        const res1 = await toolset.executeBrowserExec({
          ownerId: 'user-a',
          allowedOrigins: [origin],
          input: {
            session: 'work',
            actions: [
              { type: 'new_tab', url: `${origin}/set-cookie?val=alice_token` },
              { type: 'goto_url', url: `${origin}/form` },
              { type: 'fill_input', selector: '#search-box', text: 'sony xm5' },
              { type: 'click_selector', selector: '#submit-btn' },
              { type: 'js', expression: `document.getElementById('status')?.textContent` },
              { type: 'capture_screenshot', label: 'form-submitted' },
            ],
          },
        });

        expect(res1.success).toBe(true);
        expect(res1.output).toContain('submitted:sony xm5');
        expect(res1.screenshotPaths).toHaveLength(1);
        expect(existsSync(res1.screenshotPaths[0]!)).toBe(true);

        // Once session exists for user-a, companion tools become visible for user-a only
        expect(toolset.getToolSchemas({ ownerId: 'user-a' }).map((t) => t.name)).toEqual([
          'browser_exec',
          'browser_cdp',
          'browser_dialog',
        ]);
        expect(toolset.getToolSchemas({ ownerId: 'user-b' }).map((t) => t.name)).toEqual([
          'browser_exec',
        ]);

        // 2. User A reuses named session 'work' and still sees Alice's cookie
        const resA2 = await toolset.executeBrowserExec({
          ownerId: 'user-a',
          allowedOrigins: [origin],
          input: {
            session: 'work',
            actions: [
              { type: 'goto_url', url: `${origin}/read-cookie` },
              { type: 'js', expression: `document.getElementById('server-cookie')?.textContent` },
            ],
          },
        });
        expect(resA2.success).toBe(true);
        expect(resA2.output).toContain('pt_user=alice_token');

        // 3. Simultaneous User B with the SAME session name 'work' gets a completely isolated browser
        const resB = await toolset.executeBrowserExec({
          ownerId: 'user-b',
          allowedOrigins: [origin],
          input: {
            session: 'work',
            actions: [
              { type: 'new_tab', url: `${origin}/read-cookie` },
              { type: 'js', expression: `document.getElementById('server-cookie')?.textContent` },
            ],
          },
        });
        expect(resB.success).toBe(true);
        expect(resB.output).not.toContain('alice_token');
        expect(manager.activeCount).toBe(2);

        // User B cannot access User A's session
        expect(() => manager.getSessionForOwner('user-a', 'work')).not.toThrow();
        expect(manager.listSessionsForOwner('user-b')).toHaveLength(1);
        expect(manager.listSessionsForOwner('user-b')[0]?.ownerId).toBe('user-b');
      } finally {
        await manager.shutdownAll();
        expect(manager.activeCount).toBe(0);
      }
    },
  );

  it(
    'detects and responds to native JS dialogs via CDP supervisor & handles inactivity + orphan cleanup',
    { timeout: 120_000 },
    async () => {
      const manager = new BrowserManager(makeTestSettings(dataDir, { inactivityTimeoutS: 10 }));
      const toolset = new HermesBrowserToolset(manager, {
        enabled: true,
        pageTimeoutMs: 15_000,
        execTimeoutS: 45,
      });

      try {
        const openRes = await toolset.executeBrowserExec({
          ownerId: 'dlg-user',
          allowedOrigins: [origin],
          input: {
            session: 'dlg',
            actions: [
              { type: 'new_tab', url: `${origin}/dialog` },
              { type: 'click_selector', selector: '#btn-confirm' },
            ],
          },
        });
        expect(openRes.success).toBe(true);

        const sess = manager.getSessionForOwner('dlg-user', 'dlg')!;
        let snap = sess.supervisor.snapshot(sess.page);
        const dlgDeadline = Date.now() + 2000;
        while (snap.pendingDialogs.length === 0 && Date.now() < dlgDeadline) {
          await new Promise((r) => setTimeout(r, 50));
          snap = sess.supervisor.snapshot(sess.page);
        }
        expect(snap.pendingDialogs.length).toBe(1);
        expect(snap.pendingDialogs[0]?.type).toBe('confirm');
        expect(snap.pendingDialogs[0]?.message).toBe('Proceed?');

        const replyRes = await toolset.executeBrowserDialog({
          ownerId: 'dlg-user',
          input: { session: 'dlg', action: 'accept' },
        });
        expect(replyRes.success).toBe(true);
        const afterSnap = sess.supervisor.snapshot(sess.page);
        expect(afterSnap.pendingDialogs).toHaveLength(0);
        expect(afterSnap.recentDialogs.at(-1)?.resolution).toBe('accepted');

        // Reap expired session cleanly by simulating clock advance
        const reaped = await manager.reapExpiredSessions(Date.now() + 60_000);
        expect(reaped).toBe(1);
        expect(manager.activeCount).toBe(0);

        // Orphan launch record sweeping
        const recDir = join(dataDir, 'chromium-records');
        mkdirSync(recDir, { recursive: true });
        writeFileSync(
          join(recDir, 'stale-orphan.json'),
          JSON.stringify({
            launchId: 'stale-orphan',
            pid: 999999,
            cdpWsUrl: 'ws://127.0.0.1:1/x',
            httpUrl: 'http://127.0.0.1:1',
            userDataDir: join(dataDir, 'stale-profile'),
            ephemeral: true,
            ownerId: 'dead-proc',
            startedAt: new Date().toISOString(),
          }),
        );
        const orphanCount = await ChromiumLauncher.reapOrphans(dataDir);
        expect(orphanCount).toBeGreaterThanOrEqual(1);
      } finally {
        await manager.shutdownAll();
      }
    },
  );
});
