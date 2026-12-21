import React, { useEffect, useState } from 'react';
import { api } from '../services/api';
import { useAuth } from '../context/AuthContext';
import { useNavigate } from 'react-router-dom';
import { useDialog } from '../context/DialogContext';

const DISPUTE_STATUSES = [
  'open',
  'under_review',
  'resolved_creator',
  'resolved_contributor',
  'closed',
];

const PAGE_SIZE = 10;

function matchesSearch(search, ...values) {
  if (!search.trim()) return true;
  const needle = search.trim().toLowerCase();
  return values.some((value) =>
    String(value || '')
      .toLowerCase()
      .includes(needle)
  );
}

function PaginationControls({ page, total, onPageChange }) {
  const pageCount = Math.ceil(total / PAGE_SIZE);
  if (pageCount <= 1) return null;
  const rangeStart = page * PAGE_SIZE + 1;
  const rangeEnd = Math.min((page + 1) * PAGE_SIZE, total);

  return (
    <div
      style={{
        display: 'flex',
        justifyContent: 'space-between',
        alignItems: 'center',
        gap: '0.75rem',
        flexWrap: 'wrap',
        marginTop: '1rem',
      }}
    >
      <span style={{ fontSize: '0.82rem', color: 'var(--color-text-hint)' }}>
        Showing {rangeStart}–{rangeEnd} of {total}
      </span>
      <div style={{ display: 'flex', gap: '0.5rem' }}>
        <button
          type="button"
          className="btn-secondary"
          disabled={page === 0}
          onClick={() => onPageChange(page - 1)}
          style={{ fontSize: '0.8rem', padding: '0.3rem 0.6rem', minHeight: 'auto' }}
        >
          Previous
        </button>
        <button
          type="button"
          className="btn-secondary"
          disabled={page >= pageCount - 1}
          onClick={() => onPageChange(page + 1)}
          style={{ fontSize: '0.8rem', padding: '0.3rem 0.6rem', minHeight: 'auto' }}
        >
          Next
        </button>
      </div>
    </div>
  );
}

