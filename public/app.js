const $ = (selector) => document.querySelector(selector);

function restoreNumber(key) {
  try {
    const value = Number(localStorage.getItem(key));
    return Number.isInteger(value) && value > 0 ? value : null;
  } catch {
    return null;
  }
}

const els = {
  alertsView: $('#alerts-view'),
  settingsView: $('#settings-view'),
  tabAlerts: $('#tab-alerts'),
  tabSettings: $('#tab-settings'),
  syncStatus: $('#sync-status'),
  syncText: $('#sync-text'),
  refreshButton: $('#refresh-button'),
  refreshLabel: $('#refresh-button span'),
  noticeBand: $('#notice-band'),
  runtimeNotice: $('#runtime-notice'),
  intervalLabel: $('#interval-label'),
  alertCount: $('#alert-count'),
  newAlertButton: $('#new-alert-button'),
  composer: $('#composer'),
  cancelComposer: $('#cancel-composer'),
  form: $('#create-form'),
  formError: $('#form-error'),
  submitButton: $('#create-form button[type="submit"]'),
  watchlistBody: $('#watchlist-body'),
  detailPane: $('#detail-pane'),
  detailEmpty: $('#detail-empty'),
  emptyTitle: $('#empty-title'),
  emptyCopy: $('#empty-copy'),
  emptyCreate: $('#empty-create'),
  detailView: $('#detail-view'),
  detailSubreddit: $('#detail-subreddit'),
  detailStatus: $('#detail-status'),
  detailKeywords: $('#detail-keywords'),
  detailMatchmode: $('#detail-matchmode'),
  detailEmail: $('#detail-email'),
  detailEmailNote: $('#detail-email-note'),
  detailError: $('#detail-error'),
  detailLastchecked: $('#detail-lastchecked'),
  detailAlertcount: $('#detail-alertcount'),
  detailSince: $('#detail-since'),
  detailCheck: $('#detail-check'),
  detailToggle: $('#detail-toggle'),
  detailTest: $('#detail-test'),
  detailDelete: $('#detail-delete'),
  detailDisclosure: $('#detail-disclosure'),
  matchesBody: $('#matches-body'),
  matchesCount: $('#matches-count'),
  settingsLoading: $('#settings-loading'),
  settingsLoadError: $('#settings-load-error'),
  settingsLoadErrorText: $('#settings-load-error-text'),
  settingsRetry: $('#settings-retry'),
  settingsForm: $('#settings-form'),
  settingsError: $('#settings-error'),
  settingsStatus: $('#settings-status'),
  settingsSave: $('#settings-save'),
  settingsTestEmail: $('#settings-test-email'),
  settingsTestInput: $('#settings-test-email-input'),
  settingsTestResult: $('#settings-test-result'),
  settingsEmailDriver: $('#settings-email-driver'),
  settingsRedditSource: $('#settings-reddit-source'),
  settingsSmtpFields: $('#settings-smtp-fields'),
  settingsOauthFields: $('#settings-oauth-fields'),
  settingsFixtureFields: $('#settings-fixture-fields'),
  settingsSourceHelp: $('#settings-source-help'),
  settingsSmtpClear: $('#settings-smtp-clear'),
  settingsRedditSecretClear: $('#settings-reddit-secret-clear'),
  settingsAppPasswordClear: $('#settings-app-password-clear'),
  settingsApiTokenClear: $('#settings-api-token-clear'),
  settingsDatabase: $('#settings-database'),
  settingsRestartNote: $('#settings-restart-note'),
  settingsAccessNote: $('#settings-access-note'),
  loginView: $('#login-view'),
  loginForm: $('#login-form'),
  loginError: $('#login-error'),
  loginSubmit: $('#login-submit'),
  signOutButton: $('#sign-out-button'),
  toast: $('#toast'),
};

const ui = {
  subscriptions: [],
  runtime: null,
  selectedId: restoreNumber('reddilert.selected'),
  matchState: { id: null, status: 'idle', matches: [], error: null },
  pending: null,
  loading: true,
  loadError: null,
  composerOpen: false,
  composerTrigger: null,
  emptyAction: 'create',
  pendingScrollToDetail: false,
  lastSyncAt: null,
  detailDisclosureId: null,
  view: 'alerts',
  settings: null,
  settingsLoaded: false,
  settingsLoading: false,
  settingsLocked: false,
  authenticated: false,
  passwordRequired: false,
};

let loadSequence = 0;
let matchSequence = 0;
let toastTimer;
let refreshing = false;

const reducedMotion = window.matchMedia('(prefers-reduced-motion: reduce)');
const narrowLayout = window.matchMedia('(max-width: 980px)');
const dateFormatter = new Intl.DateTimeFormat(undefined, { month: 'short', day: 'numeric' });
const timeFormatter = new Intl.DateTimeFormat(undefined, { hour: '2-digit', minute: '2-digit' });
const fullDateFormatter = new Intl.DateTimeFormat(undefined, {
  month: 'short',
  day: 'numeric',
  year: 'numeric',
});

function readString(key) {
  try {
    return localStorage.getItem(key) ?? '';
  } catch {
    return '';
  }
}

function writeString(key, value) {
  try {
    localStorage.setItem(key, value);
  } catch {
    // Storage may be unavailable in private browsing; the UI still works.
  }
}

function el(tag, className, text) {
  const node = document.createElement(tag);
  if (className) node.className = className;
  if (text !== undefined) node.textContent = text;
  return node;
}

function plural(count, singular, pluralForm = `${singular}s`) {
  return `${count} ${count === 1 ? singular : pluralForm}`;
}

function currentUnix() {
  return Math.floor(Date.now() / 1000);
}

function formatRelative(unixSeconds) {
  if (!unixSeconds) return 'never';
  const diff = Math.max(0, currentUnix() - unixSeconds);
  if (diff < 45) return 'just now';
  if (diff < 3600) return `${Math.max(1, Math.floor(diff / 60))}m ago`;
  if (diff < 86400) return `${Math.max(1, Math.floor(diff / 3600))}h ago`;
  if (diff < 30 * 86400) return `${Math.max(1, Math.floor(diff / 86400))}d ago`;
  return dateFormatter.format(new Date(unixSeconds * 1000));
}

