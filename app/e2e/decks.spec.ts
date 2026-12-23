// The decks as the partner sees them, over the real connection to a mock sender
// where it can show the case, and a scripted one where it cannot.

import type { Locator, Page } from '@playwright/test';
import {
  deckCard, deckLoaded, deckState, expect, expectUncovered, remaining, remainingS, ScriptedSender, senderHello, sourceStatus, test,
} from './fixtures.ts';
import type { StartMock } from './fixtures.ts';
import type { Message } from '../src/protocol/messages.ts';

const view = (page: Page, port: number): Promise<unknown> => page.goto(`/?role=viewer&sender=127.0.0.1:${port}`);

/** Opens the Viewer on a scripted Sender that greets with `messages`. */
async function viewScripted(page: Page, ...messages: Message[]): Promise<ScriptedSender> {
  const sender = await ScriptedSender.at(page, '192.168.1.80:47801', () => [senderHello(), ...messages]);
  await page.goto('/?role=viewer&sender=192.168.1.80:47801');
  return sender;
}

const picture = (canvas: Locator): Promise<string> => canvas.evaluate((c) => (c as HTMLCanvasElement).toDataURL());

/** Waits until a canvas shows the same picture for a while. */
async function settled(canvas: Locator): Promise<string> {
  let now = '';
  await expect(async () => {
    now = await picture(canvas);
    await canvas.page().waitForTimeout(300);
    expect(await picture(canvas) === now, 'the picture is still changing').toBe(true);
  }).toPass();
  return now;
}

test.describe('track details', () => {
  test('shows title, artist, tempo, key, master and on air for each deck', async ({ page, startMock }) => {
    const mock = await startMock();
    mock.run('load 1 1');
    mock.run('load 2 4');
    mock.run('play 1');
    await view(page, mock.port);

    const one = deckCard(page, 1);
    await expect(one.getByText('Neon Tide')).toBeVisible();
    await expect(one.getByText(/Mara Voss/)).toBeVisible();
    await expect(one.getByText('124.00', { exact: true })).toBeVisible();
    await expect(one.getByText('8A', { exact: true })).toBeVisible();
    await expect(one.getByTitle('Playing')).toBeVisible();
    await expect(one.getByText('MASTER')).toBeVisible();
    await expect(one.getByTitle('On air', { exact: true })).toBeVisible();

    const two = deckCard(page, 2);
    await expect(two.getByText('Paper Suns')).toBeVisible();
    await expect(two.getByText('128.00', { exact: true })).toBeVisible();
    await expect(two.getByText('10B', { exact: true })).toBeVisible();
    await expect(two.getByTitle('Paused')).toBeVisible();
    await expect(two.getByText('MASTER')).toBeHidden();
    await expect(two.getByTitle('On air', { exact: true })).toBeHidden();
    await expect(remaining(page, 2)).toHaveText('-04:59'); // 298.2 s, rounded up
  });

  test('follows the DJ: pitch, loop jump, master, load and eject', async ({ page, startMock }) => {
    const mock = await startMock();
    mock.run('load 1 1');
    await view(page, mock.port);
    await expect(remaining(page, 1)).toHaveText('-06:13');

    mock.run('pitch 1 1.6129');
    await expect(deckCard(page, 1).getByText('126.00', { exact: true })).toBeVisible();
    mock.run('jump 1 64'); // 64 beats at 124 BPM are 31 s
    await expect(remaining(page, 1)).toHaveText('-05:42');
    await expect(deckCard(page, 2).getByText('Deck empty')).toBeVisible();
    mock.run('load 2 3');
    await expect(deckCard(page, 2).getByText('Low Orbit')).toBeVisible();
    mock.run('master 2');
    await expect(deckCard(page, 2).getByText('MASTER')).toBeVisible();
    await expect(deckCard(page, 1).getByText('MASTER')).toBeHidden();
    mock.run('eject 1');
    await expect(deckCard(page, 1).getByText('Deck empty')).toBeVisible();
    await expect(deckCard(page, 1).getByText('Neon Tide')).toBeHidden();
  });

  test('the time left counts down in real time while playing, and stops with the deck', async ({ page, startMock }) => {
    const mock = await startMock();
    mock.run('load 1 1');
    mock.run('play 1');
    await view(page, mock.port);
    await expect(remaining(page, 1)).toBeVisible();

    const from = await remainingS(page, 1);
    const startedAt = Date.now();
    await expect.poll(() => remainingS(page, 1), { intervals: [100] }).toBeLessThanOrEqual(from - 4);
    const tookS = (Date.now() - startedAt) / 1000;
    // Four steps of the display are 3 to 4 seconds of music; a busy computer adds a little.
    expect(tookS).toBeGreaterThan(2.7);
    expect(tookS).toBeLessThan(5.5);

    mock.run('pause 1');
    await expect(deckCard(page, 1).getByTitle('Paused')).toBeVisible();
    await settled(deckCard(page, 1).locator('canvas').first());
    const stoppedAt = await remainingS(page, 1);
    await page.waitForTimeout(1500);
    expect(await remainingS(page, 1)).toBe(stoppedAt);
  });

  test('says what is missing instead of guessing', async ({ page }) => {
    await viewScripted(page,
      sourceStatus({ decks: 4 }),
      deckLoaded(1, { title: 'No Key', key: null, duration_s: 0 }),
      deckState(1),
      deckLoaded(2, { resolve_status: 'file_not_found' }),
      deckLoaded(3, { resolve_status: 'not_local' }),
      deckLoaded(4, { resolve_status: 'ambiguous' }),
    );
    await expect(deckCard(page, 1).getByText('No waveform')).toBeVisible();
    await expect(deckCard(page, 1).getByTitle(/^Key missing/)).toBeVisible();
    await expect(deckCard(page, 1).getByText('--:--')).toBeVisible(); // length unknown: no made-up time
    await expect(deckCard(page, 2).getByText('File not found')).toBeVisible();
    await expect(deckCard(page, 3).getByText('Local files only')).toBeVisible();
    await expect(deckCard(page, 4).getByText('Ambiguous track')).toBeVisible();
  });
});