function DisputeQueue() {
  const [disputes, setDisputes] = useState([]);
  const [loading, setLoading] = useState(true);
  const [busyId, setBusyId] = useState(null);
  const [search, setSearch] = useState('');
  const [statusFilter, setStatusFilter] = useState('');
  const [page, setPage] = useState(0);
  const dialog = useDialog();

  useEffect(() => {
    // Load open/under_review disputes across all campaigns via admin endpoint
    api
      .getAdminCampaigns()
      .then(async (campaigns) => {
        const all = await Promise.all(
          campaigns.map((c) =>
            api
              .getCampaignDisputes(c.id)
              .then((ds) => ds.map((d) => ({ ...d, campaign_title: c.title })))
              .catch(() => [])
          )
        );
        setDisputes(all.flat().sort((a, b) => new Date(b.created_at) - new Date(a.created_at)));
      })
      .finally(() => setLoading(false));
  }, []);

  useEffect(() => {
    setPage(0);
  }, [search, statusFilter]);

  async function resolve(dispute, status) {
    const note = await dialog.prompt(`Resolution note (${status}):`, { action: 'dispute.resolve' });
    if (note === null) return;
    setBusyId(dispute.id);
    try {
      const updated = await api.updateDispute(dispute.id, {
        status,
        resolution_note: note || undefined,
      });
      setDisputes((prev) => prev.map((d) => (d.id === updated.id ? { ...d, ...updated } : d)));
    } catch (err) {
      await dialog.alert(err.message || 'Could not update dispute');
    } finally {
      setBusyId(null);
    }
  }

  const filteredDisputes = disputes.filter(
    (dispute) =>
      (!statusFilter || dispute.status === statusFilter) &&
      matchesSearch(search, dispute.id, dispute.campaign_title, dispute.reason)
  );
  const pageDisputes = filteredDisputes.slice(page * PAGE_SIZE, (page + 1) * PAGE_SIZE);

  if (loading) return <p style={{ color: 'var(--color-text-hint)' }}>Loading disputes…</p>;
  if (!disputes.length)
    return (
      <p style={{ color: 'var(--color-text-hint)', marginBottom: '2rem' }}>
        No disputes on record.
      </p>
    );

  return (
    <div style={{ marginBottom: '2.5rem' }}>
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
          aria-label="Search disputes"
          placeholder="Search disputes"
          value={search}
          onChange={(e) => setSearch(e.target.value)}
          style={{ flex: '1 1 220px' }}
        />
        <select
          aria-label="Filter disputes by status"
          value={statusFilter}
          onChange={(e) => setStatusFilter(e.target.value)}
          style={{ width: 'auto' }}
        >
          <option value="">All statuses</option>
          {DISPUTE_STATUSES.map((status) => (
            <option key={status} value={status}>
              {status}
            </option>
          ))}
        </select>
      </div>

      {!filteredDisputes.length ? (
        <p style={{ color: 'var(--color-text-hint)' }}>No disputes match these filters.</p>
      ) : (
        <div style={{ display: 'grid', gap: '0.9rem' }}>
          {pageDisputes.map((d) => (
            <div
              key={d.id}
              style={{
                border: '1px solid var(--color-border-light)',
                borderRadius: '12px',
                padding: '1rem',
                background: 'var(--color-bg)',
              }}
            >
              <div
                style={{
                  display: 'flex',
                  justifyContent: 'space-between',
                  gap: '0.5rem',
                  flexWrap: 'wrap',
                }}
              >
                <div>
                  <strong>{d.campaign_title}</strong>
                  <span
                    style={{
                      marginLeft: '0.5rem',
                      fontSize: '0.8rem',
                      color: 'var(--color-text-hint)',
                    }}
                  >
                    #{d.id}
                  </span>
                </div>
                <span
                  style={{
                    fontSize: '0.75rem',
                    padding: '0.2rem 0.6rem',
                    borderRadius: '999px',
                    background: 'var(--color-accent-soft, #ede9fe)',
                    color: 'var(--color-accent)',
                  }}
                >
                  {d.status}
                </span>
              </div>

              <p style={{ margin: '0.5rem 0', fontSize: '0.9rem' }}>{d.reason}</p>

              <div
                style={{ display: 'flex', gap: '0.5rem', flexWrap: 'wrap', marginTop: '0.5rem' }}
              >
                {DISPUTE_STATUSES.filter((s) => s !== d.status).map((s) => (
                  <button
                    key={s}
                    disabled={busyId === d.id}
                    onClick={() => resolve(d, s)}
                    style={{
                      fontSize: '0.75rem',
                      padding: '0.25rem 0.7rem',
                      borderRadius: '6px',
                      border: '1px solid var(--color-border-light)',
                      background: 'var(--color-bg-secondary, var(--color-surface))',
                      cursor: 'pointer',
                      opacity: busyId === d.id ? 0.5 : 1,
                    }}
                  >
                    → {s}
                  </button>
                ))}
              </div>
            </div>
          ))}
        </div>
      )}
      <PaginationControls page={page} total={filteredDisputes.length} onPageChange={setPage} />
    </div>
  );
}