function formatMatchStamp(unixSeconds) {
  const date = new Date(unixSeconds * 1000);
  const sameYear = date.getFullYear() === new Date().getFullYear();
  return {
    date: new Intl.DateTimeFormat(undefined, {
      month: 'short',
      day: 'numeric',
      ...(sameYear ? {} : { year: 'numeric' }),
    }).format(date),
    time: timeFormatter.format(date),
    full: date.toLocaleString(),
  };
}

function redditUrl(permalink, postId) {
  const fallback = `https://www.reddit.com/comments/${encodeURIComponent(postId)}/`;
  try {
    const url = new URL(permalink || fallback, 'https://www.reddit.com');
    const host = url.hostname.toLowerCase();
    const allowed =
      (url.protocol === 'https:' || url.protocol === 'http:') &&
      (host === 'reddit.com' || host.endsWith('.reddit.com'));
    return allowed ? url.href : fallback;
  } catch {
    return fallback;
  }
}

function absoluteDate(unixSeconds) {
  return unixSeconds ? new Date(unixSeconds * 1000).toLocaleString() : '';
}

function describeLoadFailure(message) {
  if (/Authentication required|HTTP 40[13]/i.test(message)) return 'Sign in';
  if (/HTTP 429|rate-limited/i.test(message)) return 'Rate limited';
  if (/took too long|Could not reach/i.test(message)) return 'Offline';
  return 'Error';
}

function showLogin(message = '') {
  ui.authenticated = false;
  document.body.dataset.auth = 'out';
  els.loginView.hidden = false;
  els.signOutButton.hidden = true;
  if (message) setLiveText(els.loginError, message);
  else els.loginError.hidden = true;
  els.loginForm.elements.password.focus({ preventScroll: true });
}

function showApp() {
  ui.authenticated = true;
  document.body.dataset.auth = 'in';
  els.loginView.hidden = true;
  els.loginError.hidden = true;
  els.signOutButton.hidden = !ui.passwordRequired;
}

function setSync(text, state = 'ok') {
  els.syncText.textContent = text;
  els.syncStatus.classList.toggle('is-error', state === 'error');
}

function markSynced() {
  ui.lastSyncAt = new Date();
  setSync(`Updated ${timeFormatter.format(ui.lastSyncAt)}`);
}

function setLiveText(node, text, className) {
  if (className !== undefined) node.className = className;
  node.hidden = false;
  // Reassigning textContent mutates the DOM even when the string is identical,
  // which re-fires a role="alert" announcement. The detail error is re-rendered
  // on every 30s poll, so an unchanged message must not touch the node.
  if (node.textContent !== text) node.textContent = text;
}

function showToast(message, kind = '') {
  clearTimeout(toastTimer);
  setLiveText(els.toast, message, `toast ${kind}`.trim());
  toastTimer = setTimeout(
    () => {
      els.toast.hidden = true;
    },
    kind === 'error' ? 8000 : 4500,
  );
}

function showFormError(message) {
  setLiveText(els.formError, message);
}

function hideFormError() {
  els.formError.hidden = true;
}

async function api(path, { method = 'GET', body, timeoutMs = 15_000 } = {}) {
  const init = { method, headers: {}, signal: AbortSignal.timeout(timeoutMs) };
  if (body !== undefined) {
    init.headers['Content-Type'] = 'application/json';
    init.body = JSON.stringify(body);
  }

  let response;
  let text;
  try {
    response = await fetch(path, init);
    text = await response.text();
  } catch (error) {
    const failure =
      error?.name === 'TimeoutError' || error?.name === 'AbortError'
        ? new Error('The server took too long to respond.')
        : new Error('Could not reach the Reddilert server.');
    failure.status = 0;
    throw failure;
  }

  let payload = null;
  if (text) {
    try {
      payload = JSON.parse(text);
    } catch {
      payload = null;
    }
  }
  if (!response.ok) {
    const failure = new Error(payload?.error || `Request failed (HTTP ${response.status}).`);
    failure.status = response.status;
    throw failure;
  }
  return payload;
}

function sortSubscriptions(subscriptions) {
  return [...subscriptions].sort(
    (left, right) => Number(right.active) - Number(left.active) || right.id - left.id,
  );
}

function selectedSubscription() {
  return ui.subscriptions.find((subscription) => subscription.id === ui.selectedId) ?? null;
}

function renderRuntime() {
  els.runtimeNotice.replaceChildren();
  const runtime = ui.runtime;
  if (!runtime) {
    els.noticeBand.hidden = true;
    return;
  }

  els.intervalLabel.textContent = String(runtime.pollIntervalSeconds);
  const notices = [];

  if (runtime.emailDriver === 'console') {
    notices.push({
      label: 'Email',
      text: 'console. Alerts print to the server terminal. Set Delivery to SMTP in Settings to send email.',
    });
  }

  if (runtime.redditSource === 'arctic') {
    notices.push({
      label: 'Source',
      text: 'Arctic Shift archive. Posts may lag a few minutes.',
    });
  } else if (runtime.redditSource === 'fixture') {
    notices.push({ label: 'Source', text: 'offline fixtures. No live posts are checked.' });
  } else if (runtime.redditSource === 'public') {
    notices.push({ label: 'Source', text: 'public Reddit JSON. May be blocked from this network.' });
  }

  try {
    const hostname = new URL(runtime.baseUrl).hostname;
    if (['localhost', '127.0.0.1', '::1', '[::1]'].includes(hostname)) {
      notices.push({
        label: 'Links',
        text: "localhost. Set Base URL in Settings to this machine's LAN address.",
      });
    }
  } catch {
    // A malformed BASE_URL shows up in email delivery, not in the workspace.
  }

  if (notices.length === 0) {
    els.noticeBand.hidden = true;
    return;
  }

  for (const notice of notices) {
    const row = el('p', 'notice-row');
    row.append(el('strong', 'notice-label', `${notice.label}:`));
    row.append(document.createTextNode(` ${notice.text}`));
    els.runtimeNotice.append(row);
  }
  els.noticeBand.hidden = false;
}

