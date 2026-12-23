// What the screen tests share: Senders to look at, a stand-in for the desktop
// side, and a check that no test leaves an error behind in the console.

import { expect, test as base } from '@playwright/test';
import type { Locator, Page, WebSocketRoute } from '@playwright/test';
import { parseMessage, PROTOCOL_VERSION } from '../src/protocol/messages.ts';
import type { DeckLoaded, DeckState, Hello, Message, SourceStatus, TrackInfo } from '../src/protocol/messages.ts';
import type { LocalAddress, SenderInfo, SourceKind } from '../src/tauri.ts';
import { MockSender } from '../../tools/mock-sender/server.ts';
import type { MockSenderOptions } from '../../tools/mock-sender/server.ts';

// ---------------------------------------------------------------------------
// Senders
// ---------------------------------------------------------------------------

export interface RunningMock {
  port: number;
  /** One mock-sender command, e.g. "load 1". Fails the test if it is refused. */
  run: (command: string) => void;
  viewers: () => number;
  stop: () => Promise<void>;
}

export type StartMock = (options?: Partial<MockSenderOptions>) => Promise<RunningMock>;

/**
 * A partner's laptop that says exactly what a test tells it to, for what the
 * mock sender never does: refuse a code, go silent, have no waveforms.
 * The browser never reaches the network; Playwright answers for `address`.
 */
export class ScriptedSender {
  /** Every Viewer greeting received, in order. One per successful connection. */
  readonly hellos: Hello[] = [];
  /** Says nothing at all, as a laptop that dropped off the network. */
  silent = false;
  private readonly answer: (hello: Hello) => Message[];
  private socket: WebSocketRoute | null = null;

  private constructor(answer: (hello: Hello) => Message[]) {
    this.answer = answer;
  }

  static async at(page: Page, address: string, answer: (hello: Hello) => Message[]): Promise<ScriptedSender> {
    const sender = new ScriptedSender(answer);
    await page.routeWebSocket((url) => url.host === address, (socket) => sender.accept(socket));
    return sender;
  }

  send(...messages: Message[]): void {
    if (this.silent) return;
    if (this.socket === null) throw new Error('no Viewer has connected yet');
    for (const message of messages) this.socket.send(JSON.stringify(message));
  }

  private accept(socket: WebSocketRoute): void {
    socket.onMessage((data) => {
      const message = parseMessage(data.toString());
      if (message?.type === 'hello') {
        this.socket = socket;
        this.hellos.push(message);
        const answer = this.answer(message);
        this.send(...answer);
        // As the real Sender: it hangs up on a Viewer it has refused.
        if (answer.some((m) => m.type === 'error')) void socket.close();
      } else if (message?.type === 'ping' && this.socket === socket) {
        this.send({ type: 'pong', t_viewer: message.t_viewer, t_sender: performance.now() / 1000 });
      }
    });
  }
}

export function senderHello(name = "Partner's laptop", protocol = PROTOCOL_VERSION): Hello {
  return { type: 'hello', protocol, device_id: 'scripted', name, role: 'sender', app_version: '0.2.1', os: 'macos' };
}

export function sourceStatus(patch: Partial<SourceStatus> = {}): SourceStatus {
  return {
    type: 'source_status', software: 'traktor', software_version: '4.1', connected: true, decks: 2,
    reader: 'traktor', reader_status: 'receiving from Traktor', ...patch,
  };
}

/** A loaded deck as the Traktor and rekordbox readers send it: no waveform. */
export function deckLoaded(deck: number, track: Partial<TrackInfo> = {}, waveform: DeckLoaded['waveform'] = null): DeckLoaded {
  return {
    type: 'deck_loaded',
    deck,
    track: {
      track_id: `t${deck}`, title: `Track ${deck}`, artist: 'Test Artist', album: '', duration_s: 300, bpm_original: 125,
      key: { camelot: '8A', musical: 'Am' }, file_name: 'track.mp3', local: true, resolve_status: 'ok', ...track,
    },
    waveform,
  };
}

export function deckState(deck: number, patch: Partial<DeckState> = {}): DeckState {
  return {
    type: 'deck_state', deck, ts: performance.now() / 1000, pos_s: 60, bpm_current: 125,
    playing: false, is_master: false, on_air: false, ...patch,
  };
}

// ---------------------------------------------------------------------------
// The desktop side
// ---------------------------------------------------------------------------

type Args = Record<string, unknown>;

/**
 * Stands in for the Rust side of the app, which a browser does not have.
 * "My decks" are a real mock sender, so the buttons that drive them have a
 * visible effect. A test can replace the answer to any command.
 */
export class Desktop {
  readonly calls: { command: string; args: Args }[] = [];
  addresses: LocalAddress[] = [{ address: '192.168.1.70', interface: 'Wi-Fi' }];
  readerStatus = 'waiting for Traktor';
  /** Why sharing cannot start, in the words of the Rust side; null when it can. */
  startProblem: string | null = null;
  /** Linked: where a partner on this computer would be. */
  partnerPort = 47802;
  private readonly mine: RunningMock;
  private sharing: { source: SourceKind; link: boolean } | null = null;
  private readonly answers: Record<string, (args: Args) => unknown> = {
    start_sender: (args) => {
      if (this.startProblem !== null) throw new Error(this.startProblem);
      this.sharing = { source: args['source'] as SourceKind, link: args['link'] as boolean };
      return this.info();
    },
    sender_status: () => this.info(),
    stop_sender: () => {
      this.sharing = null;
    },
    network_addresses: () => this.addresses,
    mock_command: (args) => this.mine.run(args['command'] as string),
  };