function CampaignsQueue() {
  const [campaigns, setCampaigns] = useState([]);
  const [loading, setLoading] = useState(true);
  const [search, setSearch] = useState('');
  const [statusFilter, setStatusFilter] = useState('');
  const [page, setPage] = useState(0);
  const dialog = useDialog();

  useEffect(() => {
    load();
  }, []);

  useEffect(() => {
    setPage(0);
  }, [search, statusFilter]);

  function load() {
    api
      .getAdminCampaigns()
      .then(setCampaigns)
      .finally(() => setLoading(false));
  }

  async function feature(id) {
    const note = await dialog.prompt('Featured note (optional):', { action: 'campaign.feature' });
    if (note === null) return;
    try {
      await api.adminFeatureCampaign(id, { note });
      load();
    } catch (err) {
      await dialog.alert(err.message || 'Could not feature campaign');
    }
  }

  async function unfeature(id) {
    if (!(await dialog.confirm('Remove from featured?', { action: 'campaign.unfeature' }))) return;
    try {
      await api.adminUnfeatureCampaign(id);
      load();
    } catch (err) {
      await dialog.alert(err.message || 'Could not unfeature campaign');
    }
  }

  const filteredCampaigns = campaigns.filter(
    (campaign) =>
      (!statusFilter || campaign.status === statusFilter) &&
      matchesSearch(
        search,
        campaign.id,
        campaign.title,
        campaign.creator_name,
        campaign.creator_email
      )
  );
  const pageCampaigns = filteredCampaigns.slice(page * PAGE_SIZE, (page + 1) * PAGE_SIZE);

  if (loading) return <p style={{ color: 'var(--color-text-hint)' }}>Loading campaigns…</p>;

  return (
    <div style={{ marginBottom: '2.5rem' }}>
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
          aria-label="Search campaigns"
          placeholder="Search campaigns"
          value={search}
          onChange={(e) => setSearch(e.target.value)}
          style={{ flex: '1 1 220px' }}
        />
        <select
          aria-label="Filter campaigns by status"
          value={statusFilter}
          onChange={(e) => setStatusFilter(e.target.value)}
          style={{ width: 'auto' }}
        >
          <option value="">All statuses</option>
          <option value="active">Active</option>
          <option value="funded">Funded</option>
          <option value="suspended">Suspended</option>
          <option value="completed">Completed</option>
          <option value="closed">Closed</option>
          <option value="failed">Failed</option>
        </select>
      </div>

      {!filteredCampaigns.length ? (
        <p style={{ color: 'var(--color-text-hint)' }}>No campaigns match these filters.</p>
      ) : (
        <div style={{ display: 'grid', gap: '0.9rem' }}>
          {pageCampaigns.map((c) => (
            <div
              key={c.id}
              style={{
                border: '1px solid var(--color-border-light)',
                borderRadius: '12px',
                padding: '1rem',
                background: 'var(--color-bg)',
              }}
            >
              <div
                style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center' }}
              >
                <div>
                  <strong>{c.title}</strong>
                  <span
                    style={{
                      marginLeft: '0.5rem',
                      fontSize: '0.8rem',
                      color: 'var(--color-text-hint)',
                    }}
                  >
                    #{c.id}
                  </span>
                </div>
                <div style={{ display: 'flex', gap: '0.5rem' }}>
                  <button
                    onClick={() => feature(c.id)}
                    style={{
                      fontSize: '0.75rem',
                      padding: '0.25rem 0.7rem',
                      borderRadius: '6px',
                      border: '1px solid #fde047',
                      background: '#fef9c3',
                      color: '#854d0e',
                      cursor: 'pointer',
                    }}
                  >
                    ⭐️ Feature
                  </button>
                  <button
                    onClick={() => unfeature(c.id)}
                    style={{
                      fontSize: '0.75rem',
                      padding: '0.25rem 0.7rem',
                      borderRadius: '6px',
                      border: '1px solid var(--color-border-light)',
                      background: 'var(--color-bg-secondary, var(--color-surface))',
                      cursor: 'pointer',
                    }}
                  >
                    Unfeature
                  </button>
                </div>
              </div>
            </div>
          ))}
        </div>
      )}
      <PaginationControls page={page} total={filteredCampaigns.length} onPageChange={setPage} />
    </div>
  );
}