function renderWatchlist() {
  const focusedRow = document.activeElement?.closest?.('.watch-row');
  const focusedId = focusedRow?.dataset.id;
  els.alertCount.textContent = plural(ui.subscriptions.length, 'alert');
  els.newAlertButton.hidden = ui.subscriptions.length === 0;
  els.watchlistBody.replaceChildren();

  if (ui.loading && ui.subscriptions.length === 0) {
    const skeleton = el('div', 'watch-skeleton');
    skeleton.setAttribute('role', 'status');
    skeleton.setAttribute('aria-label', 'Loading alerts');
    skeleton.append(el('span', 'skeleton-block'), el('span', 'skeleton-block'), el('span', 'skeleton-block'));
    els.watchlistBody.append(skeleton);
    return;
  }

  if (ui.loadError && ui.subscriptions.length === 0) {
    const box = el('div', 'watch-error-state');
    box.append(el('h3', null, 'Watchlist unavailable.'));
    box.append(el('p', null, ui.loadError));
    const retry = el('button', 'button small', 'Try again');
    retry.type = 'button';
    retry.dataset.retryState = 'true';
    box.append(retry);
    els.watchlistBody.append(box);
    return;
  }

  if (ui.subscriptions.length === 0) return;

  const list = el('div', 'watch-list');
  for (const subscription of ui.subscriptions) {
    const row = el('button', 'watch-row');
    row.type = 'button';
    row.dataset.id = String(subscription.id);
    if (subscription.id === ui.selectedId) {
      row.classList.add('is-selected');
      row.setAttribute('aria-current', 'true');
    }
    if (!subscription.active) row.classList.add('is-paused');
    if (subscription.lastError) row.classList.add('has-error');

    const latest = subscription.latestMatch;
    const latestTitle = latest ? latest.title?.trim() || '(untitled post)' : '';
    const latestAt = latest?.createdUtc ?? 0;
    const keywordsText = subscription.keywords.join(', ');
    const activityLabel = subscription.lastError
      ? 'last check failed'
      : subscription.active
        ? latestTitle
          ? `latest match ${formatRelative(latestAt)}`
          : subscription.lastCheckedAt
            ? `checked ${formatRelative(subscription.lastCheckedAt)}`
            : 'not checked yet'
        : '';
    row.setAttribute(
      'aria-label',
      [
        `r/${subscription.subreddit}.`,
        `Keywords: ${keywordsText}.`,
        `${plural(subscription.matchCount, 'match', 'matches')}.`,
        latestTitle ? `Latest match: ${latestTitle}.` : '',
        `${subscription.active ? 'Active' : 'Paused'}${activityLabel ? `, ${activityLabel}` : ''}.`,
      ]
        .filter(Boolean)
        .join(' '),
    );

    const line = el('span', 'watch-line');
    const name = el('span', 'watch-name', `r/${subscription.subreddit}`);
    const count = el(
      'span',
      'watch-count',
      `${subscription.matchCount} ${subscription.matchCount === 1 ? 'match' : 'matches'}`,
    );
    line.append(name, count);

    const previewText = latestTitle || keywordsText;
    const preview = el('span', latestTitle ? 'watch-preview is-latest' : 'watch-preview', previewText);
    preview.title = previewText;
    const meta = el('span', 'watch-meta');
    if (subscription.lastError) {
      meta.textContent = subscription.active ? 'Check failed' : 'Paused · check failed';
      meta.title = subscription.lastError;
    } else if (!subscription.active) {
      meta.textContent = 'Paused';
    } else if (latestTitle) {
      meta.textContent = formatRelative(latestAt);
      meta.title = `Latest match ${absoluteDate(latestAt)}`;
    } else if (subscription.lastCheckedAt) {
      meta.textContent = `Checked ${formatRelative(subscription.lastCheckedAt)}`;
      meta.title = `Last checked ${absoluteDate(subscription.lastCheckedAt)}`;
    } else {
      meta.textContent = 'Not checked yet';
    }

    const subline = el('span', 'watch-subline');
    subline.append(preview, meta);
    row.append(line, subline);
    list.append(row);
  }
  els.watchlistBody.append(list);

  if (focusedId) {
    els.watchlistBody
      .querySelector(`.watch-row[data-id="${focusedId}"]`)
      ?.focus({ preventScroll: true });
  }
}

function configureEmptyState() {
  let title = 'Add alert';
  let copy = 'Choose a subreddit and keywords.';
  let action = 'create';
  let label = 'Add alert';

  if (ui.loading) {
    title = 'Loading alerts.';
    copy = 'Fetching alerts and matches.';
    action = null;
  } else if (ui.loadError) {
    if (/Authentication required|HTTP 40[13]/i.test(ui.loadError)) {
      title = 'Sign in required.';
      copy = 'The browser could not sign in. Reload the page and enter the app password.';
    } else {
      title = 'Server unavailable.';
      copy = `Could not load alerts. ${ui.loadError}`;
    }
    action = 'retry';
    label = 'Try again';
  } else if (ui.subscriptions.length > 0) {
    title = 'No alert selected.';
    copy = 'Select an alert from the watchlist.';
    action = null;
  }

  els.emptyTitle.textContent = title;
  els.emptyCopy.textContent = copy;
  els.emptyCreate.hidden = action === null;
  els.emptyCreate.textContent = label;
  ui.emptyAction = action;
}

function updateActionStates(subscription) {
  const isPending = ui.pending?.id === subscription.id;
  const pendingAction = isPending ? ui.pending.action : null;

  els.detailCheck.hidden = !subscription.active;
  els.detailCheck.disabled = isPending;
  els.detailCheck.textContent = pendingAction === 'check' ? 'Checking…' : 'Check now';

  els.detailToggle.disabled = isPending;
  els.detailToggle.textContent =
    pendingAction === 'toggle'
      ? subscription.active
        ? 'Pausing…'
        : 'Resuming…'
      : subscription.active
        ? 'Pause'
        : 'Resume';
  els.detailToggle.classList.toggle('primary', !subscription.active);

  els.detailTest.disabled = isPending;
  els.detailTest.textContent = pendingAction === 'test' ? 'Sending…' : 'Test email';

  els.detailDelete.disabled = isPending;
  els.detailDelete.textContent = pendingAction === 'delete' ? 'Deleting…' : 'Delete';

  els.detailView.setAttribute('aria-busy', String(isPending));
}

