import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { render, screen, waitFor, act } from '@testing-library/react';
import CampaignEmbed from './CampaignEmbed';

const fetchMock = vi.fn();
const eventSourceInstances = [];

class MockEventSource {
  constructor(url) {
    this.url = url;
    this.onopen = null;
    this.onmessage = null;
    this.onerror = null;
    this.closed = false;
    eventSourceInstances.push(this);
  }
  close() {
    this.closed = true;
  }
}

const campaignPayload = {
  id: 7,
  title: 'Community Garden',
  description: 'Rebuild the neighborhood garden.',
  raised_amount: '1500',
  target_amount: '3000',
  asset_type: 'USDC',
  progress_percentage: 50,
  backer_count: 42,
  contribution_url: 'https://crowdpay.example.com/campaigns/7/contribute',
};

function setPath(pathname) {
  window.history.pushState({}, '', pathname);
}

describe('CampaignEmbed', () => {
  beforeEach(() => {
    vi.stubGlobal('fetch', fetchMock);
    vi.stubGlobal('EventSource', MockEventSource);
    fetchMock.mockReset();
    eventSourceInstances.length = 0;
  });

  afterEach(() => {
    vi.unstubAllGlobals();
    setPath('/');
  });

  it('renders a skeleton while loading', () => {
    fetchMock.mockImplementation(() => new Promise(() => {}));
    setPath('/embed/campaigns/7');
    const { container } = render(<CampaignEmbed />);
    expect(container.querySelector('div')).toBeInTheDocument();
    expect(screen.queryByText('Community Garden')).not.toBeInTheDocument();
  });

  it('fetches and renders the campaign embed', async () => {
    fetchMock.mockResolvedValue({ ok: true, json: async () => campaignPayload });
    setPath('/embed/campaigns/7');
    render(<CampaignEmbed />);

    await waitFor(() => {
      expect(fetchMock).toHaveBeenCalledWith(expect.stringContaining('/api/campaigns/7/embed'));
    });

    expect(await screen.findByText('Community Garden')).toBeInTheDocument();
    expect(screen.getByText('Rebuild the neighborhood garden.')).toBeInTheDocument();
    expect(screen.getByText('1,500')).toBeInTheDocument();
    expect(screen.getByText('USDC')).toBeInTheDocument();
    expect(screen.getByText('50.0%')).toBeInTheDocument();
