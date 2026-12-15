import React, { useState } from 'react';
import { Lock, ShieldCheck } from 'lucide-react';

interface AdminLoginViewProps {
  authConfigured: boolean;
  busy: boolean;
  error: string | null;
  onLogin: (email: string, password: string) => void;
}

export const AdminLoginView: React.FC<AdminLoginViewProps> = ({
  authConfigured,
  busy,
  error,
  onLogin,
}) => {
  const [email, setEmail] = useState('admin@kikimootv.local');
  const [password, setPassword] = useState('');

  const handleSubmit = (e: React.FormEvent) => {
    e.preventDefault();
    if (!email.trim() || !password) return;
    onLogin(email.trim(), password);
  };

  return (
    <div className="min-h-screen bg-slate-50 flex items-center justify-center px-4 py-10">
      <div className="w-full max-w-md bg-white border border-slate-200 rounded-2xl p-8 shadow-xs space-y-6">
        <div className="space-y-2">
          <div className="inline-flex items-center gap-2 px-2.5 py-1 rounded-full bg-slate-900 text-white text-xs font-medium">
            <Lock className="w-3.5 h-3.5" />
            Admin-Only Access
          </div>
          <h1 className="text-xl font-bold text-slate-900 tracking-tight">
            KikiMooTv Studio Control
          </h1>
          <p className="text-xs text-slate-600 leading-relaxed">
            Strict role-based access control is enforced. Only an authenticated{' '}
            <span className="font-semibold text-slate-800">admin</span> can access the panel. Aggressive login attempts or request floods immediately block both the IP and email.
          </p>
        </div>

        {!authConfigured && (
          <div className="rounded-xl border border-amber-200 bg-amber-50 p-3.5 text-xs text-amber-900">
            Server admin credentials are not configured. Set{' '}
            <code className="font-mono">ADMIN_PASSWORD_HASH</code> and{' '}
            <code className="font-mono">ADMIN_EMAIL</code> in{' '}
            <code className="font-mono">.env</code> and restart the server.
          </div>
        )}

        {error && (
          <div
            role="alert"
            className="rounded-xl border border-red-200 bg-red-50 px-3.5 py-2.5 text-xs text-red-800"
          >
            {error}
          </div>
        )}

        <form onSubmit={handleSubmit} className="space-y-4">
          <div>
            <label htmlFor="admin-email" className="block text-xs font-medium text-slate-700 mb-1.5">
              Admin Email or Username
            </label>
            <input
              id="admin-email"
              type="text"
              required
              autoComplete="username"
              value={email}
              onChange={(e) => setEmail(e.target.value)}
              placeholder="admin@kikimootv.local"
              className="w-full rounded-lg border border-slate-300 px-3.5 py-2.5 text-sm text-slate-900 focus:border-slate-900 focus:outline-none"
            />
          </div>

          <div>
            <label htmlFor="admin-password" className="block text-xs font-medium text-slate-700 mb-1.5">
              Admin Password
            </label>
            <input
              id="admin-password"
              type="password"
              required
              autoComplete="current-password"
              value={password}
              onChange={(e) => setPassword(e.target.value)}
              placeholder="Enter admin password..."
              className="w-full rounded-lg border border-slate-300 px-3.5 py-2.5 text-sm text-slate-900 focus:border-slate-900 focus:outline-none"
            />
          </div>

          <button
            type="submit"
            disabled={busy || !authConfigured}
            className="w-full inline-flex items-center justify-center gap-2 px-4 py-2.5 rounded-lg bg-slate-900 text-white text-sm font-medium hover:bg-slate-800 disabled:opacity-50"
          >
            <ShieldCheck className="w-4 h-4" />
            {busy ? 'Verifying Admin Session...' : 'Sign In as Admin'}
          </button>
        </form>

        <div className="pt-4 border-t border-slate-100 text-[11px] text-slate-500 space-y-1">
          <p>
            Guardrails: scrypt + constant-time verification · HttpOnly HMAC cookie · CSRF token · Auto-block IP, email &amp; client fingerprint on 3 failed attempts or request floods
          </p>
        </div>
      </div>
    </div>
  );
};
