# Email setup

Choose an SMTP provider and configure email delivery for Reddilert.

Enter these values in the **Settings** tab; the matching environment variables
are covered in [Configuration](configuration.md).

## Which service should I use?

**For "email me when a post matches", Gmail SMTP with a Google App Password is
the simplest option.** It is free, needs no domain, and delivers straight to
your inbox. The catch: Gmail requires 2-Step Verification enabled on the
account, and the From address must be the same Gmail address.

| Provider | Best for | Notes |
| --- | --- | --- |
| Gmail SMTP | Personal alerts to your own inbox | Enable 2FA, create an App Password, use the same address as `EMAIL_FROM`. |
| Zoho Mail | Personal, free organization, or custom domain | Use the SMTP host shown in Zoho's Server Configurations; usually `smtp.zoho.com` or `smtppro.zoho.com`. |
| Brevo | A custom sender without using Gmail | Free tier is plenty; verify the sender address in Brevo first. |
| Resend | A domain you own | Sending to arbitrary recipients requires a verified domain. |
| Mailtrap Email Sandbox | Checking formatting in development | Captures mail; nothing is delivered to a real inbox. |
| Mailtrap Email Sending | Real alerts with a verified domain | Use `live.smtp.mailtrap.io`, username `api`, API token as password. |

### Gmail setup (recommended for personal accounts)

1. Turn on 2-Step Verification for your Google account.
2. Open <https://myaccount.google.com/apppasswords> and create an app password
   named `Reddilert`. Use the 16 characters **without spaces**.
3. Open **Settings → Email** and set:

| Field | Value |
| --- | --- |
| Delivery | SMTP |
| From | `Your Name <you@gmail.com>` |
| SMTP host | `smtp.gmail.com` |
| Port | `587` |
| Implicit TLS | off |
| Username | `you@gmail.com` |
| Password | your 16-character app password |

4. Save, then enter your address under **Test recipient** and use **Send test**.
   You can also use **Test email** on an alert. Gmail's From address must match
   the authenticated account.

**Do not check “Implicit TLS” on port 587.** Gmail's port 587 uses STARTTLS;
turn the checkbox off. Only port 465 uses implicit TLS and should have it on.
Checking it on 587 produces an OpenSSL “wrong version number” error. The app
also blocks saving that combination.

**Current Gmail caveat:** app passwords still work for eligible personal accounts
with 2FA, but Google recommends OAuth and this app uses password-based SMTP.
App passwords are unavailable with Advanced Protection, security-key-only 2FA,
or when a Workspace admin restricts them. Less Secure Apps no longer works. If
your account is restricted, use Zoho or another SMTP provider.

### Zoho Mail setup

Use the exact server shown in Zoho **Settings → Mail Accounts → Server
Configurations**; it depends on account type and data center.

| Field | Personal / free organization | Paid custom domain |
| --- | --- | --- |
| Delivery | SMTP | SMTP |
| From | the Zoho address (or an alias) | the domain address (or an alias) |
| SMTP host | `smtp.zoho.com` or regional host | `smtppro.zoho.com` or regional host |
| Port | `465` with implicit TLS on, or `587` with it off | same |
| Username | full Zoho address | full Zoho address |
| Password | account password; app-specific password if 2FA | same |

Zoho's From address must match the authenticated account or an alias. Zoho's
free-plan availability and client access vary by region and account; if SMTP is
not enabled for your mailbox, use a paid plan or another provider.

### Mailtrap setup

Mailtrap's **Email Sandbox** and **Email Sending** are separate products, but
both use the same SMTP fields:

| Field | Email Sandbox (testing) | Email Sending (real alerts) |
| --- | --- | --- |
| Delivery | SMTP | SMTP |
| From | any address you control | an address at your **verified** domain |
| Host | `sandbox.smtp.mailtrap.io` | `live.smtp.mailtrap.io` |
| Port | `2525` or `587` (or `465` with implicit TLS) | `587` |
| Implicit TLS | off for 2525/587; on for 465 | off (STARTTLS) |
| Username | sandbox username | `api` |
| Password | sandbox password | Mailtrap API token |

Copy the sandbox credentials from **Mailtrap → Sandboxes → Integration → SMTP**.
For Email Sending, verify your sending domain in Mailtrap first, then copy the
credentials from **Live Sending → Sending Setup → SMTP**.

The sandbox captures messages instead of delivering them. Use Email Sending for
actual alerts. In both cases, save the settings, then use **Send test** (or
**Test email** on an alert) to confirm delivery.

If Gmail is not an option, use Zoho Mail or Brevo's SMTP relay (see the
commented preset in [`.env.example`](../.env.example)), or Mailtrap Email
Sending. Resend works too, but only after verifying a sending domain. The same
SMTP values can still be supplied through `.env` if you prefer; Settings take
precedence.

[Back to README](../README.md)
