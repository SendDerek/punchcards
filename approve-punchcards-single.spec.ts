import { test, expect } from '@playwright/test';
import * as dotenv from 'dotenv';

// Load environment variables
dotenv.config();

// Helper function to check for and handle announcement splash screen
async function handleAnnouncementIfPresent(page: import('@playwright/test').Page): Promise<boolean> {
  // Check if the OK button exists (indicates an announcement is present)
  const okButton = page.locator('#btnACK');
  const isAnnouncementPresent = await okButton.isVisible({ timeout: 2000 }).catch(() => false);

  if (isAnnouncementPresent) {
    console.log('\n╔══════════════════════════════════════════════════════════════════╗');
    console.log('║                    📢 SYSTEM ANNOUNCEMENT                        ║');
    console.log('╠══════════════════════════════════════════════════════════════════╣');

    // Extract the announcement content from the splash carousel
    const carousel = page.locator('#splashCarousel');
    const announcementText = await carousel.textContent().catch(() => 'Unable to extract announcement text');

    // Clean up and format the text for logging
    const cleanedText = announcementText?.trim().replace(/\s+/g, ' ') || 'No content found';

    // Log the announcement with word wrapping for readability
    const words = cleanedText.split(' ');
    let line = '║ ';
    for (const word of words) {
      if (line.length + word.length > 68) {
        console.log(line.padEnd(69) + '║');
        line = '║ ';
      }
      line += word + ' ';
    }
    if (line.trim() !== '║') {
      console.log(line.padEnd(69) + '║');
    }

    console.log('╚══════════════════════════════════════════════════════════════════╝\n');

    // Click OK to dismiss the announcement, then wait for it to actually close
    // (it fades out, and would otherwise be seen again as a "new" announcement)
    const clicked = await okButton.click({ timeout: 5000 }).then(() => true).catch(() => false);
    await okButton.waitFor({ state: 'hidden', timeout: 5000 }).catch(() => {});
    if (!clicked) return false;
    console.log('✓ Announcement acknowledged');
    return true;
  }
  return false;
}

