import nodemailer from 'nodemailer';

function escapeHtml(value) {
  return String(value ?? '')
    .replaceAll('&', '&amp;')
    .replaceAll('<', '&lt;')
    .replaceAll('>', '&gt;')
    .replaceAll('"', '&quot;')
    .replaceAll("'", '&#39;');
}

function oneLine(value, maxLength) {
  const line = String(value ?? '').replace(/\s+/g, ' ').trim();
  return line.length > maxLength ? `${line.slice(0, maxLength - 1)}…` : line;
}

function postUrl(post) {
  if (post.permalink) {
    try {
      const url = new URL(post.permalink, 'https://www.reddit.com');
      const host = url.hostname.toLowerCase();
      if (
        ['http:', 'https:'].includes(url.protocol) &&
        (host === 'reddit.com' || host.endsWith('.reddit.com'))
      ) {
        return url.href;
      }
    } catch {
      // Fall through to the constructed URL.
    }
  }
  return `https://www.reddit.com/r/${encodeURIComponent(post.subreddit || 'all')}/comments/${encodeURIComponent(post.id)}/`;
}

function excerpt(selftext, maxLength = 400) {
  const text = String(selftext ?? '').replace(/\s+/g, ' ').trim();
  if (!text) return '';
  return text.length > maxLength ? `${text.slice(0, maxLength - 1)}…` : text;
}

function alertContent({ subscription, post, matchedKeywords, baseUrl }) {
  const url = postUrl(post);
  const keywords = matchedKeywords.join(', ');
  const created = post.createdUtc
    ? new Date(post.createdUtc * 1000).toUTCString()
    : 'unknown time';
  const preview = excerpt(post.selftext);
  const subject = oneLine(
    `Reddilert: r/${subscription.subreddit} — ${post.title || '(untitled post)'}`,
    150,
  );

  const text = [
    `A new post in r/${subscription.subreddit} matches: ${keywords}`,
    '',
    post.title || '(untitled post)',
    url,
    '',
    `by u/${post.author || '[deleted]'} · ${created}`,
    ...(preview ? ['', preview] : []),
    '',
    `Manage alerts: ${baseUrl}/`,
  ].join('\n');

  const html = `
<div style="margin:0;padding:24px;background:#f6f7f9;font-family:-apple-system,BlinkMacSystemFont,'Segoe UI',Roboto,Helvetica,Arial,sans-serif;color:#1c1f24;">
  <div style="max-width:600px;margin:0 auto;background:#ffffff;border:1px solid #e3e6ea;border-radius:12px;padding:28px;">
    <p style="margin:0 0 8px;font-size:13px;letter-spacing:.04em;text-transform:uppercase;color:#8a5200;">New Reddit match</p>
    <p style="margin:0 0 18px;font-size:15px;color:#4b5563;">r/${escapeHtml(subscription.subreddit)} · matching <strong>${escapeHtml(keywords)}</strong></p>
    <h1 style="margin:0 0 12px;font-size:22px;line-height:1.3;">
      <a href="${escapeHtml(url)}" style="color:#0f172a;text-decoration:none;">${escapeHtml(post.title || '(untitled post)')}</a>
    </h1>
    <p style="margin:0 0 18px;font-size:13px;color:#6b7280;">by u/${escapeHtml(post.author || '[deleted]')} · ${escapeHtml(created)}</p>
    ${
      preview
        ? `<p style="margin:0 0 22px;font-size:15px;line-height:1.55;color:#374151;">${escapeHtml(preview)}</p>`
        : ''
    }
    <p style="margin:0 0 24px;">
      <a href="${escapeHtml(url)}" style="display:inline-block;background:#0f172a;color:#ffffff;text-decoration:none;padding:10px 18px;border-radius:8px;font-size:14px;">Open on Reddit</a>
    </p>
    <p style="margin:0;padding-top:16px;border-top:1px solid #edf0f2;font-size:12px;color:#8a929c;">
      Sent by Reddilert · <a href="${escapeHtml(baseUrl)}/" style="color:#6b7280;">Manage alerts</a>
    </p>
  </div>
</div>`.trim();

  return { subject, text, html };
}

