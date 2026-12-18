import React, { useEffect, useState } from 'react';
import { Link, useLocation } from 'react-router-dom';
import { useAuth } from '../context/AuthContext';
import { api } from '../services/api';

const EVENT_OPTIONS = [
  'campaign.funded',
  'contribution.received',
  'milestone.approved',
  'withdrawal.completed',
];

const SCOPE_OPTIONS = ['read', 'write', 'withdrawals', 'developer', 'full'];

const CREDENTIAL_TIMEOUT_MS = 60000;
const HIGH_PRIVILEGE_SCOPES = ['withdrawals', 'full'];
const DELIVERY_PAGE_SIZE = 10;

export default function Developer() {
  const { user } = useAuth();
  const location = useLocation();
  const [keys, setKeys] = useState([]);
  const [hooks, setHooks] = useState([]);
  const [deliveries, setDeliveries] = useState([]);
  const [deliverySearch, setDeliverySearch] = useState('');
  const [deliveryStatus, setDeliveryStatus] = useState('');
  const [deliveryPage, setDeliveryPage] = useState(0);
  const [error, setError] = useState('');
  const [newKeyLabel, setNewKeyLabel] = useState('Integration');
  const [newKeyScopes, setNewKeyScopes] = useState(['read']);
  const [revealedKey, setRevealedKey] = useState('');
  const [hookUrl, setHookUrl] = useState('');
  const [hookEvents, setHookEvents] = useState(['contribution.received']);
  const [revealedSecret, setRevealedSecret] = useState('');
  const [loading, setLoading] = useState(true);

  async function refresh() {
    setError('');
    try {
      const [k, h, d] = await Promise.all([
        api.listApiKeys(),
        api.listWebhooks(),
        api.listWebhookDeliveries({ limit: 80 }),
      ]);
      setKeys(k);
      setHooks(h);
      setDeliveries(d);
    } catch (e) {
      setError(e.message || 'Failed to load');
    } finally {
      setLoading(false);
    }
  }

  useEffect(() => {
    if (!user) return;
    refresh();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [user?.id]);

  useEffect(() => {
    setDeliveryPage(0);
  }, [deliverySearch, deliveryStatus]);

  // Auto-hide one-time credentials after a timeout
  useEffect(() => {
    if (!revealedKey) return undefined;
    const t = setTimeout(() => setRevealedKey(''), CREDENTIAL_TIMEOUT_MS);
    return () => clearTimeout(t);
  }, [revealedKey]);

  useEffect(() => {
    if (!revealedSecret) return undefined;
    const t = setTimeout(() => setRevealedSecret(''), CREDENTIAL_TIMEOUT_MS);
    return () => clearTimeout(t);
  }, [revealedSecret]);

  if (!user) {
    return (
      <main className="container" style={{ paddingTop: '4rem', maxWidth: '720px' }}>
        <p>
          <Link to="/login" state={{ from: location.pathname + location.search }}>
            Log in
          </Link>{' '}
          to manage API keys and webhooks.
        </p>
      </main>
    );
  }

  async function createKey(e) {
    e.preventDefault();
    setRevealedKey('');
    setError('');
    try {
      const res = await api.createApiKey({ label: newKeyLabel, scopes: newKeyScopes });
      setRevealedKey(res.api_key);
      await refresh();
    } catch (err) {
      setError(err.message);
    }
  }

  async function revokeKey(id) {
    if (!confirm('Revoke this API key?')) return;
    setError('');
    try {
      await api.deleteApiKey(id);
      await refresh();
    } catch (err) {
      setError(err.message);
    }
  }

  async function createHook(e) {
    e.preventDefault();
    setRevealedSecret('');
    setError('');
    try {
      const res = await api.createWebhook({ url: hookUrl, events: hookEvents });
      setRevealedSecret(res.secret);
      setHookUrl('');
      await refresh();
    } catch (err) {
      setError(err.message);
    }
  }

  async function revokeHook(id) {
    if (!confirm('Remove this webhook endpoint?')) return;
    setError('');
    try {
      await api.deleteWebhook(id);
      await refresh();
    } catch (err) {
      setError(err.message);
    }
  }

  function toggleEvent(ev) {
    setHookEvents((cur) => (cur.includes(ev) ? cur.filter((x) => x !== ev) : [...cur, ev]));
  }

  function toggleScope(sc) {
    setNewKeyScopes((cur) => (cur.includes(sc) ? cur.filter((x) => x !== sc) : [...cur, sc]));
  }

  const filteredDeliveries = deliveries.filter(
    (delivery) =>
      (!deliveryStatus || delivery.status === deliveryStatus) &&
      (!deliverySearch.trim() ||
        [delivery.event_type, delivery.status, delivery.last_error, delivery.webhook_url].some(
          (value) =>
            String(value || '')
              .toLowerCase()
              .includes(deliverySearch.trim().toLowerCase())
        ))
  );
  const deliveryPageCount = Math.ceil(filteredDeliveries.length / DELIVERY_PAGE_SIZE);
  const paginatedDeliveries = filteredDeliveries.slice(
    deliveryPage * DELIVERY_PAGE_SIZE,
    (deliveryPage + 1) * DELIVERY_PAGE_SIZE
  );

  return (
    <main
      className="container"
      style={{ paddingTop: '3rem', paddingBottom: '4rem', maxWidth: '900px' }}
    >
      <h1 style={{ fontSize: '1.75rem', fontWeight: 800, marginBottom: '0.35rem' }}>Developer</h1>
      <p style={{ color: 'var(--color-text-hint)', marginBottom: '2rem', fontSize: '0.95rem' }}>
        API keys and webhooks for integrating CrowdPay as a funding backend. See{' '}
        <code style={{ fontSize: '0.85rem' }}>backend/docs/webhooks-integration.md</code> for HMAC
        verification.
      </p>
      {error && <p style={{ color: 'var(--color-status-error)', marginBottom: '1rem' }}>{error}</p>}
      {loading && <p style={{ color: 'var(--color-text-hint)' }}>Loading…</p>}

      <section style={{ marginBottom: '2.5rem' }}>
        <h2 style={{ fontSize: '1.15rem', fontWeight: 700, marginBottom: '0.75rem' }}>API keys</h2>
        {revealedKey && (
          <div
            style={{
              background: 'var(--color-warning-bg)',
              border: '1px solid var(--color-warning-border)',
              padding: '0.85rem',
              borderRadius: 8,
              marginBottom: '1rem',
            }}
          >
            <strong>Copy now (hidden automatically in 60s):</strong>
            <pre style={{ margin: '0.5rem 0 0', wordBreak: 'break-all', fontSize: '0.8rem' }}>
              {revealedKey}
            </pre>
            <button
              type="button"
              className="btn-secondary"
              style={{ marginTop: '0.5rem', padding: '0.25rem 0.6rem', fontSize: '0.8rem' }}
              onClick={() => setRevealedKey('')}
            >
              I've saved this
            </button>
          </div>
        )}
        <form
          onSubmit={createKey}
          style={{
            display: 'flex',
            flexWrap: 'wrap',
            gap: '0.5rem',
            alignItems: 'center',
            marginBottom: '1rem',
          }}
        >
          <input
            value={newKeyLabel}
            onChange={(e) => setNewKeyLabel(e.target.value)}
            placeholder="Label"
            style={{ minWidth: '160px' }}
          />
          <span style={{ fontSize: '0.85rem', color: 'var(--color-text-secondary)' }}>Scopes:</span>
          {SCOPE_OPTIONS.map((sc) => (
            <label
              key={sc}
              style={{ fontSize: '0.85rem', display: 'flex', alignItems: 'center', gap: '0.25rem' }}
            >
              <input
                type="checkbox"
                checked={newKeyScopes.includes(sc)}
                onChange={() => toggleScope(sc)}
              />
              {sc}
            </label>
          ))}
          {newKeyScopes.some((s) => HIGH_PRIVILEGE_SCOPES.includes(s)) && (
            <span
              role="alert"
              style={{ flexBasis: '100%', fontSize: '0.8rem', color: 'var(--color-status-error)' }}
            >
              Warning: withdrawals/full scopes allow moving funds. Only enable them if this key
              truly needs that access.
            </span>
          )}
          <button type="submit" className="btn-primary" style={{ padding: '0.45rem 0.9rem' }}>
            Create key
          </button>
        </form>
        <table style={{ width: '100%', borderCollapse: 'collapse', fontSize: '0.9rem' }}>
          <thead>
            <tr style={{ textAlign: 'left', borderBottom: '1px solid var(--color-border-light)' }}>
              <th style={{ padding: '0.4rem' }}>Label</th>
              <th>Prefix</th>
              <th>Scopes</th>
              <th>Last used</th>
              <th />
            </tr>
          </thead>
          <tbody>
            {keys
              .filter((k) => !k.revoked_at)
              .map((k) => (
                <tr key={k.id} style={{ borderBottom: '1px solid var(--color-border-lighter)' }}>
                  <td style={{ padding: '0.45rem' }}>{k.label}</td>
                  <td>
                    <code>{k.key_prefix}</code>
                  </td>
                  <td>{(k.scopes || []).join(', ')}</td>
                  <td style={{ color: 'var(--color-text-hint)' }}>
                    {k.last_used_at ? new Date(k.last_used_at).toLocaleString() : '—'}
                  </td>
                  <td>
                    <button
                      type="button"
                      className="btn-secondary"
                      style={{ padding: '0.25rem 0.5rem', fontSize: '0.8rem' }}
                      onClick={() => revokeKey(k.id)}
                    >
                      Revoke
                    </button>
                  </td>
                </tr>
              ))}
          </tbody>
        </table>
      </section>

      <section style={{ marginBottom: '2.5rem' }}>
        <h2 style={{ fontSize: '1.15rem', fontWeight: 700, marginBottom: '0.75rem' }}>Webhooks</h2>
        {revealedSecret && (
          <div
            style={{
              background: 'var(--color-warning-bg)',
              border: '1px solid var(--color-warning-border)',
              padding: '0.85rem',
              borderRadius: 8,
              marginBottom: '1rem',
            }}
          >
            <strong>Signing secret (copy once, hidden automatically in 60s):</strong>
            <pre style={{ margin: '0.5rem 0 0', wordBreak: 'break-all', fontSize: '0.8rem' }}>
              {revealedSecret}
            </pre>
            <button
              type="button"
              className="btn-secondary"
              style={{ marginTop: '0.5rem', padding: '0.25rem 0.6rem', fontSize: '0.8rem' }}
              onClick={() => setRevealedSecret('')}
            >
              I've saved this
            </button>
          </div>
        )}
        <form
          onSubmit={createHook}
          style={{
            display: 'flex',
            flexDirection: 'column',
            gap: '0.65rem',
            maxWidth: '520px',
            marginBottom: '1rem',
          }}
        >
          <input
            value={hookUrl}
            onChange={(e) => setHookUrl(e.target.value)}
            placeholder="https://example.com/crowdpay-webhook"
            required
          />
          <div style={{ display: 'flex', flexWrap: 'wrap', gap: '0.5rem' }}>
            {EVENT_OPTIONS.map((ev) => (
              <label
                key={ev}
                style={{
                  fontSize: '0.85rem',
                  display: 'flex',
                  alignItems: 'center',
                  gap: '0.25rem',
                }}
              >
                <input
                  type="checkbox"
                  checked={hookEvents.includes(ev)}
                  onChange={() => toggleEvent(ev)}
                />
                {ev}
              </label>
            ))}
          </div>
          <button
            type="submit"
            className="btn-primary"
            style={{ padding: '0.5rem 1rem', alignSelf: 'flex-start' }}
          >
            Add endpoint
          </button>
        </form>
        <ul style={{ listStyle: 'none', padding: 0, margin: 0 }}>
          {hooks
            .filter((h) => !h.revoked_at)
            .map((h) => (
              <li
                key={h.id}
                style={{
                  padding: '0.5rem 0',
                  borderBottom: '1px solid var(--color-border-lighter)',
                  display: 'flex',
                  justifyContent: 'space-between',
                  gap: '1rem',
                  flexWrap: 'wrap',
                }}
              >
                <div>
                  <div style={{ fontWeight: 600 }}>{h.url}</div>
                  <div style={{ fontSize: '0.8rem', color: 'var(--color-text-hint)' }}>
                    {(h.events || []).join(', ')} · {h.secret_hint}
                  </div>
                </div>
                <button
                  type="button"
                  className="btn-secondary"
                  style={{ padding: '0.25rem 0.5rem', fontSize: '0.8rem' }}
                  onClick={() => revokeHook(h.id)}
                >
                  Remove
                </button>
              </li>
            ))}
        </ul>
      </section>

      <section>
        <h2 style={{ fontSize: '1.15rem', fontWeight: 700, marginBottom: '0.75rem' }}>
          Webhook delivery log
        </h2>
        <div
          style={{
            display: 'flex',
            gap: '0.75rem',
            flexWrap: 'wrap',
            marginBottom: '1rem',
          }}
        >
          <input
            type="search"
            aria-label="Search webhook deliveries"
            placeholder="Search deliveries"
            value={deliverySearch}
            onChange={(e) => setDeliverySearch(e.target.value)}
            style={{ flex: '1 1 220px' }}
          />
          <select
            aria-label="Filter webhook deliveries by status"
            value={deliveryStatus}
            onChange={(e) => setDeliveryStatus(e.target.value)}
            style={{ width: 'auto' }}
          >
            <option value="">All statuses</option>
            <option value="success">Success</option>
            <option value="failed">Failed</option>
            <option value="pending">Pending</option>
          </select>
        </div>
        <div style={{ overflowX: 'auto' }}>
          <table style={{ width: '100%', borderCollapse: 'collapse', fontSize: '0.82rem' }}>
            <thead>
              <tr
                style={{ textAlign: 'left', borderBottom: '1px solid var(--color-border-light)' }}
              >
                <th style={{ padding: '0.35rem' }}>Time</th>
                <th>Event</th>
                <th>Status</th>
                <th>HTTP</th>
                <th>Attempts</th>
                <th>Error</th>
              </tr>
            </thead>
            <tbody>
              {paginatedDeliveries.map((d) => (
                <tr key={d.id} style={{ borderBottom: '1px solid var(--color-border-lightest)' }}>
                  <td style={{ padding: '0.35rem', whiteSpace: 'nowrap' }}>
                    {new Date(d.created_at).toLocaleString()}
                  </td>
                  <td>{d.event_type}</td>
                  <td>{d.status}</td>
                  <td>{d.response_status ?? '—'}</td>
                  <td>{d.attempt_count}</td>
                  <td
                    style={{ maxWidth: '220px', overflow: 'hidden', textOverflow: 'ellipsis' }}
                    title={d.last_error || ''}
                  >
                    {d.last_error || '—'}
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
        {deliveryPageCount > 1 && (
          <div
            style={{
              display: 'flex',
              justifyContent: 'space-between',
              alignItems: 'center',
              gap: '0.75rem',
              marginTop: '0.75rem',
            }}
          >
            <span style={{ fontSize: '0.82rem', color: 'var(--color-text-hint)' }}>
              Showing {deliveryPage * DELIVERY_PAGE_SIZE + 1}–
              {Math.min((deliveryPage + 1) * DELIVERY_PAGE_SIZE, filteredDeliveries.length)} of{' '}
              {filteredDeliveries.length}
            </span>
            <div style={{ display: 'flex', gap: '0.5rem' }}>
              <button
                type="button"
                className="btn-secondary"
                disabled={deliveryPage === 0}
                onClick={() => setDeliveryPage(deliveryPage - 1)}
                style={{ fontSize: '0.8rem', padding: '0.3rem 0.6rem', minHeight: 'auto' }}
              >
                Previous
              </button>
              <button
                type="button"
                className="btn-secondary"
                disabled={deliveryPage >= deliveryPageCount - 1}
                onClick={() => setDeliveryPage(deliveryPage + 1)}
                style={{ fontSize: '0.8rem', padding: '0.3rem 0.6rem', minHeight: 'auto' }}
              >
                Next
              </button>
            </div>
          </div>
        )}
      </section>
    </main>
  );
}
