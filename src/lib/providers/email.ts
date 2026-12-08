export interface CapturedEmail {
  id: string;
  to: string;
  from: string;
  subject: string;
  text: string;
  sentAt: string;
  metadata?: Record<string, unknown>;
}

const capturedEmails: CapturedEmail[] = [];

export async function sendEmail(input: {
  to: string;
  subject: string;
  text: string;
  metadata?: Record<string, unknown>;
}): Promise<CapturedEmail> {
  const record: CapturedEmail = {
    id: `eml_${Date.now()}_${Math.random().toString(36).slice(2, 8)}`,
    to: input.to,
    from: process.env.EMAIL_FROM || "projects@xperie.nz",
    subject: input.subject,
    text: input.text,
    sentAt: new Date().toISOString(),
    metadata: input.metadata,
  };
  capturedEmails.push(record);
  return record;
}

export function getCapturedEmails(): CapturedEmail[] {
  return [...capturedEmails];
}

export function clearCapturedEmails(): void {
  capturedEmails.length = 0;
}
