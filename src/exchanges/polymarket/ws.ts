import { EventEmitter } from 'node:events';
import { createLogger } from '../../core/logger.js';

const log = createLogger('polymarket-ws');

const DEFAULT_WS_URL = 'wss://ws-subscriptions-clob.polymarket.com/ws/market';
const RECONNECT_DELAY_MS = 5_000;

export interface PolymarketWsConfig {
  url?: string;
  reconnect?: boolean;
  reconnectDelay?: number;
}

type UpdateCallback = (tokenId: string, data: unknown) => void;

export class PolymarketWebSocket extends EventEmitter {
  private ws: WebSocket | null = null;
  private readonly url: string;
  private readonly reconnect: boolean;
  private readonly reconnectDelay: number;
  private subscribedTokens: Set<string> = new Set();
  private updateCallbacks: UpdateCallback[] = [];
  private closing = false;
  private reconnectTimer: ReturnType<typeof setTimeout> | null = null;

  constructor(config?: PolymarketWsConfig) {
    super();
    this.url = config?.url ?? DEFAULT_WS_URL;
    this.reconnect = config?.reconnect ?? true;
    this.reconnectDelay = config?.reconnectDelay ?? RECONNECT_DELAY_MS;
  }

  /** Connect to the Polymarket WebSocket. */
  connect(url?: string): void {
    const target = url ?? this.url;
    this.closing = false;

    log.info({ url: target }, 'connecting to Polymarket WebSocket');

    this.ws = new WebSocket(target);

    this.ws.addEventListener('open', () => {
      log.info('WebSocket connected');
      this.emit('connected');

      // Re-subscribe to any previously subscribed tokens
      if (this.subscribedTokens.size > 0) {
        this._sendSubscription([...this.subscribedTokens]);
      }
    });

    this.ws.addEventListener('message', (event: MessageEvent) => {
      try {
        const raw = typeof event.data === 'string'
          ? event.data
          : event.data.toString();
        const msg = JSON.parse(raw) as Record<string, unknown>;

        this._handleMessage(msg);
      } catch (err) {
        log.warn({ err }, 'failed to parse WebSocket message');
      }
    });

    this.ws.addEventListener('close', (event: CloseEvent) => {
      log.info({ code: event.code, reason: event.reason }, 'WebSocket disconnected');
      this.emit('disconnected', event.code, event.reason);
      this.ws = null;

      if (!this.closing && this.reconnect) {
        this._scheduleReconnect();
      }
    });

    this.ws.addEventListener('error', (event: Event) => {
      log.error({ type: (event as ErrorEvent).message ?? 'unknown' }, 'WebSocket error');
      this.emit('error', event);
    });
  }

  /** Subscribe to order book updates for the given token IDs. */
  subscribe(tokenIds: string[]): void {
    for (const id of tokenIds) {
      this.subscribedTokens.add(id);
    }

    if (this.ws && this.ws.readyState === WebSocket.OPEN) {
      this._sendSubscription(tokenIds);
    } else {
      log.warn('WebSocket not connected; tokens queued for subscription on connect');
    }
  }

  /** Register a callback for order book / market updates. */
  onUpdate(callback: UpdateCallback): void {
    this.updateCallbacks.push(callback);
  }

  /** Gracefully close the WebSocket connection. */
  close(): void {
    this.closing = true;

    if (this.reconnectTimer) {
      clearTimeout(this.reconnectTimer);
      this.reconnectTimer = null;
    }

    if (this.ws) {
      log.info('closing WebSocket connection');
      this.ws.close(1000, 'client closing');
      this.ws = null;
    }

    this.updateCallbacks = [];
    this.subscribedTokens.clear();
  }

  /** Check if the WebSocket is currently connected. */
  get connected(): boolean {
    return this.ws !== null && this.ws.readyState === WebSocket.OPEN;
  }

  // ── Private ──

  private _sendSubscription(tokenIds: string[]): void {
    if (!this.ws || this.ws.readyState !== WebSocket.OPEN) return;

    // Polymarket CLOB WebSocket subscription format
    const message = JSON.stringify({
      type: 'subscribe',
      channel: 'market',
      assets_ids: tokenIds,
    });

    this.ws.send(message);
    log.info({ tokenIds: tokenIds.length }, 'subscribed to %d tokens', tokenIds.length);
  }

  private _handleMessage(msg: Record<string, unknown>): void {
    // Polymarket sends updates with an asset_id field identifying the token
    const tokenId = (msg['asset_id'] as string) ?? (msg['token_id'] as string);

    if (tokenId) {
      for (const cb of this.updateCallbacks) {
        try {
          cb(tokenId, msg);
        } catch (err) {
          log.error({ err, tokenId }, 'error in update callback');
        }
      }

      this.emit('update', tokenId, msg);
    }

    // Handle heartbeat / ping-pong
    if (msg['type'] === 'ping') {
      this.ws?.send(JSON.stringify({ type: 'pong' }));
    }
  }

  private _scheduleReconnect(): void {
    if (this.reconnectTimer) return;

    log.info(
      { delayMs: this.reconnectDelay },
      'scheduling reconnect in %dms',
      this.reconnectDelay,
    );

    this.reconnectTimer = setTimeout(() => {
      this.reconnectTimer = null;
      this.connect();
    }, this.reconnectDelay);
  }
}