function UsersQueue() {
  const [users, setUsers] = useState([]);
  const [loading, setLoading] = useState(true);
  const [includeBanned, setIncludeBanned] = useState(true);
  const [busyId, setBusyId] = useState(null);
  const [search, setSearch] = useState('');
  const [roleFilter, setRoleFilter] = useState('');
  const [page, setPage] = useState(0);
  const dialog = useDialog();

  useEffect(() => {
    loadUsers();
  }, [includeBanned]);

  useEffect(() => {
    setPage(0);
  }, [search, roleFilter]);

  function loadUsers() {
    setLoading(true);
    api
      .getAdminUsers(includeBanned)
      .then(setUsers)
      .catch(() => setUsers([]))
      .finally(() => setLoading(false));
  }

  async function handleBan(user) {
    const reason = await dialog.prompt(`Reason for banning ${user.name || user.email}:`, {
      action: 'user.ban',
    });
    if (reason === null) return;
    setBusyId(user.id);
    try {
      await api.adminBanUser(user.id, { reason });
      loadUsers();
    } catch (err) {
      await dialog.alert(err.message || 'Could not ban user');
    } finally {
      setBusyId(null);
    }
  }

  async function handleUnban(user) {
    if (!(await dialog.confirm(`Unban ${user.name || user.email}?`, { action: 'user.unban' })))
      return;
    setBusyId(user.id);
    try {
      await api.adminUnbanUser(user.id);
      loadUsers();
    } catch (err) {
      await dialog.alert(err.message || 'Could not unban user');
    } finally {
      setBusyId(null);
    }
  }

  const filteredUsers = users.filter(
    (user) =>
      (!roleFilter || user.role === roleFilter) &&
      matchesSearch(search, user.id, user.name, user.email)
  );
  const pageUsers = filteredUsers.slice(page * PAGE_SIZE, (page + 1) * PAGE_SIZE);

  return (
    <div style={{ marginBottom: '2.5rem' }}>
      <div
        style={{
          display: 'flex',
          justifyContent: 'space-between',
          alignItems: 'center',
          marginBottom: '1rem',
        }}
      >
        <label
          style={{
            display: 'flex',
            alignItems: 'center',
            gap: '0.5rem',
            fontSize: '0.875rem',
            cursor: 'pointer',
          }}
        >
          <input
            type="checkbox"
            checked={includeBanned}
            onChange={(e) => setIncludeBanned(e.target.checked)}
          />
          Show banned users
        </label>
        <button
          onClick={loadUsers}
          className="btn-secondary"
          style={{ fontSize: '0.8rem', padding: '0.3rem 0.6rem', minHeight: 'auto' }}
        >
          Refresh users
        </button>
      </div>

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
          aria-label="Search users"
          placeholder="Search users"
          value={search}
          onChange={(e) => setSearch(e.target.value)}
          style={{ flex: '1 1 220px' }}
        />
        <select
          aria-label="Filter users by role"
          value={roleFilter}
          onChange={(e) => setRoleFilter(e.target.value)}
          style={{ width: 'auto' }}
        >
          <option value="">All roles</option>
          <option value="admin">Admin</option>
          <option value="creator">Creator</option>
          <option value="contributor">Contributor</option>
        </select>
      </div>

      {loading ? (
        <p style={{ color: 'var(--color-text-hint)' }}>Loading users…</p>
      ) : !filteredUsers.length ? (
        <p style={{ color: 'var(--color-text-hint)' }}>No users match these filters.</p>
      ) : (
        <div style={{ display: 'grid', gap: '0.75rem' }}>
          {pageUsers.map((u) => (
            <div
              key={u.id}
              style={{
                border: '1px solid var(--color-border-light)',
                borderRadius: '8px',
                padding: '1rem',
                background: 'var(--color-bg)',
                display: 'flex',
                justifyContent: 'space-between',
                alignItems: 'center',
                flexWrap: 'wrap',
                gap: '0.75rem',
              }}
            >
              <div>
                <div style={{ fontWeight: 700, fontSize: '0.95rem' }}>
                  {u.name || 'Unnamed User'}
                  {u.is_banned && (
                    <span
                      style={{
                        marginLeft: '0.5rem',
                        fontSize: '0.75rem',
                        padding: '0.15rem 0.5rem',
                        borderRadius: '4px',
                        background: 'var(--color-danger-bg, #fee2e2)',
                        color: 'var(--color-danger-text, #dc2626)',
                      }}
                    >
                      Banned
                    </span>
                  )}
                  {u.is_admin && (
                    <span
                      style={{
                        marginLeft: '0.5rem',
                        fontSize: '0.75rem',
                        padding: '0.15rem 0.5rem',
                        borderRadius: '4px',
                        background: 'var(--color-accent-soft, #ede9fe)',
                        color: 'var(--color-accent)',
                      }}
                    >
                      Admin
                    </span>
                  )}
                </div>
                <div style={{ color: 'var(--color-text-secondary)', fontSize: '0.85rem' }}>
                  {u.email} · Role: {u.role} · Campaigns: {u.campaign_count || 0} · Contributions:{' '}
                  {u.contribution_count || 0}
                </div>
                <div style={{ color: 'var(--color-text-hint)', fontSize: '0.75rem' }}>
                  Joined: {u.created_at ? new Date(u.created_at).toLocaleDateString() : '—'}
                </div>
              </div>

              <div>
                {u.is_banned ? (
                  <button
                    disabled={busyId === u.id}
                    onClick={() => handleUnban(u)}
                    className="btn-secondary"
                    style={{ fontSize: '0.8rem', padding: '0.3rem 0.7rem', minHeight: 'auto' }}
                  >
                    Unban user
                  </button>
                ) : (
                  <button
                    disabled={busyId === u.id || u.is_admin}
                    onClick={() => handleBan(u)}
                    className="btn-secondary"
                    style={{
                      fontSize: '0.8rem',
                      padding: '0.3rem 0.7rem',
                      minHeight: 'auto',
                      color: 'var(--color-danger-text, #dc2626)',
                      borderColor: 'var(--color-danger, #dc2626)',
                    }}
                  >
                    Ban user
                  </button>
                )}
              </div>
            </div>
          ))}
        </div>
      )}
      <PaginationControls page={page} total={filteredUsers.length} onPageChange={setPage} />
    </div>
  );
}

