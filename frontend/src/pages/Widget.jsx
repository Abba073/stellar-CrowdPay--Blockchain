import React, { useEffect, useState } from 'react';
import { useLocation, useParams } from 'react-router-dom';
import { getEmbedOptions } from '../lib/embedOptions';

const API_BASE_URL = (import.meta.env.VITE_API_BASE_URL || '').replace(/\/+$/, '');
const BASE_URL = `${API_BASE_URL}/api`;

function isDocumentVisible() {
  return !document.visibilityState || document.visibilityState === 'visible';
}

export default function Widget() {
  const { id } = useParams();
  const { search } = useLocation();
  const options = getEmbedOptions(search, 'Fund on CrowdPay ->');
  const displayStyles = getWidgetStyles(options);
  const [data, setData] = useState(null);
  const [error, setError] = useState('');

  useEffect(() => {
    if (!id) return undefined;

    let stopped = false;
    let intervalId = null;
    let controller = null;

    const load = async () => {
      if (!isDocumentVisible()) return;

      controller?.abort();
      controller = new AbortController();

      try {
        const res = await fetch(`${BASE_URL}/campaigns/${encodeURIComponent(id)}/widget`, {
          signal: controller.signal,
        });
        if (!res.ok) {
          throw new Error(res.status === 404 ? 'Campaign not found' : 'Could not load campaign');
        }
        const nextData = await res.json();
        if (!stopped) {
          setData(nextData);
          setError('');
        }
      } catch (err) {
        if (!stopped && err.name !== 'AbortError') {
          setError(err.message || 'Could not load campaign');
        }
      }
    };

    const start = () => {
      if (intervalId != null) return;
      load();
      intervalId = window.setInterval(load, 30_000);
    };

    const stop = () => {
      if (intervalId == null) return;
      window.clearInterval(intervalId);
      intervalId = null;
      controller?.abort();
    };

    const onVisibilityChange = () => {
      if (isDocumentVisible()) start();
      else stop();
    };

    document.addEventListener('visibilitychange', onVisibilityChange);
    onVisibilityChange();

    return () => {
      stopped = true;
      stop();
      document.removeEventListener('visibilitychange', onVisibilityChange);
    };
  }, [id]);

  if (error && !data) {
    return (
      <div style={displayStyles.shell}>
        <div style={{ ...displayStyles.card, ...styles.error }}>{error}</div>
      </div>
    );
  }

  if (!data) {
    return (
      <div style={displayStyles.shell} aria-busy="true" aria-label="Loading campaign">
        <div style={displayStyles.card}>
          <div style={{ ...styles.skeleton, height: '16px', width: '60%', marginBottom: '0.6rem' }} />
          <div style={{ ...styles.skeleton, height: '8px', marginBottom: '0.6rem' }} />
          <div style={{ ...styles.skeleton, height: '12px', width: '45%', marginBottom: '0.5rem' }} />
          <div style={{ ...styles.skeleton, height: '12px', width: '30%' }} />
        </div>
      </div>
    );
  }

  const raisedAmount = Number(data.raised_amount) || 0;
  const targetAmount = Number(data.target_amount) || 0;
  const pct = targetAmount > 0 ? Math.min(100, (raisedAmount / targetAmount) * 100) : 0;
  const contributorCount = Number(data.contributor_count) || 0;

  return (
    <div style={displayStyles.shell}>
      <div style={displayStyles.card}>
        {error && (
          <div role="alert" style={styles.banner}>
            {error}
          </div>
        )}
        <div style={displayStyles.title}>{data.title}</div>
        <div style={displayStyles.progressTrack}>
          <div style={{ ...styles.progressFill, width: `${pct}%` }} />
        </div>
        <div style={displayStyles.meta}>
          {raisedAmount.toLocaleString()} {data.asset_type} raised
          {' · '}
          {contributorCount} contributor{contributorCount !== 1 ? 's' : ''}
        </div>
        <a
          href={`${window.location.origin}/campaigns/${encodeURIComponent(id)}`}
          target="_blank"
          rel="noopener noreferrer"
          style={displayStyles.link}
        >
          {options.cta}
        </a>
      </div>
    </div>
  );
}

const styles = {
  shell: {
    boxSizing: 'border-box',
    width: '100%',
    minHeight: '100vh',
    margin: 0,
    padding: '0.5rem',
    background: '#fff',
    fontFamily: 'system-ui, -apple-system, BlinkMacSystemFont, "Segoe UI", sans-serif',
  },
  card: {
    boxSizing: 'border-box',
    width: '100%',
    minHeight: '104px',
    padding: '0.75rem',
    border: '1px solid #e5e5e5',
    borderRadius: '10px',
    background: '#fff',
  },
  title: {
    minWidth: 0,
    marginBottom: '0.45rem',
    color: '#111827',
    fontSize: '0.95rem',
    fontWeight: 700,
    lineHeight: 1.2,
    overflow: 'hidden',
    textOverflow: 'ellipsis',
    whiteSpace: 'nowrap',
  },
  progressTrack: {
    height: '8px',
    marginBottom: '0.45rem',
    overflow: 'hidden',
    borderRadius: '99px',
    background: '#f0f0f0',
  },
  progressFill: {
    height: '100%',
    borderRadius: '99px',
    background: '#7c3aed',
    transition: 'width 200ms ease',
  },
  meta: {
    color: '#555',
    fontSize: '0.8rem',
    lineHeight: 1.25,
    whiteSpace: 'nowrap',
    overflow: 'hidden',
    textOverflow: 'ellipsis',
  },
  link: {
    display: 'inline-block',
    marginTop: '0.3rem',
    color: '#7c3aed',
    fontSize: '0.75rem',
    fontWeight: 600,
    textDecoration: 'none',
  },
  skeleton: {
    borderRadius: '6px',
    background: '#eee',
  },
  banner: {
    marginBottom: '0.45rem',
    padding: '0.25rem 0.5rem',
    borderRadius: '6px',
    background: '#fef2f2',
    color: '#b91c1c',
    fontSize: '0.75rem',
  },
  error: {
    color: '#b91c1c',
    fontSize: '0.85rem',
  },
};

function getWidgetStyles({ theme, size }) {
  const dark = theme === 'dark';
  const large = size === 'large';
  const small = size === 'small';

  return {
    shell: {
      ...styles.shell,
      background: dark ? '#111827' : styles.shell.background,
      padding: small ? '0.25rem' : large ? '1rem' : styles.shell.padding,
    },
    card: {
      ...styles.card,
      minHeight: small ? '88px' : large ? '128px' : styles.card.minHeight,
      padding: small ? '0.5rem' : large ? '1rem' : styles.card.padding,
      borderColor: dark ? '#374151' : styles.card.borderColor,
      background: dark ? '#111827' : styles.card.background,
    },
    title: {
      ...styles.title,
      color: dark ? '#f9fafb' : styles.title.color,
      fontSize: small ? '0.85rem' : large ? '1.1rem' : styles.title.fontSize,
    },
    progressTrack: {
      ...styles.progressTrack,
      background: dark ? '#374151' : styles.progressTrack.background,
    },
    meta: {
      ...styles.meta,
      color: dark ? '#d1d5db' : styles.meta.color,
    },
    link: {
      ...styles.link,
      color: dark ? '#c4b5fd' : styles.link.color,
      fontSize: small ? '0.68rem' : large ? '0.85rem' : styles.link.fontSize,
    },
  };
}
