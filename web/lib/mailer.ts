/**
 * Outbound email over SMTP (nodemailer). Configured via SMTP_* env vars —
 * works with a Gmail app password, Brevo, or any SMTP relay. When unset the
 * OTP route falls back to logging the code in dev / a 503 in production.
 */
import nodemailer from "nodemailer";

export function emailConfigured(): boolean {
  return Boolean(process.env.SMTP_USER && process.env.SMTP_PASS);
}

export async function sendEmail(to: string, subject: string, text: string): Promise<void> {
  const host = process.env.SMTP_HOST ?? "smtp.gmail.com";
  const port = Number(process.env.SMTP_PORT ?? 465);
  const transporter = nodemailer.createTransport({
    host,
    port,
    secure: port === 465,
    auth: { user: process.env.SMTP_USER, pass: process.env.SMTP_PASS },
  });
  await transporter.sendMail({
    from: process.env.SMTP_FROM ?? `WeSharePhotos <${process.env.SMTP_USER}>`,
    to,
    subject,
    text,
  });
}