function testContent({ subscription, baseUrl }) {
  const scope = subscription?.subreddit ? `r/${subscription.subreddit}` : 'Reddilert';
  const subject = subscription?.subreddit
    ? `Reddilert test: r/${subscription.subreddit}`
    : 'Reddilert test email';
  const text = [
    `This is a test email from Reddilert.`,
    ...(subscription?.keywords?.length
      ? [`Keywords: ${subscription.keywords.join(', ')}`]
      : []),
    '',
    `Manage alerts: ${baseUrl}/`,
  ].join('\n');
  const html = `
<div style="font-family:-apple-system,BlinkMacSystemFont,'Segoe UI',Roboto,Helvetica,Arial,sans-serif;padding:24px;color:#1c1f24;">
  <h1 style="font-size:20px;margin:0 0 12px;">Test email from Reddilert</h1>
  <p style="margin:0 0 8px;">This confirms email delivery for ${escapeHtml(scope)}.</p>
  ${
    subscription?.keywords?.length
      ? `<p style="margin:0 0 20px;color:#4b5563;">Keywords: ${escapeHtml(subscription.keywords.join(', '))}</p>`
      : '<p style="margin:0 0 20px;"></p>'
  }
  <p style="margin:0;"><a href="${escapeHtml(baseUrl)}/" style="color:#0f172a;">Manage alerts</a></p>
</div>`.trim();
  return { subject, text, html };
}

export function createMailer(config, log, { createTransport = nodemailer.createTransport } = {}) {
  const email = config.email;

  if (email.driver === 'console') {
    const logMessage = (message) => {
      log.info(`[console email] to=${message.to} | ${message.subject}`);
      log.info(message.text.split('\n').map((line) => `  ${line}`).join('\n'));
    };

    return {
      driver: 'console',
      async sendAlert({ to, subscription, post, matchedKeywords }) {
        const message = {
          from: email.from,
          to,
          ...alertContent({ subscription, post, matchedKeywords, baseUrl: config.baseUrl }),
        };
        logMessage(message);
        return { messageId: 'console' };
      },
      async sendTest({ to, subscription }) {
        const message = {
          from: email.from,
          to,
          ...testContent({ subscription, baseUrl: config.baseUrl }),
        };
        logMessage(message);
        return { messageId: 'console' };
      },
      async verify() {},
      close() {},
    };
  }

  const transporter = createTransport({
    host: email.smtpHost,
    port: email.smtpPort,
    secure: email.smtpSecure,
    requireTLS: !email.smtpSecure,
    auth: email.smtpUser ? { user: email.smtpUser, pass: email.smtpPass } : undefined,
    connectionTimeout: 10_000,
    greetingTimeout: 10_000,
    socketTimeout: 20_000,
  });

  if (/alerts@example\.com/i.test(email.from)) {
    log.warn('EMAIL_FROM still uses example.com; most SMTP providers will reject it.');
  }

  const send = (message) => transporter.sendMail({ from: email.from, ...message });

  return {
    driver: 'smtp',
    async sendAlert({ to, subscription, post, matchedKeywords }) {
      return send({
        to,
        ...alertContent({ subscription, post, matchedKeywords, baseUrl: config.baseUrl }),
      });
    },
    async sendTest({ to, subscription }) {
      return send({
        to,
        ...testContent({ subscription, baseUrl: config.baseUrl }),
      });
    },
    async verify() {
      await transporter.verify();
    },
    close() {
      transporter.close();
    },
  };
}

export function createMailerManager(config, log) {
  let current = createMailer(config, log);

  return {
    get driver() {
      return current.driver;
    },
    sendAlert(message) {
      return current.sendAlert(message);
    },
    sendTest(message) {
      return current.sendTest(message);
    },
    verify() {
      return current.verify();
    },
    close() {
      return current.close();
    },
    replace() {
      const previous = current;
      current = createMailer(config, log);
      try {
        previous.close();
      } catch {
        // A transport that cannot close must not block a settings update.
      }
      return current;
    },
  };
}
