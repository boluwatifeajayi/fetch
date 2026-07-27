// Stateless, no DB — this is intentional. Notifications are fire-and-forget
// for now: we simulate sending and return immediately. No persistence, no
// delivery tracking, no retry-on-failure yet; add a notifications table
// (and a real queue/worker, not synchronous HTTP) when that's needed.

import type { Logger } from 'pino';
import { meter } from '../config/metrics.js';

const notificationsSentTotal = meter.createCounter('notifications_sent_total', {
  description: 'Notifications successfully sent',
});
// Stays at zero until sendPush/sendEmail/sendSms below are real provider
// integrations that can actually fail — the stubs always "succeed" by
// design (see the module doc comment). Defined now, not added later,
// so the metric exists and this file doesn't need touching again the
// day a real provider goes in.
const notificationsFailedTotal = meter.createCounter('notifications_failed_total', {
  description: 'Notifications that failed to send',
});

export type NotificationChannel = 'push' | 'email' | 'sms';

export interface NotificationRequest {
  userId: string;
  type: string;
  channel: NotificationChannel;
  payload: Record<string, unknown>;
}

export interface NotificationResult {
  channel: NotificationChannel;
  userId: string;
  simulatedAt: string;
}

// One stub function per channel, each independently swappable for a real
// provider (SNS, SES, Twilio, etc.) later without touching the
// controller/routes or dispatchNotification's dispatch logic below.

function sendPush(userId: string, type: string, payload: Record<string, unknown>, log: Logger): void {
  log.info({ userId, type, payload }, 'sending notification: push');
}

function sendEmail(userId: string, type: string, payload: Record<string, unknown>, log: Logger): void {
  log.info({ userId, type, payload }, 'sending notification: email');
}

function sendSms(userId: string, type: string, payload: Record<string, unknown>, log: Logger): void {
  log.info({ userId, type, payload }, 'sending notification: sms');
}

const senders: Record<NotificationChannel, typeof sendPush> = {
  push: sendPush,
  email: sendEmail,
  sms: sendSms,
};

export function dispatchNotification(request: NotificationRequest, log: Logger): NotificationResult {
  const send = senders[request.channel];
  const attributes = { channel: request.channel, type: request.type };
  try {
    send(request.userId, request.type, request.payload, log);
    notificationsSentTotal.add(1, attributes);
  } catch (err) {
    notificationsFailedTotal.add(1, attributes);
    throw err;
  }

  return {
    channel: request.channel,
    userId: request.userId,
    simulatedAt: new Date().toISOString(),
  };
}