function renderDetail() {
  const subscription = selectedSubscription();
  if (!subscription) {
    els.detailView.hidden = true;
    els.detailEmpty.hidden = false;
    ui.detailDisclosureId = null;
    configureEmptyState();
    if (ui.view === 'alerts') document.title = 'Reddilert — Reddit keyword alerts';
    return;
  }

  els.detailEmpty.hidden = true;
  els.detailView.hidden = false;
  if (ui.detailDisclosureId !== subscription.id) {
    els.detailDisclosure.open = false;
    ui.detailDisclosureId = subscription.id;
  }
  if (ui.view === 'alerts') document.title = `r/${subscription.subreddit} — Reddilert`;

  els.detailSubreddit.textContent = `r/${subscription.subreddit}`;
  els.detailStatus.textContent = subscription.active ? 'Active' : 'Paused';
  els.detailStatus.className = `status-tag ${subscription.active ? 'active' : 'paused'}`;

  els.detailKeywords.replaceChildren();
  for (const keyword of subscription.keywords) {
    els.detailKeywords.append(el('li', null, keyword));
  }
  els.detailMatchmode.textContent =
    subscription.matchMode === 'all'
      ? 'All keywords in title or body.'
      : 'Any keyword in title or body.';

  els.detailEmail.textContent = subscription.email;
  const isConsole = ui.runtime?.emailDriver === 'console';
  els.detailEmailNote.textContent = isConsole
    ? 'Console mode: not delivered to this address.'
    : 'New matches are emailed once.';
  els.detailEmailNote.className = `ledger-note${isConsole ? ' warn' : ''}`;

  if (subscription.lastError) {
    setLiveText(els.detailError, `Last check failed: ${subscription.lastError}`);
  } else {
    els.detailError.hidden = true;
  }

  els.detailLastchecked.textContent = subscription.lastCheckedAt
    ? formatRelative(subscription.lastCheckedAt)
    : 'never';
  els.detailLastchecked.title = absoluteDate(subscription.lastCheckedAt);
  els.detailAlertcount.textContent = String(subscription.alertCount);
  els.detailSince.textContent = fullDateFormatter.format(new Date(subscription.createdAt * 1000));
  els.detailSince.title = absoluteDate(subscription.createdAt);
  els.matchesCount.textContent =
    subscription.matchCount > 50 ? 'Latest 50' : String(subscription.matchCount);
  els.matchesCount.title =
    subscription.matchCount > 50
      ? `${plural(subscription.matchCount, 'match', 'matches')} total; showing the latest 50`
      : '';

  updateActionStates(subscription);
}

function setMatchesLoading() {
  els.matchesBody.setAttribute('aria-busy', 'true');
  els.matchesBody.replaceChildren();
  for (let index = 0; index < 3; index += 1) {
    els.matchesBody.append(el('div', 'match-skeleton'));
  }
  const label = el('p', 'sr-only', 'Loading matches');
  label.setAttribute('role', 'status');
  els.matchesBody.append(label);
}

function renderMatches() {
  if (ui.matchState.id !== ui.selectedId) return;

  if (ui.matchState.status === 'loading') {
    setMatchesLoading();
    return;
  }

  els.matchesBody.setAttribute('aria-busy', 'false');
  els.matchesBody.replaceChildren();

  if (ui.matchState.status === 'error') {
    const box = el('div', 'matches-error');
    box.append(el('p', null, `Could not load matches: ${ui.matchState.error}`));
    const retry = el('button', 'button small', 'Try again');
    retry.type = 'button';
    retry.dataset.matchRetry = 'true';
    box.append(retry);
    els.matchesBody.append(box);
    return;
  }

  if (ui.matchState.matches.length === 0) {
    const empty = el('div', 'matches-empty');
    empty.append(el('p', null, 'No matches.'));
    empty.append(el('p', null, 'Only posts created after the alert was added can match.'));
    els.matchesBody.append(empty);
    return;
  }

  for (const match of ui.matchState.matches) {
    const stamp = formatMatchStamp(match.createdUtc);
    const link = el('a', 'match-row');
    link.href = redditUrl(match.permalink, match.postId);
    link.target = '_blank';
    link.rel = 'noopener noreferrer';

    const time = el('time', 'match-date');
    time.dateTime = new Date(match.createdUtc * 1000).toISOString();
    time.title = stamp.full;
    time.append(el('span', null, stamp.date), el('span', null, stamp.time));

    const main = el('span', 'match-main');
    main.append(el('span', 'match-title', match.title || '(untitled post)'));
    const meta = el('span', 'match-meta');
    meta.append(el('span', null, `u/${match.author || '[deleted]'}`));
    main.append(meta);
    if (match.alertError) {
      main.append(el('span', 'match-error', `Email failed: ${match.alertError}`));
    }

    const status = el(
      'span',
      `match-status${match.alerted ? '' : ' failed'}`,
      match.alerted ? 'Emailed' : 'Failed',
    );

    link.append(time, main, status);
    els.matchesBody.append(link);
  }
}

async function fetchMatches(id, { quiet = false } = {}) {
  if (!id || ui.selectedId !== id) return;
  if (quiet && ui.matchState.id === id && ui.matchState.status === 'loading') return;

  const request = ++matchSequence;
  try {
    const payload = await api(`/api/subscriptions/${id}/matches?limit=50`);
    if (request !== matchSequence || ui.selectedId !== id) return;
    ui.matchState = { id, status: 'ready', matches: payload.matches, error: null };
    renderMatches();
  } catch (error) {
    if (request !== matchSequence || ui.selectedId !== id) return;
    ui.matchState = { id, status: 'error', matches: [], error: error.message };
    renderMatches();
  }
}

function scrollDetailIntoView() {
  if (!narrowLayout.matches) return;
  requestAnimationFrame(() => {
    els.detailPane.scrollIntoView({
      block: 'start',
      behavior: reducedMotion.matches ? 'auto' : 'smooth',
    });
  });
}

function selectAlert(id) {
  const subscription = ui.subscriptions.find((item) => item.id === id);
  if (!subscription) return;
  if (ui.selectedId === id) {
    scrollDetailIntoView();
    return;
  }

  ui.selectedId = id;
  writeString('reddilert.selected', String(id));
  matchSequence += 1;
  ui.matchState = { id, status: 'loading', matches: [], error: null };
  renderWatchlist();
  renderDetail();
  renderMatches();
  fetchMatches(id);
  scrollDetailIntoView();
}

