// Alerts for the apps' admins, called by TripBook's Worker over a service binding to this named entrypoint
// (TripBook wrangler.toml: [[services]] ADMIN_ALERTS -> flightview, entrypoint "AdminAlerts"). A named entrypoint can't be
// reached from the internet, only by bound Workers, so it needs no secret. Pushes go to the admins' FlightView phones
// (fv_push_tokens; accounts are TripBook's, so the ids are the same).
import { WorkerEntrypoint } from 'cloudflare:workers';
import { sendPush } from './alerts.js';

export class AdminAlerts extends WorkerEntrypoint {
  /** Someone joined the waitlist: tell the admins, and open TripBook's Members when they tap it. */
  async waitlistJoined({ adminIds = [], name = '', email = '' } = {}) {
    const ids = adminIds.map(Number).filter(Number.isInteger);
    if (!ids.length) return { sent: 0 };
    const { results } = await this.env.DB.prepare(`SELECT token FROM fv_push_tokens WHERE user_id IN (${ids.map(() => '?').join(',')})`).bind(...ids).all();
    if (!results.length) return { sent: 0 };
    const who = [name, email && name ? `(${email})` : email].filter(Boolean).join(' ') || 'Someone';
    const messages = results.map(r => ({ to: r.token, title: 'New sign-up waiting', body: `${who} wants to use TripBook and FlightView. Tap to approve or decline.`,
      sound: 'default', data: { kind: 'waitlist', url: 'tripbook://members' } }));
    await sendPush(this.env, messages);
    return { sent: messages.length };
  }
}
