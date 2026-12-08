export interface CapturedWhatsAppMessage {
  id: string;
  toUserId: string;
  phone: string;
  template: string;
  url: string;
  sentAt: string;
}

const capturedWa: CapturedWhatsAppMessage[] = [];

/**
 * Local fake WhatsApp sender.
 * Enforces PRD §9 rule: WhatsApp links navigate ONLY and must NEVER carry auth tokens.
 */
export async function sendWhatsAppNotification(input: {
  toUserId: string;
  phone: string;
  template: string;
  url: string;
}): Promise<CapturedWhatsAppMessage> {
  if (/token=|session=|auth=|jwt=/i.test(input.url)) {
    throw new Error("SECURITY VIOLATION: WhatsApp links must never carry authentication tokens.");
  }
  const record: CapturedWhatsAppMessage = {
    id: `wa_${Date.now()}_${Math.random().toString(36).slice(2, 8)}`,
    toUserId: input.toUserId,
    phone: input.phone,
    template: input.template,
    url: input.url,
    sentAt: new Date().toISOString(),
  };
  capturedWa.push(record);
  return record;
}

export function getCapturedWhatsAppMessages(): CapturedWhatsAppMessage[] {
  return [...capturedWa];
}

export function clearCapturedWhatsAppMessages(): void {
  capturedWa.length = 0;
}
