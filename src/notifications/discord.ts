import type { INotifier } from './notifier.interface.js';
import { createLogger } from '../core/logger.js';

const log = createLogger('discord');

export class DiscordNotifier implements INotifier {
  private readonly _webhookUrl: string;

  constructor(webhookUrl: string) {
    this._webhookUrl = webhookUrl;
  }

  async tradeBuy(symbol: string, price: number, size: number, reason: string): Promise<void> {
    if (!this._webhookUrl) return;

    await this._send({
      embeds: [{
        title: `BUY ${symbol}`,
        color: 0x00ff00,
        fields: [
          { name: 'Price', value: `$${price.toFixed(4)}`, inline: true },
          { name: 'Size', value: `${size}`, inline: true },
          { name: 'Reason', value: reason },
        ],
        timestamp: new Date().toISOString(),
      }],
    });
  }

  async tradeSell(symbol: string, price: number, pnl: number, reason: string): Promise<void> {
    if (!this._webhookUrl) return;

    const color = pnl >= 0 ? 0x00ff00 : 0xff0000;
    const emoji = pnl >= 0 ? '+' : '';

    await this._send({
      embeds: [{
        title: `SELL ${symbol}`,
        color,
        fields: [
          { name: 'Price', value: `$${price.toFixed(4)}`, inline: true },
          { name: 'PnL', value: `${emoji}$${pnl.toFixed(2)}`, inline: true },
          { name: 'Reason', value: reason },
        ],
        timestamp: new Date().toISOString(),
      }],
    });
  }

  async circuitBreaker(consecutiveStops: number, remaining: string): Promise<void> {
    if (!this._webhookUrl) return;

    await this._send({
      embeds: [{
        title: 'CIRCUIT BREAKER ACTIVATED',
        color: 0xff0000,
        fields: [
          { name: 'Consecutive Stops', value: `${consecutiveStops}`, inline: true },
          { name: 'Cooldown Remaining', value: remaining, inline: true },
        ],
        timestamp: new Date().toISOString(),
      }],
    });
  }

  async dailyLossLimit(dailyPnl: number, maxLoss: number): Promise<void> {
    if (!this._webhookUrl) return;

    await this._send({
      embeds: [{
        title: 'DAILY LOSS LIMIT HIT',
        color: 0xff0000,
        fields: [
          { name: 'Daily PnL', value: `$${dailyPnl.toFixed(2)}`, inline: true },
          { name: 'Max Allowed', value: `$${maxLoss.toFixed(2)}`, inline: true },
        ],
        timestamp: new Date().toISOString(),
      }],
    });
  }

  private async _send(body: Record<string, unknown>): Promise<void> {
    try {
      const res = await fetch(this._webhookUrl, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(body),
      });

      if (!res.ok) {
        log.warn({ status: res.status }, 'Discord webhook failed');
      }
    } catch (err) {
      log.warn({ err }, 'Discord webhook error');
    }
  }
}
