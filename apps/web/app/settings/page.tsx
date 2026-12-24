'use client';

import React, { useEffect, useState } from 'react';
import { useRouter } from 'next/navigation';
import { apiFetch } from '@/lib/api-client';
import { useAuth } from '@/lib/auth-context';
import { AppShell } from '@/components/layout/AppShell';
import { Button, Card, Input } from '@/components/ui/primitives';

export default function SettingsPage() {
  const { user, theme, toggleTheme, logout } = useAuth();
  const router = useRouter();
  const [fullName, setFullName] = useState('');
  const [defaultMarketplace, setDefaultMarketplace] = useState<'amazon' | 'flipkart'>('amazon');
  const [savedMsg, setSavedMsg] = useState<string | null>(null);

  const [issue, setIssue] = useState('');
  useEffect(() => {
    if (!user) return;
    let active = true;
    apiFetch<{
      profile: { full_name: string | null; default_marketplace: 'amazon' | 'flipkart' } | null;
    }>('/auth/me')
      .then(({ profile }) => {
        if (active && profile) {
          setFullName(profile.full_name ?? '');
          setDefaultMarketplace(profile.default_marketplace ?? 'amazon');
        }
      })
      .catch(() => setIssue('Could not load your profile. Please refresh.'));
    return () => {
      active = false;
    };
  }, [user]);
  async function handleSave(e: React.FormEvent) {
    e.preventDefault();
    setIssue('');
    setSavedMsg(null);
    try {
      await apiFetch('/users/me', {
        method: 'PATCH',
        body: JSON.stringify({
          fullName: fullName || undefined,
          defaultMarketplace,
        }),
      });
      setSavedMsg('Profile settings saved.');
    } catch (err) {
      setIssue(err instanceof Error ? err.message : 'Save failed.');
    }
  }

  async function handleDelete() {
    if (!confirm('Permanently delete your account and private data?')) return;
    try {
      await apiFetch('/users/me', { method: 'DELETE' });
      await logout();
      router.push('/');
    } catch {
      setIssue('Could not delete the account. Please try again.');
    }
  }

  return (
    <AppShell>
      <div className="mx-auto max-w-2xl space-y-6">
        <h1 className="text-2xl font-bold">Account Settings</h1>

        {issue && (
          <p className="text-red-600" role="alert">
            {issue}
          </p>
        )}
        <Card className="space-y-4">
          <div className="text-sm">
            Signed in as <strong>{user?.email}</strong> ({user?.role})
          </div>
          <form onSubmit={handleSave} className="space-y-4">
            <div className="space-y-1">
              <label className="text-xs font-medium" htmlFor="settings-name">
                Display Name
              </label>
              <Input
                id="settings-name"
                value={fullName}
                onChange={(e) => setFullName(e.target.value)}
                placeholder="Update display name"
              />
            </div>
            <div className="space-y-1">
              <label className="text-xs font-medium" htmlFor="settings-mp">
                Default Marketplace
              </label>
              <select
                id="settings-mp"
                value={defaultMarketplace}
                onChange={(e) => setDefaultMarketplace(e.target.value as 'amazon' | 'flipkart')}
                className="w-full rounded-lg border border-slate-300 bg-white px-3 py-2 text-sm dark:border-slate-700 dark:bg-slate-950"
              >
                <option value="amazon">Amazon</option>
                <option value="flipkart">Flipkart</option>
              </select>
            </div>
            {savedMsg && <p className="text-xs text-emerald-600">{savedMsg}</p>}
            <div className="flex gap-3">
              <Button type="submit">Save Profile</Button>
              <Button type="button" variant="outline" onClick={toggleTheme}>
                Switch to {theme === 'light' ? 'Dark' : 'Light'} Mode
              </Button>
            </div>
          </form>
        </Card>

        <Card className="space-y-3 border-red-200 dark:border-red-900">
          <h2 className="text-base font-semibold text-red-700 dark:text-red-400">Delete Account</h2>
          <p className="text-xs text-slate-600 dark:text-slate-400">
            Permanently deletes your profile, saved products, comparisons, conversations, and
            encrypted BYOK credentials.
          </p>
          <Button variant="danger" size="sm" onClick={handleDelete}>
            Delete My Account
          </Button>
        </Card>
      </div>
    </AppShell>
  );
}