function openComposer(trigger = null) {
  const wasHidden = els.composer.hidden;
  els.composer.hidden = false;
  els.newAlertButton.setAttribute('aria-expanded', 'true');
  els.emptyCreate.setAttribute('aria-expanded', 'true');
  ui.composerOpen = true;
  if (wasHidden) {
    ui.composerTrigger = trigger;
    requestAnimationFrame(() => {
      els.form.elements.subreddit.focus({ preventScroll: true });
      els.composer.scrollIntoView({
        block: 'nearest',
        behavior: reducedMotion.matches ? 'auto' : 'smooth',
      });
    });
  } else {
    els.form.elements.subreddit.focus({ preventScroll: true });
  }
}

function closeComposer({ restoreFocus = true } = {}) {
  if (els.composer.hidden) return;
  els.composer.hidden = true;
  els.newAlertButton.setAttribute('aria-expanded', 'false');
  els.emptyCreate.setAttribute('aria-expanded', 'false');
  ui.composerOpen = false;
  if (restoreFocus && ui.composerTrigger?.isConnected) {
    ui.composerTrigger.focus({ preventScroll: true });
  }
  ui.composerTrigger = null;
}

async function loadState({ quiet = false, refreshMatches = false } = {}) {
  const request = ++loadSequence;
  if (!quiet) setSync('Updating…', 'loading');

  try {
    const payload = await api('/api/state');
    if (request !== loadSequence) return;

    const previousSelected = ui.selectedId;
    const subscriptions = sortSubscriptions(payload.subscriptions);
    ui.runtime = payload.runtime;
    ui.subscriptions = subscriptions;
    ui.loading = false;
    ui.loadError = null;

    if (!subscriptions.some((subscription) => subscription.id === ui.selectedId)) {
      ui.selectedId = subscriptions[0]?.id ?? null;
    }
    if (ui.selectedId) writeString('reddilert.selected', String(ui.selectedId));

    renderRuntime();
    renderWatchlist();
    renderDetail();

    const subscription = selectedSubscription();
    const selectionChanged = previousSelected !== ui.selectedId;

    if (!subscription) {
      matchSequence += 1;
      ui.matchState = { id: null, status: 'idle', matches: [], error: null };
      els.matchesBody.replaceChildren();
    } else if (selectionChanged || ui.matchState.id !== subscription.id) {
      matchSequence += 1;
      ui.matchState = { id: subscription.id, status: 'loading', matches: [], error: null };
      renderMatches();
      fetchMatches(subscription.id);
    } else if (
      refreshMatches ||
      (ui.matchState.status === 'ready' &&
        ui.matchState.matches.length < Math.min(subscription.matchCount, 50))
    ) {
      fetchMatches(subscription.id, { quiet: true });
    }

    markSynced();
    if (ui.pendingScrollToDetail) {
      ui.pendingScrollToDetail = false;
      scrollDetailIntoView();
    }
  } catch (error) {
    if (request !== loadSequence) return;
    ui.loading = false;
    if (error.status === 401) {
      ui.subscriptions = [];
      ui.selectedId = null;
      showLogin('Your session has ended. Sign in again.');
      return;
    }
    ui.loadError = error.message;
    setSync(describeLoadFailure(error.message), 'error');
    renderWatchlist();
    renderDetail();
    if (!quiet) showToast(error.message, 'error');
  }
}

async function refreshAll() {
  // Re-entrancy is tracked separately from the header button, so the in-content
  // retry buttons are not swallowed by a disabled state they never set.
  if (refreshing) return;
  refreshing = true;
  els.refreshButton.disabled = true;
  els.refreshLabel.textContent = 'Refreshing';
  try {
    await loadState({ quiet: false });
    if (ui.selectedId) await fetchMatches(ui.selectedId, { quiet: true });
  } finally {
    refreshing = false;
    els.refreshButton.disabled = false;
    els.refreshLabel.textContent = 'Refresh';
  }
}

async function handleAction(action) {
  const subscription = selectedSubscription();
  if (!subscription) return;
  if (ui.pending) {
    // One action at a time keeps the detail pane honest; say so instead of
    // leaving an enabled-looking button that silently does nothing.
    showToast('Wait for the current action to finish.', 'error');
    return;
  }

  if (action === 'delete') {
    const confirmed = window.confirm(
      `Delete the alert for r/${subscription.subreddit}? Its match history will also be removed.`,
    );
    if (!confirmed) return;
  }

  ui.pending = { id: subscription.id, action };
  renderDetail();

  try {
    if (action === 'check') {
      // A manual check is serialised behind the scheduled poll on the server, so
      // it can legitimately take longer than an ordinary request.
      const payload = await api(`/api/subscriptions/${subscription.id}/check`, {
        method: 'POST',
        timeoutMs: 60_000,
      });
      const result = payload.result;
      await loadState({ quiet: true });
      if (result.error) {
        showToast(`Check failed: ${result.error}`, 'error');
      } else {
        const summary = `Checked r/${subscription.subreddit}: ${plural(
          result.matches,
          'new match',
          'new matches',
        )}, ${plural(result.emailsSent, 'email')} sent.`;
        showToast(summary, result.emailFailures > 0 ? 'warn' : 'success');
        await fetchMatches(subscription.id, { quiet: true });
      }
    } else if (action === 'toggle') {
      await api(`/api/subscriptions/${subscription.id}`, {
        method: 'PATCH',
        body: { active: !subscription.active },
      });
      await loadState({ quiet: true });
      showToast(subscription.active ? 'Paused.' : 'Resumed.', 'success');
    } else if (action === 'test') {
      await api(`/api/subscriptions/${subscription.id}/test-email`, { method: 'POST' });
      showToast(
        ui.runtime?.emailDriver === 'console'
          ? 'Test message printed to the server terminal.'
          : 'Test email sent.',
        'success',
      );
    } else if (action === 'delete') {
      await api(`/api/subscriptions/${subscription.id}`, { method: 'DELETE' });
      if (ui.selectedId === subscription.id) ui.selectedId = null;
      await loadState({ quiet: true });
      showToast('Deleted.', 'success');
    }
  } catch (error) {
    showToast(error.message, 'error');
  } finally {
    ui.pending = null;
    renderDetail();
  }
}