function MilestonesQueue() {
  const [milestones, setMilestones] = useState([]);
  const [loading, setLoading] = useState(true);
  const [statusFilter, setStatusFilter] = useState('');

  useEffect(() => {
    loadMilestones();
  }, [statusFilter]);

  function loadMilestones() {
    setLoading(true);
    const query = statusFilter ? { status: statusFilter } : {};
    api
      .getAdminMilestones(query)
      .then(setMilestones)
      .catch(() => setMilestones([]))
      .finally(() => setLoading(false));
  }

  return (
    <div style={{ marginBottom: '2.5rem' }}>
      <div
        style={{
          display: 'flex',
          justifyContent: 'space-between',
          alignItems: 'center',
          marginBottom: '1rem',
          flexWrap: 'wrap',
          gap: '0.5rem',
        }}
      >
        <div style={{ display: 'flex', alignItems: 'center', gap: '0.5rem' }}>
          <label
            htmlFor="milestone-status-filter"
            style={{ fontSize: '0.875rem', fontWeight: 600 }}
          >
            Status:
          </label>
          <select
            id="milestone-status-filter"
            value={statusFilter}
            onChange={(e) => setStatusFilter(e.target.value)}
            style={{ width: 'auto', padding: '0.35rem 0.6rem', fontSize: '0.85rem' }}
          >
            <option value="">All statuses</option>
            <option value="pending">Pending</option>
            <option value="approved">Approved</option>
            <option value="released">Released</option>
          </select>
        </div>
        <button
          onClick={loadMilestones}
          className="btn-secondary"
          style={{ fontSize: '0.8rem', padding: '0.3rem 0.6rem', minHeight: 'auto' }}
        >
          Refresh milestones
        </button>
      </div>

      {loading ? (
        <p style={{ color: 'var(--color-text-hint)' }}>Loading milestones…</p>
      ) : !milestones.length ? (
        <p style={{ color: 'var(--color-text-hint)' }}>No milestones found.</p>
      ) : (
        <div style={{ display: 'grid', gap: '0.8rem' }}>
          {milestones.map((m) => (
            <div
              key={m.id}
              style={{
                border: '1px solid var(--color-border-light)',
                borderRadius: '8px',
                padding: '1rem',
                background: 'var(--color-bg)',
              }}
            >
              <div
                style={{
                  display: 'flex',
                  justifyContent: 'space-between',
                  alignItems: 'flex-start',
                  flexWrap: 'wrap',
                  gap: '0.5rem',
                }}
              >
                <div>
                  <div style={{ fontWeight: 700, fontSize: '0.95rem' }}>{m.title}</div>
                  <div
                    style={{
                      fontSize: '0.85rem',
                      color: 'var(--color-text-secondary)',
                      marginTop: '0.2rem',
                    }}
                  >
                    Campaign: <strong>{m.campaign_title}</strong> · Creator:{' '}
                    {m.creator_email || m.creator_name || '—'}
                  </div>
                  {m.description && (
                    <div
                      style={{
                        fontSize: '0.85rem',
                        color: 'var(--color-text-secondary)',
                        marginTop: '0.35rem',
                      }}
                    >
                      {m.description}
                    </div>
                  )}
                </div>
                <div style={{ textAlign: 'right' }}>
                  <span
                    style={{
                      fontSize: '0.75rem',
                      padding: '0.2rem 0.6rem',
                      borderRadius: '999px',
                      background:
                        m.status === 'released'
                          ? 'var(--color-success-bg, #dcfce7)'
                          : m.status === 'approved'
                            ? 'var(--color-accent-soft, #ede9fe)'
                            : '#fef3c7',
                      color:
                        m.status === 'released'
                          ? 'var(--color-success-text, #16a34a)'
                          : m.status === 'approved'
                            ? 'var(--color-accent)'
                            : '#b45309',
                      fontWeight: 600,
                    }}
                  >
                    {m.status}
                  </span>
                  <div style={{ fontSize: '0.85rem', fontWeight: 700, marginTop: '0.35rem' }}>
                    {m.target_amount} {m.asset_type || 'USDC'}
                  </div>
                </div>
              </div>
            </div>
          ))}
        </div>
      )}
    </div>
  );
}