test.describe('Punch Card Approval Automation', () => {
  test('login and approve all pending punch cards for Heather', async ({ page }) => {
    // Set a longer timeout for this test (10 minutes for many entries)
    test.setTimeout(30 * 60 * 1000); // 30 minutes
    const username = process.env.ACUMEN_EMPLOYER_USERNAME;
    const password = process.env.ACUMEN_EMPLOYER_PASSWORD;

    if (!username || !password) {
      throw new Error('ACUMEN_EMPLOYER_USERNAME and ACUMEN_EMPLOYER_PASSWORD must be set in .env file');
    }

    // Step 1: Login
    console.log('Navigating to login page...');
    await page.goto('https://acumen.dcisoftware.com/Mobile/MobileHome/Login');

    console.log('Logging in...');
    await page.getByPlaceholder('Username').fill(username);
    await page.getByPlaceholder('Password/ Pin').fill(password);
    await page.getByRole('button', { name: 'Sign In' }).click();

    // If this user is already signed in elsewhere (e.g. a browser tab), Acumen asks
    // whether to terminate the other session. Continue so the automation can proceed.
    const multiLogin = page.getByRole('dialog', { name: /Multiple Logins/ });
    const urlOrDialog = await Promise.race([
      page.waitForURL(/.*\/Mobile\/MobileHome(?!\/Login)/, { timeout: 15000 }).then(() => 'url'),
      multiLogin.waitFor({ state: 'visible', timeout: 15000 }).then(() => 'dialog'),
    ]).catch(() => 'timeout');
    if (urlOrDialog === 'dialog') {
      console.log('⚠ Another session for this user was active; terminating it and continuing');
      await multiLogin.getByRole('button', { name: 'Continue' }).click();
    }

    // Wait until we've left the login page
    await page.waitForURL(url => /\/Mobile\/MobileHome/i.test(url.pathname) && !/\/Login/i.test(url.pathname),
      { timeout: 15000 });

    // Acumen can stack several announcement / news-post popups after login; dismiss them all
    for (let i = 0; i < 5 && await handleAnnouncementIfPresent(page); i++) { /* keep dismissing */ }
    console.log('✓ Login successful!');

    // Step 2: Go straight to Pending Entries (no menu, so a leftover popup can't block it)
    console.log('\nOpening Pending Entries...');
    await page.goto('https://acumen.dcisoftware.com/Mobile/Entry/PendingEntries');
    await page.waitForLoadState('load');
    await expect(page, 'should still be signed in').toHaveURL(/\/Mobile\/Entry\/PendingEntries/);
    await expect(page.getByText(/Pending Entries/).first()).toBeVisible({ timeout: 10000 });
    console.log('✓ Navigated to Pending Entries');

    // Step 3: Read the pending list. The mobile list only renders ~30 entries at a
    // time, so we keep re-reading it until nothing approvable is left.
    const PENDING_URL = 'https://acumen.dcisoftware.com/Mobile/Entry/PendingEntries';
    type Entry = { href: string; text: string };
    const readList = async (): Promise<{ total: string; entries: Entry[] }> => {
      const header = (await page.textContent('h1, h2, .page-title, [class*="title"]').catch(() => '')) || '';
      const total = header.match(/\((\d+)\)/)?.[1] ?? '?';
      const entries = await page.locator('#entriesDiv a').evaluateAll(els => els.map(e => ({
        href: e.getAttribute('href') || '',
        text: (e.textContent || '').replace(/\s+/g, ' ').trim(),
      })));
      return { total, entries };
    };

    // SKIP_DATES="Nov 26, 2026;Nov 27, 2026" leaves entries for those service dates pending
    const skipDates = (process.env.SKIP_DATES || '').split(';').map(d => d.trim()).filter(Boolean);
    const isSkipped = (e: Entry) => skipDates.some(d => e.text.startsWith(d));

    let { total, entries } = await readList();
    console.log(`\nPending entries: ${total} total (${entries.length} shown on this page)`);
    if (skipDates.length) console.log(`Skipping service dates: ${skipDates.join(' | ')}`);

    if (entries.length === 0) {
      console.log('✓ No pending entries to approve!');
      return;
    }

    // DRY_RUN=1: list the pending entries and exit without approving anything
    if (process.env.DRY_RUN) {
      console.log('\nDRY RUN: nothing will be approved. Pending entries:');
      entries.forEach((l, i) => console.log(`  ${String(i + 1).padStart(3)}. ${isSkipped(l) ? '[SKIP] ' : ''}${l.text}   [${l.href}]`));
      return;
    }

    // Step 4: Approve entries one at a time until none are left (other than skipped/failed ones)
    const approved: string[] = [];
    const failed: string[] = [];
    const attempted = new Set<string>();

    while (true) {
      const next = entries.find(e => !isSkipped(e) && !attempted.has(e.href));
      if (!next) break;
      attempted.add(next.href);

      console.log(`\n━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━`);
      console.log(`[${approved.length + 1}] ${next.text}`);

      try {
        await page.goto(new URL(next.href, PENDING_URL).toString());
        await page.waitForLoadState('load');

        await page.locator('#btnApprovePunch').click({ timeout: 10000 });
        await page.locator('#btnSubmitApprove').click({ timeout: 10000 });

        const ok = await page.locator('text="Approved"').first()
          .waitFor({ state: 'visible', timeout: 10000 }).then(() => true).catch(() => false);
        if (ok) {
          console.log('  ✓ Approved');
          approved.push(next.text);
        } else {
          console.log('  ⚠ Could not confirm "Approved" status');
          failed.push(next.text);
        }
      } catch (err) {
        console.log(`  ✗ Failed: ${(err as Error).message.split('\n')[0]}`);
        failed.push(next.text);
      }

      await page.goto(PENDING_URL);
      await page.waitForLoadState('load');
      await page.locator('#entriesDiv').waitFor({ state: 'attached', timeout: 10000 }).catch(() => {});
      ({ total, entries } = await readList());
    }

    const skippedLeft = entries.filter(isSkipped);
    console.log(`\n━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━`);
    console.log(`✓ Automation complete!`);
    console.log(`  Approved: ${approved.length}`);
    console.log(`  Skipped (left pending on purpose): ${skippedLeft.length}`);
    skippedLeft.forEach(e => console.log(`    - ${e.text}`));
    console.log(`  Failed / unconfirmed: ${failed.length}`);
    failed.forEach(t => console.log(`    - ${t}`));
    console.log(`  Still pending in Acumen: ${total}`);
    console.log(`━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━\n`);
    expect(failed, 'some entries could not be approved').toEqual([]);
  });
});
