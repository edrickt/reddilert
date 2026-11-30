import { matchingKeywords } from './match.js';

const RETENTION_SECONDS = 30 * 24 * 60 * 60;

function matchPost(subscription, post) {
  const haystack = `${post.title}\n${post.selftext ?? ''}`;
  const matched = matchingKeywords(haystack, subscription.keywords);
  const isMatch =
    subscription.matchMode === 'all'
      ? matched.length === subscription.keywords.length && subscription.keywords.length > 0
      : matched.length > 0;
  return { isMatch, keywords: matched };
}

export function createPoller({ db, config, fetchPosts, mailer, now = Date.now, log }) {
  let running = false;

  const nowSeconds = () => Math.floor(now() / 1000);

  async function pollSubscription(subscription, { cache, budget }) {
    const current = nowSeconds();
    const cutoff = Math.max(current - config.poll.maxGapSeconds, subscription.createdAt);
    let fetched = 0;
    let matches = 0;
    let emailsSent = 0;
    let emailFailures = 0;

    try {
      const cacheKey = subscription.subreddit.toLowerCase();
      if (!cache.has(cacheKey)) {
        cache.set(cacheKey, fetchPosts(subscription.subreddit));
      }
      const posts = await cache.get(cacheKey);
      fetched = posts.length;

      for (const post of posts) {
        if (!post.id || db.hasSeen(subscription.id, post.id)) continue;

        const createdUtc = Number(post.createdUtc) || 0;
        const isEligible = createdUtc >= cutoff;
        const { isMatch, keywords } = isEligible
          ? matchPost(subscription, post)
          : { isMatch: false, keywords: [] };

        if (isMatch && budget.remaining <= 0) {
          log.warn(
            `Email cap reached for this poll; leaving newer posts for r/${subscription.subreddit} until the next tick.`,
          );
          break;
        }

        const inserted = db.insertSeen({
          subscriptionId: subscription.id,
          postId: post.id,
          title: post.title,
          author: post.author,
          permalink: post.permalink,
          createdUtc,
          matched: isMatch,
          seenAt: current,
        });
        // A concurrent poll (manual check plus scheduler) may have inserted it first.
        if (!inserted || !isMatch) continue;

        matches += 1;
        try {
          await mailer.sendAlert({
            to: subscription.email,
            subscription,
            post,
            matchedKeywords: keywords,
          });
          db.recordAlert(subscription.id, post.id, true, null);
          emailsSent += 1;
        } catch (error) {
          emailFailures += 1;
          const message = String(error?.message ?? error).slice(0, 500);
          db.recordAlert(subscription.id, post.id, false, message);
          log.error(`Email failed for r/${subscription.subreddit} "${post.title}": ${message}`);
        } finally {
          budget.remaining -= 1;
        }
      }

      db.markChecked(subscription.id, { at: current, error: null });
      return {
        subscriptionId: subscription.id,
        subreddit: subscription.subreddit,
        fetched,
        matches,
        emailsSent,
        emailFailures,
        error: null,
      };
    } catch (error) {
      const message = String(error?.message ?? error).slice(0, 500);
      db.markChecked(subscription.id, { at: nowSeconds(), error: message });
      log.warn(`Poll failed for r/${subscription.subreddit}: ${message}`);
      return {
        subscriptionId: subscription.id,
        subreddit: subscription.subreddit,
        fetched,
        matches,
        emailsSent,
        emailFailures,
        error: message,
      };
    }
  }

  async function tick() {
    if (running) {
      return { skipped: true, checked: 0, emailsSent: 0, results: [] };
    }
    running = true;
    try {
      const current = nowSeconds();
      const due = db.listDueSubscriptions(current - config.poll.intervalSeconds);
      const cache = new Map();
      const budget = { remaining: config.poll.maxEmailsPerTick };
      const results = [];

      for (const subscription of due) {
        results.push(await pollSubscription(subscription, { cache, budget }));
      }

      db.pruneSeen(current - RETENTION_SECONDS);

      const emailsSent = results.reduce((total, result) => total + result.emailsSent, 0);
      if (due.length > 0 || emailsSent > 0) {
        log.info(
          `Poll complete: ${due.length} subscription(s), ${emailsSent} email(s) sent.`,
        );
      }
      return { skipped: false, checked: due.length, emailsSent, results };
    } finally {
      running = false;
    }
  }

  async function checkSubscription(id) {
    const subscription = db.getSubscription(id);
    if (!subscription) return null;
    const result = await pollSubscription(subscription, {
      cache: new Map(),
      budget: { remaining: config.poll.maxEmailsPerTick },
    });
    db.pruneSeen(nowSeconds() - RETENTION_SECONDS);
    return result;
  }

  return {
    tick,
    checkSubscription,
    get isRunning() {
      return running;
    },
  };
}
