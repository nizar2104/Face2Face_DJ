// Linking with a partner, and sharing my own decks: the desktop app's screens.

import type { Page } from '@playwright/test';
import { deckCard, deckLoaded, deckState, expect, ScriptedSender, senderHello, sourceStatus, test } from './fixtures.ts';
import type { Hello } from '../src/protocol/messages.ts';

const PARTNER = '192.168.1.80';
const CODE = '483920';
const REFUSED = "Wrong pairing code. Check the code shown on your partner's laptop.";

/** The partner's laptop, which wants `CODE`, as the real Sender does. */
const partnerLaptop = (page: Page): Promise<ScriptedSender> =>
  ScriptedSender.at(page, `${PARTNER}:47801`, (hello: Hello) =>
    hello.pair_code === CODE
      ? [senderHello('Laptop B'), sourceStatus(), deckLoaded(1, { title: 'Partner Track' }), deckState(1)]
      : [{ type: 'error', code: 'pairing_failed', message: REFUSED }],
  );

async function enterPartner(page: Page, address: string, code: string): Promise<void> {
  await page.getByLabel("Partner's address").fill(address);
  await page.getByLabel("Partner's code").fill(code);
  await page.getByRole('button', { name: 'Link', exact: true }).click();
}

test.describe('linking', () => {
  test('shows what the partner has to type: this laptop’s address and code', async ({ page, desktop }) => {
    desktop.addresses = [{ address: '192.168.1.70', interface: 'Wi-Fi' }, { address: '10.0.0.5', interface: 'Ethernet' }];
    await page.goto('/');
    await page.getByRole('button', { name: /Link up/ }).click();

    await expect(page.getByText('192.168.1.70')).toBeInViewport({ ratio: 1 });
    await expect(page.getByText('10.0.0.5')).toBeInViewport({ ratio: 1 });
    const shown = page.getByText(/^\d{3} \d{3}$/);
    await expect(shown).toBeInViewport({ ratio: 1 });
    // The code on the screen has to be the one the Sender checks.
    const started = desktop.calls.find((call) => call.command === 'start_sender')!;
    expect(started.args['link']).toBe(true);
    expect(started.args['code']).toBe((await shown.innerText()).replace(' ', ''));
  });

  test('keeps the same code after a restart', async ({ page, desktop }) => {
    desktop.addresses = [{ address: '192.168.1.70', interface: 'Wi-Fi' }];
    await page.goto('/?role=link');
    const shown = page.getByText(/^\d{3} \d{3}$/);
    const code = await shown.innerText();
    await page.reload();
    await expect(shown).toHaveText(code);
  });

  test('says so when this laptop is on no network, until it joins one', async ({ page, desktop }) => {
    desktop.addresses = [];
    await page.goto('/?role=link');
    await expect(page.getByText('This laptop is not on a network.')).toBeVisible();
    desktop.addresses = [{ address: '192.168.1.70', interface: 'Wi-Fi' }];
    await expect(page.getByText('192.168.1.70')).toBeVisible();
  });

  test('explains a missing or mistyped address and code', async ({ page, desktop }) => {
    const partner = await partnerLaptop(page);
    await page.goto('/?role=link');
    await expect(page.getByText(desktop.addresses[0]!.address)).toBeVisible();

    await page.getByRole('button', { name: 'Link', exact: true }).click();
    await expect(page.getByText(/Enter the address shown on your partner's laptop/)).toBeInViewport({ ratio: 1 });
    await enterPartner(page, '192.168.1', CODE);
    await expect(page.getByText(/Enter the address shown on your partner's laptop/)).toBeVisible();
    await enterPartner(page, PARTNER, '4839');
    await expect(page.getByText(/Enter the 6-digit code/)).toBeInViewport({ ratio: 1 });
    expect(partner.hellos).toHaveLength(0);
  });

  test('links to the partner, and remembers them after a restart', async ({ page, desktop }) => {
    const partner = await partnerLaptop(page);
    await page.goto('/?role=link');
    await enterPartner(page, PARTNER, '483 920'); // typed as it is shown
    await expect(deckCard(page, 1).getByText('Partner Track')).toBeVisible();
    await expect(page.getByText('From Laptop B')).toBeVisible();
    expect(partner.hellos.at(-1)!.pair_code).toBe(CODE);

    await page.reload();
    await expect(deckCard(page, 1).getByText('Partner Track')).toBeVisible();
    expect(desktop.commands()).toContain('start_sender');
  });

  test('a refused code can be corrected, and is not tried over and over', async ({ page, desktop }) => {
    const partner = await partnerLaptop(page);
    await page.goto('/?role=link');
    await enterPartner(page, PARTNER, '111111');
    await expect(page.getByText(REFUSED)).toBeVisible();
    // Longer than the first two reconnect delays (0.5 s and 1 s) together:
    // repeating a wrong code makes the partner's laptop slower to answer.
    await page.waitForTimeout(2000);
    expect(partner.hellos).toHaveLength(1);

    await page.getByRole('button', { name: 'Correct the code' }).click();
    await expect(page.getByLabel("Partner's address")).toHaveValue(PARTNER);
    await enterPartner(page, PARTNER, CODE);
    await expect(deckCard(page, 1).getByText('Partner Track')).toBeVisible();
    expect(partner.hellos.map((hello) => hello.pair_code)).toEqual(['111111', CODE]);
    expect(desktop.commands()).not.toContain('stop_sender');
  });

  test('a partner on this computer needs no address or code', async ({ page, desktop, startMock }) => {
    const other = await startMock({ name: 'Second window' });
    other.run('load 1 3');
    desktop.partnerPort = other.port;
    await page.goto('/?role=link');
    await page.getByRole('button', { name: 'My partner is on this computer' }).click();
    await expect(page.getByText('From Second window')).toBeVisible();
    await expect(deckCard(page, 1).getByText('Low Orbit')).toBeVisible();
  });

  test('changing the partner can be cancelled', async ({ page, desktop }) => {
    await partnerLaptop(page);
    await page.goto(`/?role=link&partner=${PARTNER}&code=${CODE}`);
    await expect(deckCard(page, 1).getByText('Partner Track')).toBeVisible();
    await page.getByRole('button', { name: 'Partner', exact: true }).click();
    await expect(page.getByLabel("Partner's address")).toHaveValue(PARTNER);
    await page.getByRole('button', { name: 'Cancel' }).click();
    await expect(deckCard(page, 1).getByText('Partner Track')).toBeVisible();
    expect(desktop.commands()).not.toContain('stop_sender');
  });
});

test.describe('sharing', () => {
  test('shows how to reach this laptop, who is watching, and a preview of my decks', async ({ page, desktop }) => {
    await page.goto('/?role=sender');
    // The preview is a viewer like any other.
    await expect(page.getByText(/192\.168\.1\.70 · code \d{3} \d{3} · 1 viewer$/)).toBeVisible();
    await expect(page.getByText('From My laptop')).toBeVisible();
    expect(desktop.calls.find((call) => call.command === 'start_sender')!.args['link']).toBe(false);
  });

  test('the mock deck buttons drive the decks', async ({ page, desktop }) => {
    await page.goto('/?role=sender');
    await page.getByRole('button', { name: 'Load' }).click();
    await expect(deckCard(page, 1).getByText('Neon Tide')).toBeVisible();
    await page.getByRole('button', { name: 'Play', exact: true }).click();
    await expect(deckCard(page, 1).getByTitle('Playing')).toBeVisible();
    await page.getByRole('button', { name: '+', exact: true }).click();
    await expect(deckCard(page, 1).getByText('124.62', { exact: true })).toBeVisible(); // 124 BPM + 0.5 %
    await page.getByRole('button', { name: 'Pause' }).click();
    await expect(deckCard(page, 1).getByTitle('Paused')).toBeVisible();
    await page.getByRole('button', { name: 'D2' }).click();
    await page.getByRole('button', { name: 'Load' }).click();
    await expect(deckCard(page, 2).getByText('Glass Garden')).toBeVisible();
    await page.getByRole('button', { name: 'Eject' }).click();
    await expect(deckCard(page, 2).getByText('Deck empty')).toBeVisible();
    expect(desktop.commands().filter((command) => command === 'mock_command')).toHaveLength(6);
  });

  test('choosing the DJ software restarts sharing from it and shows what it is waiting for', async ({ page, desktop }) => {
    await page.goto('/?role=sender');
    await expect(page.getByRole('button', { name: 'Eject' })).toBeVisible();
    await page.getByLabel('Where my decks come from').selectOption('Traktor');
    await expect(page.getByText(/Traktor: waiting for Traktor/)).toBeVisible();
    await expect(page.getByRole('button', { name: 'Eject' })).toBeHidden(); // only mock decks have test buttons
    expect(desktop.calls.filter((call) => call.command === 'start_sender').at(-1)!.args['source']).toBe('traktor');
    desktop.readerStatus = 'receiving from Traktor';
    await expect(page.getByText(/Traktor: receiving from Traktor/)).toBeVisible();
  });

  test('says why sharing could not start, and starts once it can', async ({ page, desktop }) => {
    desktop.startProblem = 'port 47801 is in use';
    await page.goto('/?role=sender');
    await expect(page.getByText('port 47801 is in use')).toBeVisible();
    desktop.startProblem = null;
    await expect(page.getByText(/Sharing mock decks/)).toBeVisible();
    await expect(page.getByText('port 47801 is in use')).toBeHidden();
  });

  test('Home stops sharing, even with a status check still on its way', async ({ page, desktop }) => {
    await page.goto('/?role=sender');
    await expect(page.getByText(/Sharing mock decks/)).toBeVisible();

    // The next status check is answered only after leaving, with "no Sender".
    let answerLate = (): void => undefined;
    const asked = new Promise<void>((checking) => {
      desktop.answer('sender_status', () => new Promise((resolve) => {
        answerLate = () => resolve(null);
        checking();
      }));
    });
    await asked;
    await page.getByRole('button', { name: 'Home' }).click();
    await expect(page.getByRole('button', { name: /Link up/ })).toBeVisible();
    await expect.poll(() => desktop.commands().at(-1)).toBe('stop_sender');
    answerLate();
    // Give a wrong restart the time to happen: more than one check interval.
    await page.waitForTimeout(1500);
    expect(desktop.commands().at(-1), 'the decks are shared again from the start screen').toBe('stop_sender');
  });
});
