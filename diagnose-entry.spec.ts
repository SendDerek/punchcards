import { test, expect } from '@playwright/test';
import * as dotenv from 'dotenv';

dotenv.config();

/**
 * DIAGNOSTIC — clicks Save but never confirms, so nothing is submitted.
 *
 * Purpose: log in as the employee, open the New Entry form, fill the client,
 * date and BOTH time slots exactly the way submit-punchcards.spec.ts does,
 * then read back what the time widgets actually stored. This shows whether
 * the "6:30 AM / 3:30 PM" values are being committed correctly or mangled.
 *
 * It then clicks Save and logs Acumen's response (visible buttons, modal text,
 * business-rule violation table) before the Yes/confirm step, and pauses. It
 * never clicks Yes; the entry is only saved if you confirm it by hand.
 *
 * Run it headed so you can watch:
 *   npx playwright test diagnose-entry.spec.ts --project=chromium --headed
 */
test('DIAGNOSE: inspect New Entry time fields (no save)', async ({ page }) => {
  test.setTimeout(300000);

  const username = process.env.ACUMEN_EMPLOYEE_USERNAME;
  const password = process.env.ACUMEN_EMPLOYEE_PASSWORD;
  if (!username || !password) {
    throw new Error('ACUMEN_EMPLOYEE_USERNAME and ACUMEN_EMPLOYEE_PASSWORD must be set in .env');
  }

  // ── Login ──────────────────────────────────────────────────────────────
  console.log('\nLogging in...');
  await page.goto('https://acumen.dcisoftware.com/Mobile/MobileHome/Login');
  await page.getByPlaceholder('Username').fill(username);
  await page.getByPlaceholder('Password/ Pin').fill(password);
  await page.getByRole('button', { name: 'Sign In' }).click();
  await page.waitForURL(/.*\/Mobile\/MobileHome/, { timeout: 15000 });

  // Dismiss announcement splash if present
  const okButton = page.locator('#btnACK');
  if (await okButton.isVisible({ timeout: 2000 }).catch(() => false)) {
    await okButton.click();
    await page.waitForTimeout(500);
  }
  console.log('✓ Logged in\n');

  // ── Open New Entry form ────────────────────────────────────────────────
  console.log('Opening New Entry form...');
  await page.locator('#menu-button').click();
  await page.waitForTimeout(500);
  await page.locator('a[href="/Mobile/Entry/AddEntry"]').click();
  await page.waitForLoadState('load');
  await page.waitForTimeout(1000);

  // Client autocomplete
  console.log('Typing client "Kaden"...');
  await page.locator('#txtClientAccount').fill('Kaden');
  await page.locator('.ui-menu-item-wrapper:has-text("HILDRETH KADEN")').waitFor({ state: 'visible', timeout: 5000 });
  await page.waitForTimeout(500);
  await page.locator('.ui-menu-item-wrapper:has-text("HILDRETH KADEN")').first().click();
  await page.waitForTimeout(500);

  // Date
  const testDate = '06/17/2026';
  console.log(`Entering date ${testDate}...`);
  await page.locator('#PunchDate').fill(testDate);

  // ── Slot 1: 6:30 AM - 7:30 AM (filled exactly like the real script) ─────
  console.log('\nFilling SLOT 1 the way the script does: 6:30 AM -> 7:30 AM');
  await page.locator('#PunchInTime').clear();
  await page.locator('#PunchInTime').fill('6:30 AM');
  await page.locator('#PunchOutTime').clear();
  await page.locator('#PunchOutTime').fill('7:30 AM');
  await page.waitForTimeout(500);

  const readBack = async (label: string) => {
    const date = await page.locator('#PunchDate').inputValue().catch(() => '(n/a)');
    const inT = await page.locator('#PunchInTime').inputValue().catch(() => '(n/a)');
    const outT = await page.locator('#PunchOutTime').inputValue().catch(() => '(n/a)');
    console.log(`  [${label}] PunchDate="${date}"  PunchInTime="${inT}"  PunchOutTime="${outT}"`);
  };
  await readBack('SLOT 1 readback');

  // Now blur the fields (click elsewhere) to let any widget reformat, re-read
  await page.locator('#PunchDate').click();
  await page.waitForTimeout(300);
  await readBack('SLOT 1 after blur');

  // ── Slot 2: 3:30 PM - 6:30 PM — the critical AM/PM case ─────────────────
  console.log('\nFilling SLOT 2 the way the script does: 3:30 PM -> 6:30 PM');
  await page.locator('#PunchInTime').clear();
  await page.locator('#PunchInTime').fill('3:30 PM');
  await page.locator('#PunchOutTime').clear();
  await page.locator('#PunchOutTime').fill('6:30 PM');
  await page.waitForTimeout(500);
  await readBack('SLOT 2 readback');
  await page.locator('#PunchDate').click();
  await page.waitForTimeout(300);
  await readBack('SLOT 2 after blur');

  // Dump the raw outerHTML of the time inputs so we can see input type / masks
  const inHtml = await page.locator('#PunchInTime').evaluate(el => el.outerHTML).catch(() => '(n/a)');
  const outHtml = await page.locator('#PunchOutTime').evaluate(el => el.outerHTML).catch(() => '(n/a)');
  console.log('\n#PunchInTime  outerHTML:\n  ' + inHtml);
  console.log('\n#PunchOutTime outerHTML:\n  ' + outHtml);

  // ── Set valid slot-1 values, add the two reasons, then click SAVE and
  //    capture what the confirmation step actually looks like now. ─────────
  console.log('\nSetting SLOT 1 values (6:30 AM - 7:30 AM) + reasons, then SAVE to inspect the confirm modal...');
  await page.locator('#PunchInTime').clear();
  await page.locator('#PunchInTime').fill('6:30 AM');
  await page.locator('#PunchOutTime').clear();
  await page.locator('#PunchOutTime').fill('7:30 AM');

  // Reasons (same as real script)
  await page.locator('#drpCustomReason').selectOption({ label: 'Forgot to Clock In' });
  await page.locator('i.fa-plus-circle.add-icon').first().click();
  await page.waitForTimeout(500);
  await page.locator('#drpCustomReason').selectOption({ label: 'Forgot to Clock Out' });
  await page.locator('i.fa-plus-circle.add-icon').first().click();
  await page.waitForTimeout(500);

  console.log('Clicking Save (#btnSubmitTransactionForm)...');
  await page.locator('#btnSubmitTransactionForm').click();
  await page.waitForTimeout(2500);

  // Report any error label
  const errEl = page.locator('#lblErrorMaxMIN');
  const errVisible = await errEl.isVisible().catch(() => false);
  console.log(`\n#lblErrorMaxMIN visible? ${errVisible}`);
  if (errVisible) {
    console.log('  error text: ' + (await errEl.textContent())?.trim());
  }

  // Dump EVERY currently-visible button so we can see what replaced "Yes"
  const buttons = await page.locator('button:visible, input[type="button"]:visible, input[type="submit"]:visible')
    .evaluateAll(els => els.map(e => ({
      tag: e.tagName,
      id: (e as HTMLElement).id,
      text: (e.textContent || (e as HTMLInputElement).value || '').trim(),
    })));
  console.log('\nVisible buttons on the page right now:');
  for (const b of buttons) {
    console.log(`  <${b.tag}> id="${b.id}" text="${b.text}"`);
  }

  // Dump any visible modal/dialog text
  const modalText = await page.locator('.modal:visible, [role="dialog"]:visible, .swal2-popup:visible')
    .first().textContent().catch(() => null);
  console.log('\nVisible modal/dialog text: ' + (modalText ? modalText.trim().replace(/\s+/g, ' ') : '(none found)'));

  // Dump the violation table rows specifically (which rule + numbers)
  const violationRows = await page.evaluate(() => {
    const tables = Array.from(document.querySelectorAll('table'));
    const out: string[] = [];
    for (const t of tables) {
      const txt = (t.textContent || '');
      if (/Business Rule|Monthly Maximum|Times Used|Authorization Remaining/i.test(txt)) {
        const rows = Array.from(t.querySelectorAll('tr'));
        for (const r of rows) {
          const cells = Array.from(r.querySelectorAll('th,td')).map(c => (c.textContent || '').trim());
          if (cells.some(c => c.length)) out.push(cells.join(' | '));
        }
      }
    }
    return out;
  });
  console.log('\nViolation table rows:');
  if (violationRows.length === 0) console.log('  (no violation table found)');
  for (const r of violationRows) console.log('  ' + r);

  console.log('\n>>> Paused. Review the buttons above. NOTHING has been confirmed/saved yet.');
  console.log('>>> If a confirm dialog is showing, you can click it manually to actually save today\'s entry,');
  console.log('>>> or just close the window to abort.\n');
  await page.pause();
});
