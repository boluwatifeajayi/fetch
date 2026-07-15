// Stateless, no DB — this is intentional. Notifications are fire-and-forget
// for now: we simulate sending and return immediately. No persistence, no
// delivery tracking, no retry-on-failure yet; add a notifications table
// (and a real queue/worker, not synchronous HTTP) when that's needed.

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

function sendPush(userId: string, type: string, payload: Record<string, unknown>): void {
  console.log(`[push] -> user ${userId} | ${type} | ${JSON.stringify(payload)}`);
}

function sendEmail(userId: string, type: string, payload: Record<string, unknown>): void {
  console.log(`[email] -> user ${userId} | ${type} | ${JSON.stringify(payload)}`);
}

function sendSms(userId: string, type: string, payload: Record<string, unknown>): void {
  console.log(`[sms] -> user ${userId} | ${type} | ${JSON.stringify(payload)}`);
}

const senders: Record<NotificationChannel, typeof sendPush> = {
  push: sendPush,
  email: sendEmail,
  sms: sendSms,
};

export function dispatchNotification(request: NotificationRequest): NotificationResult {
  const send = senders[request.channel];
  send(request.userId, request.type, request.payload);

  return {
    channel: request.channel,
    userId: request.userId,
    simulatedAt: new Date().toISOString(),
  };
}
