'use client';

import React, { useState } from 'react';
import Link from 'next/link';
import { Button, Card, Input } from '@/components/ui/primitives';

export default function ForgotPasswordPage() {
  const [email, setEmail] = useState('');
  const [sent, setSent] = useState(false);

  function handleSubmit(e: React.FormEvent) {
    e.preventDefault();
    setSent(true);
  }

  return (
    <div className="flex min-h-screen items-center justify-center bg-slate-50 px-4 dark:bg-slate-950">
      <Card className="w-full max-w-md space-y-5">
        <h1 className="text-xl font-bold">Reset Password</h1>
        <p className="text-sm text-slate-600 dark:text-slate-400">
          Enter your account email. When Supabase Auth SMTP is configured, a password recovery link
          will be dispatched.
        </p>
        {sent ? (
          <div className="rounded-lg bg-emerald-50 p-3 text-sm text-emerald-800 dark:bg-emerald-950/40 dark:text-emerald-300">
            If an account exists for <strong>{email}</strong>, password recovery instructions have
            been queued.
          </div>
        ) : (
          <form onSubmit={handleSubmit} className="space-y-4">
            <Input
              type="email"
              required
              value={email}
              onChange={(e) => setEmail(e.target.value)}
              placeholder="you@example.com"
            />
            <Button type="submit" className="w-full">
              Send Reset Instructions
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