test.describe('waveforms', () => {
  test('are drawn around a centre line, move while playing and stand still when paused', async ({ page, startMock }) => {
    const mock = await startMock();
    mock.run('load 1 1');
    mock.run('jump 1 64'); // away from the start, where the left half is empty
    await view(page, mock.port);
    const wave = deckCard(page, 1).locator('canvas').first();
    const overview = deckCard(page, 1).locator('canvas').last();
    await expect(deckCard(page, 1).locator('canvas')).toHaveCount(2);

    const still = await settled(wave);
    const drawn = await wave.evaluate((c) => {
      const canvas = c as HTMLCanvasElement;
      const { width, height } = canvas;
      const { data } = canvas.getContext('2d')!.getImageData(0, 0, width, height);
      const at = (x: number, y: number): number[] => [...data.subarray((y * width + x) * 4, (y * width + x) * 4 + 4)];
      // Columns with music in them: something painted away from the middle line.
      const columns = Array.from({ length: width }, (_, x) => x).filter((x) => at(x, Math.floor(height / 2) - 4)[3]! > 0);
      return { left: columns.filter((x) => x < width / 2).length / width, right: columns.filter((x) => x >= width / 2).length / width, playhead: at(Math.floor(width / 2), 1) };
    });
    expect(drawn.left, 'waveform left of the playhead').toBeGreaterThan(0.1);
    expect(drawn.right, 'waveform right of the playhead').toBeGreaterThan(0.1);
    const [r, g, b] = drawn.playhead;
    expect(r!, 'red playhead in the centre').toBeGreaterThan(Math.max(g!, b!) + 100);

    const overviewBefore = await picture(overview);
    mock.run('play 1');
    await expect.poll(async () => (await picture(wave)) !== still).toBe(true);
    await expect.poll(async () => (await picture(overview)) !== overviewBefore).toBe(true);
    mock.run('pause 1');
    await settled(wave);
  });

  test('zoom changes how much of the track is shown', async ({ page, startMock }) => {
    const mock = await startMock();
    mock.run('load 1 1');
    mock.run('jump 1 64');
    await view(page, mock.port);
    const wave = deckCard(page, 1).locator('canvas').first();
    const wide = await settled(wave);
    await page.getByRole('button', { name: '±4' }).click();
    await expect.poll(async () => (await picture(wave)) !== wide).toBe(true);
    await page.getByRole('button', { name: '±8' }).click();
    await expect.poll(async () => (await picture(wave)) === wide).toBe(true);
  });
});

test.describe('display settings', () => {
  test('layout and key notation are remembered after a restart', async ({ page, startMock }) => {
    const mock = await startMock();
    mock.run('load 1 1');
    mock.run('load 2 4');
    mock.run('play 2');
    await view(page, mock.port);
    await expect(page.locator('[data-deck]')).toHaveCount(2);

    await page.getByTitle('Layout: 4 decks').click();
    await expect(page.locator('[data-deck]')).toHaveCount(4);
    await page.getByTitle('Layout: master deck only').click();
    await expect(page.locator('[data-deck]')).toHaveCount(1);
    await expect(deckCard(page, 2).getByText('Paper Suns')).toBeVisible();
    await page.getByTitle(/^Key notation/).click();
    await page.reload();
    await expect(page.locator('[data-deck]')).toHaveCount(1);
    await expect(deckCard(page, 2)).toBeVisible();
    // The musical key first, the Camelot one small beside it.
    await expect(deckCard(page, 2).getByText(/^(D|10B)$/)).toHaveText(['D', '10B']);
  });

  test('four decks are shown when the DJ software has four', async ({ page, startMock }) => {
    const mock = await startMock({ decks: 4 });
    mock.run('load 3 2');
    await view(page, mock.port);
    await expect(page.locator('[data-deck]')).toHaveCount(4);
    await expect(deckCard(page, 3).getByText('Glass Garden')).toBeVisible();
  });
});