function settingsField(name) {
  return els.settingsForm.elements.namedItem(name);
}

function setSettingsField(name, value) {
  const field = settingsField(name);
  if (!field) return;
  if (field.type === 'checkbox') field.checked = Boolean(value);
  else field.value = value === undefined || value === null ? '' : String(value);
}

function updateSettingsConditionals() {
  const driver = settingsField('emailDriver')?.value;
  els.settingsSmtpFields.hidden = driver !== 'smtp';

  const source = settingsField('redditSource')?.value;
  els.settingsOauthFields.hidden = !['auto', 'oauth'].includes(source);
  els.settingsFixtureFields.hidden = source !== 'fixture';

  const sourceHelp = {
    auto: 'OAuth if a client ID and secret are set; otherwise Arctic Shift.',
    arctic: 'Arctic Shift archive. No credentials. Posts may lag.',
    oauth: 'Reddit OAuth. Requires a client ID and secret.',
    public: 'Public Reddit JSON. May be blocked.',
    fixture: 'Local fixture files. Offline testing only.',
  };
  els.settingsSourceHelp.textContent = sourceHelp[source] ?? '';
}

function fillSettingsForm(settings) {
  setSettingsField('emailDriver', settings.email.driver);
  setSettingsField('emailFrom', settings.email.from);
  setSettingsField('smtpHost', settings.email.smtpHost);
  setSettingsField('smtpPort', settings.email.smtpPort);
  setSettingsField('smtpSecure', settings.email.smtpSecure);
  setSettingsField('smtpUser', settings.email.smtpUser);
  setSettingsField('smtpPass', '');
  setSettingsField('clearSmtpPass', false);
  settingsField('smtpPass').placeholder = settings.email.smtpPassSet
    ? 'Saved — leave blank to keep'
    : 'No password saved';
  els.settingsSmtpClear.hidden = !settings.email.smtpPassSet;

  setSettingsField('redditSource', settings.reddit.source);
  setSettingsField('redditClientId', settings.reddit.clientId);
  setSettingsField('redditClientSecret', '');
  setSettingsField('clearRedditClientSecret', false);
  settingsField('redditClientSecret').placeholder = settings.reddit.clientSecretSet
    ? 'Saved — leave blank to keep'
    : 'Not set';
  els.settingsRedditSecretClear.hidden = !settings.reddit.clientSecretSet;
  setSettingsField('redditUserAgent', settings.reddit.userAgent);
  setSettingsField('redditFixtureDir', settings.reddit.fixtureDir);
  setSettingsField('redditMinIntervalMs', settings.reddit.minIntervalMs ?? '');

  setSettingsField('subscriptionIntervalSeconds', settings.poll.intervalSeconds);
  setSettingsField('pollTickSeconds', settings.poll.tickSeconds);
  setSettingsField('pollMaxGapSeconds', settings.poll.maxGapSeconds);
  setSettingsField('maxEmailsPerTick', settings.poll.maxEmailsPerTick);

  setSettingsField('host', settings.server.host);
  setSettingsField('port', settings.server.port);
  setSettingsField('baseUrl', settings.server.baseUrl);
  els.settingsDatabase.textContent = settings.server.databasePath;

  setSettingsField('appPassword', '');
  setSettingsField('clearAppPassword', false);
  settingsField('appPassword').placeholder = settings.access.appPasswordSet
    ? 'Saved — leave blank to keep'
    : 'Not set';
  els.settingsAppPasswordClear.hidden = !settings.access.appPasswordSet;

  setSettingsField('apiToken', '');
  setSettingsField('clearApiToken', false);
  settingsField('apiToken').placeholder = settings.access.apiTokenSet
    ? 'Saved — leave blank to keep'
    : 'Not set';
  els.settingsApiTokenClear.hidden = !settings.access.apiTokenSet;

  els.settingsRestartNote.hidden = !settings.server.restartRequired;
  if (settings.server.restartRequired) {
    const fields = settings.server.restartFields
      .map((field) => (field === 'host' ? 'host' : 'port'))
      .join(' and ');
    els.settingsRestartNote.textContent = `Restart required for ${fields}. Currently listening on ${settings.server.currentHost}:${settings.server.currentPort}.`;
  }

  const access = [];
  if (settings.access.appPasswordSet) {
    access.push('App password is set.');
  } else {
    access.push('No app password. Anyone on this network can change settings.');
  }
  if (settings.access.apiTokenSet) access.push('API token is set.');
  els.settingsAccessNote.textContent = access.join(' ');

  els.settingsTestResult.hidden = true;
  updateSettingsConditionals();
}

async function loadSettings() {
  if (ui.settingsLoading) return;
  ui.settingsLoading = true;
  els.settingsLoading.hidden = false;
  els.settingsLoadError.hidden = true;
  els.settingsForm.hidden = true;
  els.settingsError.hidden = true;
  els.settingsStatus.textContent = '';

  try {
    const payload = await api('/api/settings');
    ui.settings = payload.settings;
    ui.settingsLoaded = true;
    fillSettingsForm(payload.settings);
    els.settingsForm.hidden = false;
    els.settingsLoadError.hidden = true;
  } catch (error) {
    ui.settingsLoaded = false;
    els.settingsLoadError.hidden = false;
    els.settingsLoadErrorText.textContent = error.message;
  } finally {
    ui.settingsLoading = false;
    els.settingsLoading.hidden = true;
  }
}

