'use client';

import React, { useState } from 'react';
import Link from 'next/link';
import { useRouter } from 'next/navigation';
import { ShieldCheck, Eye, EyeOff } from 'lucide-react';
import { useAuth } from '@/lib/auth-context';
import { Button, Card, Input } from '@/components/ui/primitives';

export default function SignupPage() {
  const { signup } = useAuth();
  const router = useRouter();
  const [fullName, setFullName] = useState('');
  const [email, setEmail] = useState('');
  const [visible, setVisible] = useState(false);
  const [password, setPassword] = useState('');
  const [error, setError] = useState<string | null>(null);
  const [submitting, setSubmitting] = useState(false);

  async function handleSubmit(e: React.FormEvent) {
    e.preventDefault();
    setError(null);
    setSubmitting(true);
    try {
      await signup(email.trim(), password, fullName || undefined);
      const product = sessionStorage.getItem('pt_pending_url');
      sessionStorage.removeItem('pt_pending_url');
      router.replace(product ? `/analyze?url=${encodeURIComponent(product)}` : '/dashboard');
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Unable to create account');
    } finally {
      setSubmitting(false);
    }
  }

  return (
    <div className="auth-screen flex min-h-screen items-center justify-center bg-slate-50 px-4 dark:bg-slate-950">
      <Card className="w-full max-w-md space-y-6">
        <div className="space-y-1 text-center">
          <Link href="/" className="brand">
            <ShieldCheck aria-hidden="true" />
            ProductTruth AI
          </Link>
          <h1 className="text-2xl font-bold">Create your account</h1>
          <p className="text-xs text-slate-500">Start analyzing product evidence reliably</p>
        </div>
        <form onSubmit={handleSubmit} className="space-y-4">
          <div className="space-y-1">
            <label className="text-sm font-medium" htmlFor="signup-name">
              Full Name
            </label>
            <Input
              id="signup-name"
              value={fullName}
              onChange={(e) => setFullName(e.target.value)}
              placeholder="Alex Morgan"
            />
          </div>
          <div className="space-y-1">
            <label className="text-sm font-medium" htmlFor="signup-email">
              Email
            </label>
            <Input
              id="signup-email"
              type="email"
              autoComplete="email"
              required
              value={email}
              onChange={(e) => setEmail(e.target.value)}
              placeholder="you@example.com"
            />
          </div>
          <div className="space-y-1">
            <label className="text-sm font-medium" htmlFor="signup-password">
              Password (min 8 characters)
            </label>
            <div className="relative">
              <Input
                className="pr-12"
                id="signup-password"
                type={visible ? 'text' : 'password'}
                maxLength={128}
                autoComplete="new-password"
                required
                minLength={8}
                value={password}
                onChange={(e) => setPassword(e.target.value)}
                placeholder="••••••••"
              />
              <button
                type="button"
                aria-label={visible ? 'Hide password' : 'Show password'}
                className="absolute top-0 right-0 px-3 text-slate-500"
                onClick={() => setVisible(!visible)}
              >
                {visible ? <EyeOff size={18} /> : <Eye size={18} />}
              </button>
            </div>
          </div>
          {error && (
            <div
              role="alert"
              className="rounded-lg bg-red-50 p-3 text-xs text-red-700 dark:bg-red-950/40 dark:text-red-300"
            >
              {error}
            </div>
          )}
          <Button type="submit" className="w-full" disabled={submitting}>
            {submitting ? 'Creating account...' : 'Create Account'}
          </Button>
        </form>
        <p className="text-center text-xs text-slate-500">
          Already have an account?{' '}
          <Link href="/login" className="font-medium text-sky-600 hover:underline">
            Sign In
          </Link>
        </p>
      </Card>
    </div>
  );
}
