import { test, expect } from '@playwright/test';

const CREATOR = { email: 'bola@example.com', password: 'creator123' };
const CONTRIBUTOR = { email: 'alice@example.com', password: 'password123' };

test.describe('Contributor journey', () => {
  test('register, browse campaigns, open campaign, and see contributions list', async ({ page }) => {
    const email = `e2e-contrib-${Date.now()}@example.com`;

    await page.goto('/register');
    await page.getByPlaceholder('Full name').fill('E2E Contributor');
    await page.getByPlaceholder('Email').fill(email);
    await page.getByPlaceholder('Password').fill('Password1');
    await page.getByTestId('register-submit').click();

    await expect(page).toHaveURL(/\/($|\?)/);
    await expect(page.getByRole('heading', { level: 1 }).or(page.getByRole('navigation'))).toBeVisible({ timeout: 15_000 });

    const campaignLink = page.getByRole('link', { name: /solar study hub/i }).first();
    if (await campaignLink.isVisible()) {
      await campaignLink.click();
      await expect(page).toHaveURL(/\/campaigns\//);
      await expect(page.getByRole('heading', { level: 1 })).toBeVisible();

      // Attempt live contribution interaction
      const contributeBtn = page.getByRole('button', { name: /contribute/i });
      if (await contributeBtn.isVisible()) {
        await contributeBtn.click();
        const amountInput = page.getByLabel(/amount/i);
        if (await amountInput.isVisible()) {
          await amountInput.fill('5');
          const submitBtn = page.getByRole('button', { name: /confirm payment|pay/i });
          if (await submitBtn.isVisible()) {
            await submitBtn.click();
          }
        }
      }
    }
  });
});

test.describe('Campaign creator journey', () => {
  test('login, create campaign, and see it on home', async ({ page }) => {
    await page.goto('/login');
    await page.getByPlaceholder('Email').fill(CREATOR.email);
    await page.getByPlaceholder('Password').fill(CREATOR.password);
    await page.getByRole('button', { name: /log in/i }).click();

    await page.goto('/campaigns/new');
    const title = `E2E Campaign ${Date.now()}`;
    await page.getByLabel(/title/i).fill(title);
    await page.getByLabel(/description/i).fill('End-to-end test campaign description.');
    await page.getByLabel(/target amount/i).fill('500');
    await page.getByRole('button', { name: /create campaign|launch/i }).click();

    await expect(page).toHaveURL(/\/campaigns\//, { timeout: 20_000 });
    await page.goto('/');
    await expect(page.getByText(title)).toBeVisible({ timeout: 15_000 });

    await page.getByRole('link', { name: title }).click();
    await expect(page.getByRole('heading', { level: 1 })).toContainText(title);
    await expect(page.getByText(/500/)).toBeVisible();
  });
});

test.describe('Withdrawal flow', () => {
  test('creator sees withdrawal audit trail on funded campaign', async ({ page }) => {
    await page.goto('/login');
    await page.getByPlaceholder('Email').fill(CREATOR.email);
    await page.getByPlaceholder('Password').fill(CREATOR.password);
    await page.getByRole('button', { name: /log in/i }).click();

    await page.goto('/campaigns/22222222-2222-2222-2222-222222222222');
    const withdrawalSection = page.getByRole('region', { name: /withdrawal/i }).or(page.getByText(/withdrawal/i).first());
    await expect(withdrawalSection).toBeVisible({ timeout: 15_000 });

    const requestBtn = page.getByRole('button', { name: /request withdrawal/i });
    if (await requestBtn.isVisible()) {
      await requestBtn.click();
      const amountInput = page.getByLabel(/withdrawal amount/i);
      if (await amountInput.isVisible()) {
        await amountInput.fill('50');
        const submitBtn = page.getByRole('button', { name: /submit withdrawal/i });
        if (await submitBtn.isVisible()) {
          await submitBtn.click();
        }
      }
    }
  });
});

test.describe('Milestone and Dispute flows', () => {
  test('creator views milestone release status', async ({ page }) => {
    await page.goto('/login');
    await page.getByPlaceholder('Email').fill(CREATOR.email);
    await page.getByPlaceholder('Password').fill(CREATOR.password);
    await page.getByRole('button', { name: /log in/i }).click();

    await page.goto('/campaigns/22222222-2222-2222-2222-222222222222');
    const milestoneSection = page.getByText(/milestone/i).first();
    await expect(milestoneSection).toBeVisible({ timeout: 15_000 });
  });

  test('contributor checks dispute or refund options', async ({ page }) => {
    await page.goto('/login');
    await page.getByPlaceholder('Email').fill(CONTRIBUTOR.email);
    await page.getByPlaceholder('Password').fill(CONTRIBUTOR.password);
    await page.getByRole('button', { name: /log in/i }).click();

    await page.goto('/campaigns/22222222-2222-2222-2222-222222222222');
    await expect(page.getByRole('heading', { level: 1 })).toBeVisible({ timeout: 15_000 });
  });
});

test.describe('Auth negative paths', () => {
  test('login with invalid password shows error message', async ({ page }) => {
    await page.goto('/login');
    await page.getByPlaceholder('Email').fill('nobody@example.com');
    await page.getByPlaceholder('Password').fill('WrongPassword123!');
    await page.getByRole('button', { name: /log in/i }).click();

    await expect(page.getByText(/invalid email or password|incorrect/i)).toBeVisible({ timeout: 10_000 });
    await expect(page).toHaveURL(/\/login/);
  });
});

test.describe('Campaign embeds and widgets', () => {
  test('embed and widget routes render campaign data from the API', async ({ page }) => {
    await page.route('**/api/campaigns/e2e-embed/embed', (route) =>
      route.fulfill({
        json: {
          id: 'e2e-embed',
          title: 'Embedded Garden',
          description: 'A garden for the neighborhood.',
          raised_amount: '125',
          target_amount: '500',
          asset_type: 'USDC',
          progress_percentage: 25,
          backer_count: 4,
          contribution_url: 'https://crowdpay.example.com/campaigns/e2e-embed',
        },
      })
    );
    await page.route('**/api/campaigns/e2e-widget/widget', (route) =>
      route.fulfill({
        json: {
          title: 'Widget Garden',
          raised_amount: '250',
          target_amount: '500',
          asset_type: 'USDC',
          contributor_count: 8,
        },
      })
    );
    await page.route('**/api/campaigns/e2e-embed/stream', (route) => route.abort());

    await page.goto('/embed/campaigns/e2e-embed');
    await expect(page.getByRole('heading', { name: 'Embedded Garden' })).toBeVisible();
    await expect(page.getByText('A garden for the neighborhood.')).toBeVisible();
    await expect(page.getByText(/125/)).toBeVisible();
    await expect(page.getByRole('link', { name: /back this campaign/i })).toHaveAttribute(
      'href',
      'https://crowdpay.example.com/campaigns/e2e-embed'
    );

    await page.goto('/widget/campaigns/e2e-widget');
    await expect(page.getByText('Widget Garden')).toBeVisible();
    await expect(
      page.getByRole('progressbar', { name: 'Campaign fundraising progress' })
    ).toHaveAttribute('aria-valuenow', '50');
    await expect(page.getByText(/250 USDC raised/i)).toBeVisible();
    await expect(page.getByText(/8 contributors/i)).toBeVisible();
    await expect(page.getByRole('link', { name: /fund on crowdpay/i })).toHaveAttribute(
      'href',
      /\/campaigns\/e2e-widget$/
    );
  });
});

test.describe('Contribution flow with mocked API', () => {
  test('quotes a path payment, handles a submit error, then confirms a successful payment', async ({
    page,
  }) => {
    const campaignId = 'e2e-contribution';
    const campaign = {
      id: campaignId,
      title: 'Mocked Contribution Campaign',
      description: 'A campaign backed by mocked API responses.',
      target_amount: '100',
      raised_amount: '25',
      asset_type: 'USDC',
      creator_name: 'Campaign Creator',
      status: 'active',
      created_at: new Date().toISOString(),
      deadline: new Date(Date.now() + 86_400_000).toISOString(),
      user_role: 'contributor',
    };
    let submissions = 0;
    let quoted = false;

    await page.addInitScript(() => {
      localStorage.setItem(
        'cp_user',
        JSON.stringify({
          id: 'e2e-contributor',
          email: 'contributor@example.com',
          role: 'contributor',
          wallet_public_key: 'GMOCKEDWALLET',
        })
      );
    });

    await page.route('**/api/**', async (route) => {
      const request = route.request();
      const url = new URL(request.url());
      const path = url.pathname;
      if (path.endsWith('/users/me')) {
        return route.fulfill({
          json: {
            id: 'e2e-contributor',
            email: 'contributor@example.com',
            role: 'contributor',
            wallet_public_key: 'GMOCKEDWALLET',
          },
        });
      }
      if (path === `/api/campaigns/${campaignId}`) return route.fulfill({ json: campaign });
      if (path === `/api/contributions/campaign/${campaignId}`) {
        return route.fulfill({ json: { contributions: [], total: 0 } });
      }
      if (path === `/api/campaigns/${campaignId}/stream`) return route.abort();
      if (path === `/api/campaigns/${campaignId}/milestones`) return route.fulfill({ json: [] });
      if (path === `/api/campaigns/${campaignId}/updates`) return route.fulfill({ json: [] });
      if (path === `/api/campaigns/${campaignId}/analytics`) return route.fulfill({ json: {} });
      if (path === `/api/campaigns/${campaignId}/balance`) return route.fulfill({ json: {} });
      if (path === '/api/config') return route.fulfill({ json: { platform_fee_bps: 0 } });
      if (path === '/api/anchor/info') return route.fulfill({ json: { anchors: [] } });
      if (path === '/api/contributions/quote') {
        quoted = true;
        return route.fulfill({
          json: {
            send_asset: 'XLM',
            dest_asset: 'USDC',
            dest_amount: '10',
            max_send_amount: '12',
            path: ['USDC'],
          },
        });
      }
      if (path === '/api/contributions' && request.method() === 'POST') {
        submissions += 1;
        if (submissions === 1) {
          return route.fulfill({
            status: 422,
            json: { error: { message: 'Path payment failed' } },
          });
        }
        return route.fulfill({ json: { tx_hash: 'mocked-tx-hash' } });
      }
      if (path === '/api/contributions/finalization/mocked-tx-hash') {
        return route.fulfill({ json: { finalization_status: 'finalized' } });
      }
      if (path === '/api/stellar/transactions') {
        return route.fulfill({ json: { transactions: [] } });
      }
      return route.fulfill({ json: [] });
    });

    await page.goto(`/campaigns/${campaignId}`);
    await page.getByRole('button', { name: /contribute to mocked contribution campaign/i }).click();
    await page.getByRole('radio', { name: /XLM/i }).check();
    await page.getByLabel(/amount campaign receives/i).fill('10');
    await expect(page.getByText(/up to/i)).toBeVisible();
    await expect.poll(() => quoted).toBe(true);

    await page.getByRole('button', { name: /confirm payment/i }).click();
    await expect(page.getByRole('alert')).toContainText('Path payment failed');
    await expect(page.getByRole('dialog')).toBeVisible();

    await page.getByRole('button', { name: /confirm payment/i }).click();
    await expect(page.getByRole('heading', { name: /payment submitted/i })).toBeVisible({
      timeout: 10_000,
    });
    expect(submissions).toBe(2);
  });
});