function readSettingsForm() {
  const data = new FormData(els.settingsForm);
  const value = (name) => String(data.get(name) ?? '');
  return {
    host: value('host'),
    port: value('port'),
    baseUrl: value('baseUrl'),
    emailDriver: value('emailDriver'),
    emailFrom: value('emailFrom'),
    smtpHost: value('smtpHost'),
    smtpPort: value('smtpPort'),
    smtpSecure: data.get('smtpSecure') === 'on',
    smtpUser: value('smtpUser'),
    smtpPass: value('smtpPass'),
    clearSmtpPass: data.get('clearSmtpPass') === 'on',
    redditSource: value('redditSource'),
    redditClientId: value('redditClientId'),
    redditClientSecret: value('redditClientSecret'),
    clearRedditClientSecret: data.get('clearRedditClientSecret') === 'on',
    redditUserAgent: value('redditUserAgent'),
    redditFixtureDir: value('redditFixtureDir'),
    redditMinIntervalMs: value('redditMinIntervalMs'),
    pollTickSeconds: value('pollTickSeconds'),
    subscriptionIntervalSeconds: value('subscriptionIntervalSeconds'),
    pollMaxGapSeconds: value('pollMaxGapSeconds'),
    maxEmailsPerTick: value('maxEmailsPerTick'),
    appPassword: value('appPassword'),
    clearAppPassword: data.get('clearAppPassword') === 'on',
    apiToken: value('apiToken'),
    clearApiToken: data.get('clearApiToken') === 'on',
  };
}

async function saveSettings(event) {
  event.preventDefault();
  if (ui.settingsLocked) return;

  els.settingsError.hidden = true;
  els.settingsStatus.textContent = '';

  const form = readSettingsForm();
  const smtpPort = Number(form.smtpPort);
  if (form.emailDriver === 'smtp') {
    if (form.smtpSecure && [587, 2525].includes(smtpPort)) {
      setLiveText(
        els.settingsError,
        `Port ${smtpPort} uses STARTTLS. Turn off Implicit TLS, or use port 465 with it on.`,
      );
      return;
    }
    if (!form.smtpSecure && smtpPort === 465) {
      setLiveText(
        els.settingsError,
        'Port 465 uses implicit TLS. Turn on Implicit TLS, or use port 587.',
      );
      return;
    }
  }

  els.settingsSave.disabled = true;
  els.settingsSave.textContent = 'Saving…';

  try {
    const result = await api('/api/settings', {
      method: 'PUT',
      body: form,
    });
    ui.settings = result.settings;
    fillSettingsForm(result.settings);

    const status = ['Saved.'];
    if (result.restartRequired) {
      const fields = result.settings.server.restartFields
        .map((field) => (field === 'host' ? 'host' : 'port'))
        .join(' and ');
      status.push(`Restart required for ${fields}.`);
    }
    if (result.warnings?.length) status.push(...result.warnings);

    if (result.changed.appPassword) {
      const requiresAuth = result.settings.access.appPasswordSet || result.settings.access.apiTokenSet;
      if (requiresAuth) {
        ui.settingsLocked = true;
        els.settingsTestEmail.disabled = true;
        status.push('App password changed. Reload and sign in.');
      } else {
        status.push('App password removed.');
      }
    }

    setLiveText(els.settingsStatus, status.join(' '));
    if (!result.changed.appPassword) await loadState({ quiet: true });
  } catch (error) {
    setLiveText(els.settingsError, error.message);
  } finally {
    els.settingsSave.disabled = ui.settingsLocked;
    els.settingsSave.textContent = 'Save settings';
  }
}

function describeEmailError(message) {
  if (/wrong version number|tls_validate_record_header|ssl routines/i.test(message)) {
    const port = settingsField('smtpPort')?.value.trim() || '587';
    return `TLS mode mismatch on port ${port}. Port 587 and 2525 use STARTTLS: leave Implicit TLS off. Port 465 uses it on. For Gmail, use port 587 with Implicit TLS off.`;
  }
  if (/535|invalid login|username and password not accepted|authentication failed/i.test(message)) {
    return 'The mail server rejected the login. For Gmail, use a 16-character Google App Password (not your normal password), and keep From the same as Username.';
  }
  return message;
}

async function testSettingsEmail() {
  if (ui.settingsLocked) return;
  const to = els.settingsTestInput?.value.trim() ?? '';
  els.settingsTestResult.hidden = true;

  if (!to) {
    setLiveText(els.settingsTestResult, 'Enter a test recipient.', 'settings-result error');
    return;
  }

  els.settingsTestEmail.disabled = true;
  els.settingsTestEmail.textContent = 'Sending…';
  try {
    const result = await api('/api/settings/test-email', {
      method: 'POST',
      body: { to },
    });
    setLiveText(
      els.settingsTestResult,
      result.driver === 'console'
        ? 'Console mode: test message printed to the server terminal.'
        : 'Test email sent.',
      'settings-result',
    );
    els.settingsTestResult.title = '';
  } catch (error) {
    setLiveText(els.settingsTestResult, describeEmailError(error.message), 'settings-result error');
    els.settingsTestResult.title = error.message;
  } finally {
    els.settingsTestEmail.disabled = ui.settingsLocked;
    els.settingsTestEmail.textContent = 'Send test';
    els.settingsTestResult.hidden = false;
  }
}

function setView(view) {
  const previous = ui.view;
  ui.view = view === 'settings' ? 'settings' : 'alerts';
  document.body.dataset.view = ui.view;
  els.alertsView.hidden = ui.view !== 'alerts';
  els.settingsView.hidden = ui.view !== 'settings';

  for (const [tab, tabView] of [
    [els.tabAlerts, 'alerts'],
    [els.tabSettings, 'settings'],
  ]) {
    if (ui.view === tabView) tab.setAttribute('aria-current', 'page');
    else tab.removeAttribute('aria-current');
  }

  if (ui.view === 'settings') {
    document.title = 'Settings — Reddilert';
    if (!ui.settingsLoaded && !ui.settingsLoading) loadSettings();
  } else {
    renderDetail();
    // Polling stops while Settings is open, so returning to Alerts refreshes
    // instead of waiting up to 30s for the next tick.
    if (previous === 'settings' && ui.authenticated) loadState({ quiet: true });
  }

  window.scrollTo(0, 0);
}

function navigate(view) {
  const target = view === 'settings' ? '#settings' : '#alerts';
  if (window.location.hash === target) setView(view);
  else window.location.hash = target;
}

els.watchlistBody.addEventListener('click', (event) => {
  const retry = event.target.closest('[data-retry-state]');
  if (retry) {
    refreshAll();
    return;
  }
  const row = event.target.closest('.watch-row');
  if (row) selectAlert(Number(row.dataset.id));
});

