'use client';

import { apiFetch } from '@/lib/api-client';
import React, { useEffect, useState } from 'react';
import Link from 'next/link';
import { Button, Card, Input } from '@/components/ui/primitives';

export default function ForgotPasswordPage() {
  const [email, setEmail] = useState('');
  const [sent, setSent] = useState(false);

  const [error, setError] = useState('');
  const [session, setSession] = useState<{ access_token: string; refresh_token: string } | null>(
    null,
  );
  const [busy, setBusy] = useState(false);
  useEffect(() => {
    const params = new URLSearchParams(location.hash.slice(1));
    const access_token = params.get('access_token'),
      refresh_token = params.get('refresh_token');
    if (params.get('type') === 'recovery' && access_token && refresh_token)
      setSession({ access_token, refresh_token });
    if (params.has('error')) setError('This link has expired. Please request another.');
    if (location.hash) history.replaceState(null, '', location.pathname);
  }, []);
  async function handleSubmit(e: React.FormEvent) {
    e.preventDefault();
    setError('');
    setBusy(true);
    try {
      if (session) {
        await apiFetch('/auth/reset-password', {
          method: 'POST',
          body: JSON.stringify({
            ...session,
            password: new FormData(e.currentTarget as HTMLFormElement).get('password'),
          }),
        });
      } else
        await apiFetch('/auth/recover', {
          method: 'POST',
          body: JSON.stringify({ email: email.trim() }),
        });
      setSent(true);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Recovery failed.');
    } finally {
      setBusy(false);
    }
  }

  return (
    <div className="auth-screen flex min-h-screen items-center justify-center bg-slate-50 px-4 dark:bg-slate-950">
      <Card className="w-full max-w-md space-y-5">
        <h1 className="text-xl font-bold">Reset Password</h1>
        <p className="text-sm text-slate-600 dark:text-slate-400">
          {session
            ? 'Choose a new password with at least 8 characters.'
            : 'Enter your email to request a password reset link.'}
        </p>
        {error && (
          <p role="alert" className="text-sm text-red-600">
            {error}
          </p>
        )}
        {sent ? (
          <div className="rounded-lg bg-emerald-50 p-3 text-sm text-emerald-800 dark:bg-emerald-950/40 dark:text-emerald-300">
            {session
              ? 'Password updated. You can sign in now.'
              : `If an account exists for ${email}, check your inbox for recovery instructions.`}
          </div>
        ) : (
          <form onSubmit={handleSubmit} className="space-y-4">
            {session ? (
              <Input
                name="password"
                type="password"
                autoComplete="new-password"
                required
                minLength={8}
                maxLength={128}
                placeholder="New password"
                aria-label="New password"
              />
            ) : (
              <Input
                type="email"
                required
                value={email}
                onChange={(e) => setEmail(e.target.value)}
                placeholder="you@example.com"
              />
            )}
            <Button disabled={busy} type="submit" className="w-full">
              {busy ? 'Please wait…' : session ? 'Save new password' : 'Send reset instructions'}
            </Button>
          </form>
        )}
        <Link href="/login" className="block text-center text-xs text-sky-600 hover:underline">
          Back to Sign In
        </Link>
      </Card>
    </div>
  );
}