const AUDIT_PAGE_SIZE = 50;

function AuditLogQueue() {
  const [logs, setLogs] = useState([]);
  const [total, setTotal] = useState(0);
  const [offset, setOffset] = useState(0);
  const [loading, setLoading] = useState(true);

  useEffect(() => {
    loadAudit(offset);
  }, [offset]);

  function loadAudit(pageOffset = offset) {
    setLoading(true);
    api
      .getAdminAuditLog({ limit: AUDIT_PAGE_SIZE, offset: pageOffset })
      .then((data) => {
        const actions = data.actions || [];
        setLogs(actions);
        setTotal(data.pagination?.total ?? pageOffset + actions.length);
      })
      .catch(() => {
        setLogs([]);
        setTotal(0);
      })
      .finally(() => setLoading(false));
  }

  const rangeStart = logs.length ? offset + 1 : 0;
  const rangeEnd = offset + logs.length;
  const hasPrev = offset > 0;
  const hasNext = offset + AUDIT_PAGE_SIZE < total;
  const smallBtn = { fontSize: '0.8rem', padding: '0.3rem 0.6rem', minHeight: 'auto' };

  return (
    <div style={{ marginBottom: '2.5rem' }}>
      <div
        style={{
          display: 'flex',
          justifyContent: 'space-between',
          alignItems: 'center',
          flexWrap: 'wrap',
          gap: '0.5rem',
          marginBottom: '1rem',
        }}
      >
        <span style={{ fontSize: '0.875rem', color: 'var(--color-text-secondary)' }}>
          Showing {rangeStart}–{rangeEnd} of {total} events
        </span>
        <div style={{ display: 'flex', gap: '0.5rem' }}>
          <button
            onClick={() => setOffset(Math.max(0, offset - AUDIT_PAGE_SIZE))}
            disabled={!hasPrev || loading}
            className="btn-secondary"
            style={smallBtn}
          >
            Previous
          </button>
          <button
            onClick={() => setOffset(offset + AUDIT_PAGE_SIZE)}
            disabled={!hasNext || loading}
            className="btn-secondary"
            style={smallBtn}
          >
            Next
          </button>
          <button onClick={() => loadAudit()} className="btn-secondary" style={smallBtn}>
            Refresh log
          </button>
        </div>
      </div>

      {loading ? (
        <p style={{ color: 'var(--color-text-hint)' }}>Loading audit log…</p>
      ) : !logs.length ? (
        <p style={{ color: 'var(--color-text-hint)' }}>No audit log entries recorded.</p>
      ) : (
        <div style={{ display: 'grid', gap: '0.65rem' }}>
          {logs.map((log) => (
            <div
              key={log.id}
              style={{
                border: '1px solid var(--color-border-light)',
                borderRadius: '8px',
                padding: '0.85rem 1rem',
                background: 'var(--color-bg)',
                fontSize: '0.85rem',
              }}
            >
              <div
                style={{
                  display: 'flex',
                  justifyContent: 'space-between',
                  flexWrap: 'wrap',
                  gap: '0.5rem',
                  marginBottom: '0.25rem',
                }}
              >
                <span style={{ fontWeight: 700, color: 'var(--color-accent)' }}>
                  {log.action_type}
                </span>
                <span style={{ color: 'var(--color-text-hint)', fontSize: '0.75rem' }}>
                  {log.created_at ? new Date(log.created_at).toLocaleString() : '—'}
                </span>
              </div>
              <div style={{ color: 'var(--color-text-secondary)' }}>
                Admin: <strong>{log.admin_email || `#${log.admin_user_id}`}</strong> · Target:{' '}
                {log.target_type} {log.target_id ? `(#${log.target_id})` : ''}
              </div>
              {log.details && Object.keys(log.details).length > 0 && (
                <pre
                  style={{
                    marginTop: '0.4rem',
                    padding: '0.4rem',
                    background: 'var(--color-surface)',
                    borderRadius: '4px',
                    fontSize: '0.75rem',
                    overflowX: 'auto',
                  }}
                >
                  {typeof log.details === 'string'
                    ? log.details
                    : JSON.stringify(log.details, null, 2)}
                </pre>
              )}
            </div>
          ))}
        </div>
      )}
    </div>
  );
}