els.watchlistBody.addEventListener('keydown', (event) => {
  if (!['ArrowDown', 'ArrowUp', 'Home', 'End'].includes(event.key)) return;
  const rows = [...els.watchlistBody.querySelectorAll('.watch-row')];
  const currentIndex = rows.indexOf(document.activeElement);
  if (currentIndex === -1) return;
  event.preventDefault();
  let nextIndex = currentIndex;
  if (event.key === 'ArrowDown') nextIndex = Math.min(rows.length - 1, currentIndex + 1);
  if (event.key === 'ArrowUp') nextIndex = Math.max(0, currentIndex - 1);
  if (event.key === 'Home') nextIndex = 0;
  if (event.key === 'End') nextIndex = rows.length - 1;
  rows[nextIndex]?.focus();
});

els.newAlertButton.addEventListener('click', () => openComposer(els.newAlertButton));
els.cancelComposer.addEventListener('click', () => closeComposer());
els.emptyCreate.addEventListener('click', () => {
  if (ui.emptyAction === 'retry') refreshAll();
  else openComposer(els.emptyCreate);
});

els.form.addEventListener('input', hideFormError);
els.form.addEventListener('submit', async (event) => {
  event.preventDefault();
  hideFormError();

  const data = new FormData(els.form);
  const email = String(data.get('email') ?? '').trim();
  const payload = {
    subreddit: data.get('subreddit'),
    keywords: data.get('keywords'),
    email,
    matchMode: data.get('matchMode'),
  };

  els.submitButton.disabled = true;
  els.submitButton.textContent = 'Adding…';

  try {
    const result = await api('/api/subscriptions', { method: 'POST', body: payload });
    writeString('reddilert.email', email);
    ui.selectedId = result.subscription.id;
    ui.pendingScrollToDetail = true;
    els.form.reset();
    els.form.elements.email.value = email;
    closeComposer({ restoreFocus: false });
    await loadState({ quiet: true });
    // Moving focus to the row that was just created keeps keyboard users out of
    // <body>; renderWatchlist preserves focus on re-renders from here on.
    els.watchlistBody
      .querySelector(`.watch-row[data-id="${result.subscription.id}"]`)
      ?.focus({ preventScroll: true });
    showToast(`Added alert for r/${result.subscription.subreddit}.`, 'success');
  } catch (error) {
    showFormError(error.message);
  } finally {
    els.submitButton.disabled = false;
    els.submitButton.textContent = 'Add alert';
  }
});

els.detailView.addEventListener('click', (event) => {
  const matchRetry = event.target.closest('[data-match-retry]');
  if (matchRetry && ui.selectedId) {
    ui.matchState = { id: ui.selectedId, status: 'loading', matches: [], error: null };
    renderMatches();
    fetchMatches(ui.selectedId);
    return;
  }
  const button = event.target.closest('[data-action]');
  if (button) handleAction(button.dataset.action);
});

els.refreshButton.addEventListener('click', refreshAll);

els.tabAlerts.addEventListener('click', () => navigate('alerts'));
els.tabSettings.addEventListener('click', () => navigate('settings'));
window.addEventListener('hashchange', () => {
  setView(window.location.hash === '#settings' ? 'settings' : 'alerts');
});

els.settingsForm.addEventListener('submit', saveSettings);
els.settingsForm.addEventListener('change', (event) => {
  if (event.target.name === 'emailDriver' || event.target.name === 'redditSource') {
    updateSettingsConditionals();
  }
});
els.settingsForm.addEventListener('input', () => {
  els.settingsError.hidden = true;
  if (!ui.settingsLocked) els.settingsStatus.textContent = '';
});
els.settingsTestEmail.addEventListener('click', testSettingsEmail);
els.settingsRetry.addEventListener('click', loadSettings);

document.addEventListener('keydown', (event) => {
  if (event.key === 'Escape' && ui.composerOpen) {
    closeComposer();
  }
});

document.addEventListener('visibilitychange', () => {
  if (!document.hidden && ui.authenticated && ui.view === 'alerts' && !ui.settingsLocked) {
    loadState({ quiet: true });
  }
});

const savedEmail = readString('reddilert.email');
if (savedEmail) els.form.elements.email.value = savedEmail;

els.loginForm.addEventListener('submit', async (event) => {
  event.preventDefault();
  els.loginError.hidden = true;
  els.loginSubmit.disabled = true;
  els.loginSubmit.textContent = 'Signing in…';
  try {
    await api('/api/login', {
      method: 'POST',
      body: { password: els.loginForm.elements.password.value },
    });
    els.loginForm.reset();
    showApp();
    setView(window.location.hash === '#settings' ? 'settings' : 'alerts');
    await loadState({ quiet: true });
  } catch (error) {
    setLiveText(els.loginError, error.message);
  } finally {
    els.loginSubmit.disabled = false;
    els.loginSubmit.textContent = 'Sign in';
  }
});

els.signOutButton.addEventListener('click', async () => {
  els.signOutButton.disabled = true;
  try {
    await api('/api/logout', { method: 'POST' });
  } catch {
    // Clearing the screen matters more than the round-trip.
  } finally {
    els.signOutButton.disabled = false;
    ui.subscriptions = [];
    ui.selectedId = null;
    ui.loadError = null;
    ui.matchState = { id: null, status: 'idle', matches: [], error: null };
    ui.settings = null;
    ui.settingsLoaded = false;
    ui.settingsLocked = false;
    showLogin('Signed out.');
  }
});

async function bootstrap() {
  let info = null;
  try {
    info = await api('/api/session');
  } catch {
    // The server is unreachable; loadState below surfaces the usual error state.
  }
  ui.passwordRequired = Boolean(info?.passwordRequired);
  if (info?.authenticated || info?.passwordRequired === false) {
    showApp();
    setView(window.location.hash === '#settings' ? 'settings' : 'alerts');
    await loadState();
    return;
  }
  if (info?.passwordRequired) {
    showLogin();
    return;
  }
  showApp();
  setView(window.location.hash === '#settings' ? 'settings' : 'alerts');
  await loadState();
}

bootstrap();
setInterval(() => {
  if (!document.hidden && ui.authenticated && ui.view === 'alerts' && !ui.settingsLocked) {
    loadState({ quiet: true });
  }
}, 30_000);
