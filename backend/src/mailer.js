import nodemailer from 'nodemailer';
import { mkdir, writeFile } from 'node:fs/promises';
import { join } from 'node:path';

// SCRUM-61: how invoice emails leave the server.
// - SMTP_HOST is set (for example a Gmail app password in backend/.env):
//   emails are really sent.
// - Otherwise: each email is written as an .eml file to the outbox folder,
//   so everyone can run the project without mail settings and open the email
//   (with its PDF attachment) in any mail program.
// Passwords come only from the environment and are never logged.

export function mailerFromEnv(env = process.env, { outboxDir } = {}) {
  if (env.SMTP_HOST) {
    const port = Number(env.SMTP_PORT ?? 587);
    const transport = nodemailer.createTransport({
      host: env.SMTP_HOST,
      port,
      secure: port === 465,
      auth: env.SMTP_USER
        ? { user: env.SMTP_USER, pass: env.SMTP_PASS }
        : undefined,
    });
    const from = env.MAIL_FROM || env.SMTP_USER;
    if (!from) throw new Error('Set MAIL_FROM or SMTP_USER to send email.');
    return {
      kind: 'smtp',
      describe: `SMTP ${env.SMTP_HOST}:${port}`,
      async send(message) {
        await transport.sendMail({ from, ...message });
      },
    };
  }
  return outboxMailer(env.MAIL_OUTBOX_DIR || outboxDir, env.MAIL_FROM);
}

/** Writes each email to `<dir>/<invoice number>.eml` instead of sending it. */
export function outboxMailer(dir, from = 'Takıştır <no-reply@takistir.local>') {
  if (!dir) throw new Error('An outbox folder is required.');
  const transport = nodemailer.createTransport({
    streamTransport: true,
    buffer: true,
    newline: 'unix',
  });
  return {
    kind: 'outbox',
    describe: `outbox folder ${dir}`,
    async send(message) {
      const { message: eml } = await transport.sendMail({ from, ...message });
      await mkdir(dir, { recursive: true });
      // "<TK-F-1001@takistir.local>" is saved as TK-F-1001.eml
      const name = String(message.messageId ?? Date.now())
        .replace(/^<|@.*$/g, '')
        .replace(/[^A-Za-z0-9._-]/g, '_');
      await writeFile(join(dir, `${name}.eml`), eml);
    },
  };
}
