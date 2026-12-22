import { configureEmail } from './email.mjs';

let delivery;
try {
  delivery = configureEmail(process.env, false, process.env.SUPPORT_ORIGIN);
  if (!delivery.verify) throw new Error('Set SUPPORT_SMTP_HOST or SUPPORT_SES_REGION and configure the sender before checking SMTP.');
  await delivery.verify();
  console.log(`${delivery.provider === 'ses' ? 'Amazon SES' : 'SMTP'} connection verified. No message was sent.`);
} catch (error) {
  const code = /^[A-Z0-9_]+$/.test(error.code || '') ? ' (' + error.code + ')' : '';
  console.error(delivery?.verify ? 'SMTP connection failed' + code + '. Check the endpoint and credentials.' : error.message);
  process.exitCode = 1;
} finally {
  delivery?.close?.();
}