  constructor(mine: RunningMock) {
    this.mine = mine;
  }

  /** Replaces the answer to one command. */
  answer(command: string, fn: (args: Args) => unknown): void {
    this.answers[command] = fn;
  }

  /** The running Sender, or null when nothing is shared. */
  private info(): SenderInfo | null {
    if (this.sharing === null) return null;
    const { source, link } = this.sharing;
    return {
      port: this.mine.port, source, decks: 2, connected: true, reader_status: this.readerStatus,
      viewers: this.mine.viewers(), demo: false, partner_port: link ? this.partnerPort : null,
    };
  }

  /** The commands sent so far, by name, without the ones the app repeats by itself. */
  commands(): string[] {
    return this.calls.map((c) => c.command).filter((c) => c !== 'sender_status' && c !== 'network_addresses');
  }

  async install(page: Page): Promise<void> {
    await page.exposeFunction('desktopInvoke', async (command: string, args: Args) => {
      this.calls.push({ command, args });
      try {
        return { ok: await this.answers[command]!(args) };
      } catch (e) {
        return { error: e instanceof Error ? e.message : String(e) };
      }
    });
    await page.addInitScript(() => {
      type Reply = { ok?: unknown; error?: string };
      const { desktopInvoke } = window as unknown as { desktopInvoke: (command: string, args: object) => Promise<Reply> };
      const invoke = async (command: string, args: object = {}): Promise<unknown> => {
        const reply = await desktopInvoke(command, args);
        // Tauri rejects with the plain text of the Rust error.
        if (reply.error !== undefined) throw reply.error;
        return reply.ok;
      };
      (window as unknown as { __TAURI__: object }).__TAURI__ = { core: { invoke } };
    });
  }
}

// ---------------------------------------------------------------------------
// Fixtures
// ---------------------------------------------------------------------------

interface Fixtures {
  /** Starts a real mock sender on a free port. Stopped when the test ends. */
  startMock: StartMock;
  /** The page as it runs in the desktop app. Use before `page.goto`. */
  desktop: Desktop;
  /** Applies to every test. */
  guards: void;
}

export const test = base.extend<Fixtures>({
  startMock: async ({}, use) => {
    const running: MockSender[] = [];
    await use(async (options = {}) => {
      const sender = new MockSender({ port: 0, demo: false, name: 'Mock Sender', ...options });
      running.push(sender);
      const port = await sender.start();
      return {
        port,
        run: (command) => {
          const error = sender.command(command);
          if (error !== null) throw new Error(`mock sender: ${error}`);
        },
        viewers: () => sender.viewerCount,
        stop: () => sender.stop(),
      };
    });
    await Promise.all(running.map((sender) => sender.stop()));
  },

  desktop: async ({ page, startMock }, use) => {
    const desktop = new Desktop(await startMock({ name: 'My laptop' }));
    await desktop.install(page);
    await use(desktop);
  },

  guards: [
    async ({ context, page }, use) => {
      // Never talk to a Face2Face DJ that happens to be running here, nor to a
      // real laptop: only to Senders a test started. A test's own route wins.
      await context.routeWebSocket(
        (url) => !['localhost', '127.0.0.1'].includes(url.hostname) || ['47801', '47802'].includes(url.port),
        (socket) => socket.close(),
      );
      const problems: string[] = [];
      page.on('pageerror', (error) => problems.push(error.message));
      page.on('console', (message) => {
        if (message.type() !== 'error') return;
        const { url } = message.location();
        // The browser's own remarks: a refused connection, which some tests are
        // about, and no icon for a browser tab, which the app's window has no use for.
        if (message.text().startsWith('WebSocket connection to') || url.endsWith('/favicon.ico')) return;
        problems.push(`${message.text()} (${url})`);
      });
      await use();
      expect(problems, 'errors in the browser console').toEqual([]);
    },
    { auto: true },
  ],
});

export { expect };

// ---------------------------------------------------------------------------
// Looking at the screen
// ---------------------------------------------------------------------------

export const deckCard = (page: Page, deck: number): Locator => page.locator(`[data-deck="${deck}"]`);

/** The time left on a deck, "-03:42". */
export const remaining = (page: Page, deck: number): Locator => deckCard(page, deck).getByText(/^-\d\d:\d\d$/);

/** Fails unless all of an element can be seen: inside the window, not cut off, and with nothing drawn over it. */
export async function expectUncovered(element: Locator): Promise<void> {
  await expect(element).toBeInViewport({ ratio: 0.95 });
  const covering = await element.evaluate((el) => {
    const { left, top, width, height } = el.getBoundingClientRect();
    for (const y of [0.2, 0.5, 0.8]) {
      for (const x of [0.1, 0.5, 0.9]) {
        const seen = document.elementFromPoint(left + width * x, top + height * y);
        if (seen === null || !(el.contains(seen) || seen.contains(el))) return seen?.className ?? 'outside the window';
      }
    }
    return null;
  });
  expect(covering, `what is drawn over "${await element.innerText()}"`).toBeNull();
}

/** The time left on a deck in seconds. */
export async function remainingS(page: Page, deck: number): Promise<number> {
  const [m, s] = (await remaining(page, deck).innerText()).slice(1).split(':');
  return Number(m) * 60 + Number(s);
}