export default function AdminDashboard() {
  const { user } = useAuth();
  const navigate = useNavigate();
  const [activeTab, setActiveTab] = useState('campaigns');

  useEffect(() => {
    if (!user || user.role !== 'admin') {
      navigate('/');
    }
  }, [user, navigate]);

  return (
    <div style={{ maxWidth: '860px', margin: '2rem auto', padding: '0 1rem' }}>
      <h1 style={{ marginBottom: '1.5rem' }}>Admin Dashboard</h1>

      {/* Navigation Tabs */}
      <div
        style={{
          display: 'flex',
          gap: '0.5rem',
          marginBottom: '1.5rem',
          borderBottom: '1px solid var(--color-border-light)',
          paddingBottom: '0.75rem',
          overflowX: 'auto',
        }}
      >
        {[
          { id: 'campaigns', label: 'Campaigns' },
          { id: 'disputes', label: 'Disputes' },
          { id: 'users', label: 'Users' },
          { id: 'milestones', label: 'Milestones' },
          { id: 'audit', label: 'Audit Log' },
        ].map((tab) => (
          <button
            key={tab.id}
            onClick={() => setActiveTab(tab.id)}
            className={activeTab === tab.id ? 'btn-primary' : 'btn-secondary'}
            style={{
              fontSize: '0.85rem',
              padding: '0.4rem 0.85rem',
              minHeight: 'auto',
              whiteSpace: 'nowrap',
            }}
          >
            {tab.label}
          </button>
        ))}
      </div>

      {activeTab === 'campaigns' && (
        <>
          <h2 style={{ marginBottom: '1rem' }}>Campaign Moderation</h2>
          <CampaignsQueue />
        </>
      )}

      {activeTab === 'disputes' && (
        <>
          <h2 style={{ marginBottom: '1rem' }}>Dispute Queue</h2>
          <DisputeQueue />
        </>
      )}

      {activeTab === 'users' && (
        <>
          <h2 style={{ marginBottom: '1rem' }}>User Directory</h2>
          <UsersQueue />
        </>
      )}

      {activeTab === 'milestones' && (
        <>
          <h2 style={{ marginBottom: '1rem' }}>Milestone Oversight</h2>
          <MilestonesQueue />
        </>
      )}

      {activeTab === 'audit' && (
        <>
          <h2 style={{ marginBottom: '1rem' }}>System Audit Trail</h2>
          <AuditLogQueue />
        </>
      )}
    </div>
  );
}