test.describe('the connection', () => {
  test('lost and found: holds the last picture, says so, and picks up again by itself', async ({ page, startMock }) => {
    const mock = await startMock();
    mock.run('load 1 1');
    mock.run('play 1');
    await view(page, mock.port);
    await expect(deckCard(page, 1).getByTitle('Playing')).toBeVisible();

    await mock.stop();
    const lost = page.getByText('Disconnected – showing last known. Reconnecting…');
    await expect(lost).toBeVisible();
    await expect(page.getByText('Offline')).toBeVisible();
    // A time that keeps running would look live while nothing is known.
    const held = await remainingS(page, 1);
    await page.waitForTimeout(1500);
    expect(await remainingS(page, 1)).toBe(held);
    await expect(deckCard(page, 1).getByText('Neon Tide')).toBeVisible();

    const again = await startMock({ port: mock.port });
    again.run('load 1 2');
    await expect(deckCard(page, 1).getByText('Glass Garden')).toBeVisible();
    await expect(lost).toBeHidden();
  });

  test('a partner who goes silent without hanging up is noticed', async ({ page }) => {
    // Wi-Fi that drops, or a laptop lid that closes: the connection never ends.
    const sender = await viewScripted(page, sourceStatus(), deckLoaded(1), deckState(1, { playing: true }));
    await expect(deckCard(page, 1).getByText('Track 1')).toBeVisible();
    sender.silent = true;
    await expect(page.getByText(/^Disconnected/)).toBeVisible();
    sender.silent = false;
    await expect(page.getByText(/^Disconnected/)).toBeHidden();
    await expect(deckCard(page, 1).getByText('Track 1')).toBeVisible();
  });

  test('says when the partner is there but their DJ software is not', async ({ page }) => {
    const sender = await viewScripted(page, sourceStatus({ connected: false }));
    const warning = page.getByText('Connected – DJ software not detected');
    await expect(warning).toBeVisible();
    sender.send(sourceStatus());
    await expect(warning).toBeHidden();
  });

  test('says to update when the two laptops run versions that do not fit', async ({ page }) => {
    await ScriptedSender.at(page, '192.168.1.80:47801', () => [senderHello('New laptop', 2)]);
    await page.goto('/?role=viewer&sender=192.168.1.80:47801');
    await expect(page.getByText(/Update Face2Face DJ on both computers/)).toBeVisible();
  });
});

test.describe('fits the window', () => {
  /** Deck, title and time left of both decks. */
  async function expectReadable(page: Page): Promise<void> {
    for (const [deck, title] of [[1, 'Neon Tide'], [2, 'Paper Suns']] as const) {
      const card = deckCard(page, deck);
      for (const part of [card.getByText(`DECK ${deck}`), card.getByText(title), remaining(page, deck)]) {
        await expectUncovered(part);
      }
    }
  }

  test('viewing, at the normal size and at the smallest', async ({ page, startMock }) => {
    const mock = await startMock();
    mock.run('load 1 1');
    mock.run('load 2 4');
    await view(page, mock.port);
    await expectReadable(page);
    await page.setViewportSize({ width: 360, height: 160 });
    await expectReadable(page);
  });

  /** Linked to a partner with two decks loaded. */
  async function link(page: Page, startMock: StartMock): Promise<void> {
    const partner = await startMock();
    partner.run('load 1 1');
    partner.run('load 2 4');
    await page.goto(`/?role=link&partner=127.0.0.1:${partner.port}&code=483920`);
    await expect(deckCard(page, 2).getByText('Paper Suns')).toBeVisible();
    await expect(remaining(page, 2)).toBeVisible();
  }
  const latency = (page: Page): Locator => page.getByText(/Local \d+\.\d ms$/);

  test('linked, at the normal size', async ({ page, desktop, startMock }) => {
    await link(page, startMock);
    await expectReadable(page);
    await expectUncovered(latency(page));
    expect(desktop.commands()).toContain('start_sender');
  });

  test('linked, at the smallest size', async ({ page, desktop, startMock }) => {
    await link(page, startMock);
    await expect(latency(page)).toBeVisible();
    expect(desktop.commands()).toContain('start_sender');
    await page.setViewportSize({ width: 360, height: 160 });
    // Expected to fail for now. Once this passes, Playwright says so: remove the line.
    test.fail(true, 'Known problem: deck 1 is drawn over the top line of deck 2, and the latency runs off the edge.');
    await expectReadable(page);
    await expectUncovered(latency(page));
  });
});
