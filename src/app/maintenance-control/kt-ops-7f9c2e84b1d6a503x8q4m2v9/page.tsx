'use client';

import React, { useState, useEffect } from 'react';

const SECRET_API_ENDPOINT = '/api/maintenance-control/kt-ops-7f9c2e84b1d6a503x8q4m2v9';

export default function MaintenanceControlPage() {
  const [loading, setLoading] = useState(true);
  const [submitting, setSubmitting] = useState(false);
  const [authenticated, setAuthenticated] = useState(false);
  const [adminUser, setAdminUser] = useState<{ name?: string; role?: string } | null>(null);
  const [isActive, setIsActive] = useState(false);
  const [lastUpdated, setLastUpdated] = useState<string | null>(null);
  
  // Auth Form State
  const [mobile, setMobile] = useState('');
  const [pin, setPin] = useState('');
  const [authError, setAuthError] = useState<string | null>(null);
  const [authSubmitting, setAuthSubmitting] = useState(false);

  // Modal / Feedback State
  const [showConfirmModal, setShowConfirmModal] = useState(false);
  const [feedback, setFeedback] = useState<{ type: 'success' | 'error'; message: string } | null>(null);

  // 1. Fetch initial status & auth check
  const fetchStatus = async () => {
    try {
      setLoading(true);
      const res = await fetch(SECRET_API_ENDPOINT, {
        method: 'GET',
        cache: 'no-store',
      });
      const data = await res.json();
      if (res.ok) {
        setIsActive(!!data.active);
        setLastUpdated(data.timestamp || null);
        setAuthenticated(!!data.authenticated);
        if (data.user) {
          setAdminUser(data.user);
        }
      } else {
        setFeedback({ type: 'error', message: data.error || 'Failed to load maintenance status.' });
      }
    } catch (err: any) {
      setFeedback({ type: 'error', message: err.message || 'Network error fetching status.' });
    } finally {
      setLoading(false);
    }
  };

  useEffect(() => {
    fetchStatus();
  }, []);

  // 2. Handle In-Page Staff Login
  const handleLogin = async (e: React.FormEvent) => {
    e.preventDefault();
    setAuthError(null);
    setAuthSubmitting(true);

    try {
      const res = await fetch(SECRET_API_ENDPOINT, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ action: 'LOGIN', mobile, pin }),
      });
      const data = await res.json();
      if (res.ok && data.success) {
        setAuthenticated(true);
        setAdminUser(data.user);
        setFeedback({ type: 'success', message: 'Staff verification successful.' });
        fetchStatus();
      } else {
        setAuthError(data.error || 'Verification failed. Administrator privileges required.');
      }
    } catch (err: any) {
      setAuthError(err.message || 'Network error during authentication.');
    } finally {
      setAuthSubmitting(false);
    }
  };

  // 3. Handle State Toggle (Enable / Disable)
  const handleToggle = async () => {
    setShowConfirmModal(false);
    setSubmitting(true);
    setFeedback(null);

    const action = isActive ? 'DISABLE' : 'ENABLE';

    try {
      const res = await fetch(SECRET_API_ENDPOINT, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ action }),
      });
      const data = await res.json();

      if (res.ok && data.success) {
        setIsActive(data.active);
        setLastUpdated(data.timestamp || new Date().toISOString());
        setFeedback({
          type: 'success',
          message: data.active
            ? 'Maintenance Mode has been ENABLED. Public website is now blocked.'
            : 'Maintenance Mode has been DISABLED. Normal public access is restored.',
        });
      } else {
        setFeedback({
          type: 'error',
          message: data.error || 'Failed to update maintenance mode. Previous state preserved.',
        });
      }
    } catch (err: any) {
      setFeedback({
        type: 'error',
        message: err.message || 'Network error while attempting state change.',
      });
    } finally {
      setSubmitting(false);
    }
  };

  const formatTimestamp = (ts: string | null) => {
    if (!ts) return 'Not recorded';
    try {
      const d = new Date(ts);
      return d.toLocaleString('en-IN', {
        timeZone: 'Asia/Kolkata',
        dateStyle: 'medium',
        timeStyle: 'medium',
      }) + ' IST';
    } catch {
      return ts;
    }
  };

  if (loading) {
    return (
      <div className="min-h-screen bg-slate-50 flex items-center justify-center p-4 font-sans text-slate-800">
        <div className="flex items-center gap-3 bg-white px-6 py-4 rounded-xl shadow-sm border border-slate-200">
          <div className="w-5 h-5 border-2 border-slate-300 border-t-indigo-700 rounded-full animate-spin"></div>
          <span className="text-sm font-medium text-slate-600">Verifying security context...</span>
        </div>
      </div>
    );
  }

  return (
    <div className="min-h-screen bg-slate-50 flex items-center justify-center p-4 font-sans text-slate-800">
      <div className="w-full max-w-lg bg-white rounded-2xl shadow-lg border border-slate-200 overflow-hidden">
        {/* Header */}
        <div className="bg-[#1A2766] px-6 py-5 text-white flex items-center justify-between">
          <div>
            <div className="text-xs uppercase tracking-wider font-semibold text-slate-300">Kamna Traders ERP</div>
            <h1 className="text-lg font-bold">Maintenance Mode Control</h1>
          </div>
          <div className="h-9 w-9 rounded-lg bg-white/10 flex items-center justify-center font-bold text-xs">
            OPS
          </div>
        </div>

        <div className="p-6">
          {/* Feedback Alert */}
          {feedback && (
            <div
              className={`mb-5 p-4 rounded-xl text-sm font-medium border flex items-start justify-between ${
                feedback.type === 'success'
                  ? 'bg-emerald-50 text-emerald-800 border-emerald-200'
                  : 'bg-red-50 text-red-800 border-red-200'
              }`}
            >
              <span>{feedback.message}</span>
              <button
                onClick={() => setFeedback(null)}
                className="ml-3 text-slate-400 hover:text-slate-600 font-bold"
              >
                &times;
              </button>
            </div>
          )}

          {/* Unauthenticated View: In-Page Staff PIN Login */}
          {!authenticated ? (
            <div>
              <div className="mb-5 text-center">
                <div className="inline-flex h-12 w-12 items-center justify-center rounded-full bg-amber-50 text-amber-600 mb-2">
                  <svg className="w-6 h-6" fill="none" stroke="currentColor" viewBox="0 0 24 24">
                    <path strokeLinecap="round" strokeLinejoin="round" strokeWidth="2" d="M12 15v2m-6 4h12a2 2 0 002-2v-6a2 2 0 00-2-2H6a2 2 0 00-2 2v6a2 2 0 002 2zm10-10V7a4 4 0 00-8 0v4h8z" />
                  </svg>
                </div>
                <h2 className="text-base font-bold text-slate-900">Administrator Verification Required</h2>
                <p className="text-xs text-slate-500 mt-1">
                  Authenticate with authorized administrator credentials to manage maintenance mode.
                </p>
              </div>

              {authError && (
                <div className="mb-4 p-3 bg-red-50 border border-red-200 text-red-700 text-xs rounded-lg font-medium">
                  {authError}
                </div>
              )}

              <form onSubmit={handleLogin} className="space-y-4">
                <div>
                  <label className="block text-xs font-semibold text-slate-700 uppercase tracking-wider mb-1">
                    Mobile Number
                  </label>
                  <input
                    type="tel"
                    required
                    value={mobile}
                    onChange={(e) => setMobile(e.target.value)}
                    placeholder="Enter 10-digit mobile"
                    className="w-full px-3.5 py-2.5 bg-slate-50 border border-slate-300 rounded-lg text-sm focus:outline-none focus:ring-2 focus:ring-indigo-600 focus:bg-white transition"
                  />
                </div>

                <div>
                  <label className="block text-xs font-semibold text-slate-700 uppercase tracking-wider mb-1">
                    Staff PIN
                  </label>
                  <input
                    type="password"
                    required
                    value={pin}
                    onChange={(e) => setPin(e.target.value)}
                    placeholder="Enter PIN"
                    className="w-full px-3.5 py-2.5 bg-slate-50 border border-slate-300 rounded-lg text-sm focus:outline-none focus:ring-2 focus:ring-indigo-600 focus:bg-white transition"
                  />
                </div>

                <button
                  type="submit"
                  disabled={authSubmitting}
                  className="w-full py-2.5 px-4 bg-[#1A2766] hover:bg-[#141F52] text-white font-semibold rounded-lg text-sm shadow transition disabled:opacity-50"
                >
                  {authSubmitting ? 'Verifying...' : 'Verify & Access Controls'}
                </button>
              </form>
            </div>
          ) : (
            /* Authenticated View: Maintenance Controls */
            <div>
              {/* Operator info */}
              <div className="flex items-center justify-between pb-4 mb-5 border-b border-slate-100 text-xs text-slate-500">
                <span>
                  Operator: <strong className="text-slate-800">{adminUser?.name || 'Administrator'}</strong>
                </span>
                <span className="bg-slate-100 px-2.5 py-0.5 rounded font-mono font-medium text-slate-700">
                  {adminUser?.role || 'ADMIN'}
                </span>
              </div>

              {/* Status Display Card */}
              <div
                className={`p-5 rounded-xl border text-center transition mb-6 ${
                  isActive
                    ? 'bg-red-50/80 border-red-200'
                    : 'bg-emerald-50/80 border-emerald-200'
                }`}
              >
                <div className="text-xs uppercase tracking-wider font-bold mb-2 text-slate-500">
                  Current Production State
                </div>

                <div className="inline-flex items-center gap-2.5 px-4 py-1.5 rounded-full font-bold text-sm tracking-wide mb-2 shadow-sm bg-white border">
                  <span
                    className={`h-2.5 w-2.5 rounded-full ${
                      isActive ? 'bg-red-600 animate-pulse' : 'bg-emerald-600'
                    }`}
                  ></span>
                  <span className={isActive ? 'text-red-700' : 'text-emerald-700'}>
                    {isActive ? 'MAINTENANCE MODE ACTIVE' : 'NORMAL MODE ACTIVE'}
                  </span>
                </div>

                <p className="text-xs text-slate-600 mt-2">
                  {isActive
                    ? 'Public ERP website is blocked and displaying the maintenance page.'
                    : 'Public ERP website is fully accessible to all users.'}
                </p>

                <div className="text-[11px] text-slate-500 mt-3 pt-3 border-t border-slate-200/60">
                  Last Updated: <strong>{formatTimestamp(lastUpdated)}</strong>
                </div>
              </div>

              {/* Action Button */}
              <div>
                {isActive ? (
                  <button
                    onClick={() => setShowConfirmModal(true)}
                    disabled={submitting}
                    className="w-full py-3 px-4 bg-emerald-600 hover:bg-emerald-700 active:bg-emerald-800 text-white font-bold rounded-xl shadow-md transition disabled:opacity-50 text-sm flex items-center justify-center gap-2"
                  >
                    {submitting ? 'Updating...' : 'Disable Maintenance'}
                  </button>
                ) : (
                  <button
                    onClick={() => setShowConfirmModal(true)}
                    disabled={submitting}
                    className="w-full py-3 px-4 bg-[#AE1B1E] hover:bg-[#931518] active:bg-[#781114] text-white font-bold rounded-xl shadow-md transition disabled:opacity-50 text-sm flex items-center justify-center gap-2"
                  >
                    {submitting ? 'Updating...' : 'Enable Maintenance'}
                  </button>
                )}
              </div>

              {/* Technical Notice */}
              <div className="mt-6 pt-4 border-t border-slate-100 text-[11px] text-slate-400 space-y-1">
                <div>• Background operations (crons, PM2, Zoho sync) continue running in both states.</div>
                <div>• Emergency SSH rollback: <code className="text-slate-600">./maintenance-mode.sh off</code></div>
              </div>
            </div>
          )}
        </div>
      </div>

      {/* Confirmation Dialog */}
      {showConfirmModal && (
        <div className="fixed inset-0 z-50 bg-black/40 backdrop-blur-sm flex items-center justify-center p-4">
          <div className="bg-white rounded-2xl max-w-sm w-full p-6 shadow-2xl border border-slate-200">
            <h3 className="text-base font-bold text-slate-900 mb-2">
              {isActive ? 'Confirm Disable Maintenance' : 'Confirm Enable Maintenance'}
            </h3>
            <p className="text-xs text-slate-600 mb-6 leading-relaxed">
              {isActive
                ? 'Are you sure you want to disable Maintenance Mode and restore public website access?'
                : 'Are you sure you want to enable Maintenance Mode? Public visitors will temporarily lose access to the ERP website.'}
            </p>
            <div className="flex items-center gap-3">
              <button
                onClick={() => setShowConfirmModal(false)}
                className="flex-1 py-2 px-3 border border-slate-300 rounded-lg text-xs font-semibold text-slate-700 hover:bg-slate-50 transition"
              >
                Cancel
              </button>
              <button
                onClick={handleToggle}
                className={`flex-1 py-2 px-3 rounded-lg text-xs font-semibold text-white transition ${
                  isActive ? 'bg-emerald-600 hover:bg-emerald-700' : 'bg-[#AE1B1E] hover:bg-[#931518]'
                }`}
              >
                Confirm
              </button>
            </div>
          </div>
        </div>
      )}
    </div>
  );
}
