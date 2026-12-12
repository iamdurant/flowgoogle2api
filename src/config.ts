const cookieRefreshIntervalMs = Number(process.env.COOKIE_REFRESH_INTERVAL_MS || 30 * 60_000);
const tabIdleMs = Number(process.env.TAB_IDLE_MS || 10 * 60_000);
const editConcurrency = Number(process.env.MAX_EDIT_CONCURRENCY || 4);
const queueSize = Number(process.env.MAX_QUEUE_SIZE || 128);

export const config = {
  port: Number(process.env.PORT || 3000),
  host: process.env.HOST || "0.0.0.0",
  authKey: process.env.AUTH_KEY || "",
  accountsFile: process.env.ACCOUNTS_FILE || "data/accounts.json",
  statsFile: process.env.STATS_FILE || "data/stats.json",
  logsFile: process.env.LOGS_FILE || "data/logs.jsonl",
  publicBaseUrl: process.env.PUBLIC_BASE_URL || "",
  proxyUrl: process.env.FLOW_PROXY || process.env.HTTPS_PROXY || process.env.HTTP_PROXY || "",
  defaultModel: process.env.DEFAULT_MODEL || "nano-banana-3",
  defaultAspect: process.env.DEFAULT_ASPECT || "16:9",
  default2k: (process.env.DEFAULT_2K || "true") !== "false",
  imageDir: process.env.IMAGE_DIR || "data/images",
  imageTtlMs: Number(process.env.IMAGE_TTL_MS || 3600_000),
  cookieRefreshIntervalMs: Math.max(60_000, Number.isFinite(cookieRefreshIntervalMs) ? cookieRefreshIntervalMs : 30 * 60_000),
  chromeHeadless: (process.env.CHROME_HEADLESS || "true") !== "false",
  chromeCdpUrl: process.env.CHROME_CDP_URL || "",
  chromePrewarm: process.env.CHROME_PREWARM === "true",
  tabIdleMs: Number.isFinite(tabIdleMs) ? Math.max(0, tabIdleMs) : 10 * 60_000,
  generateTimeoutMs: Number(process.env.GENERATE_TIMEOUT_MS || 180_000),
  maxConcurrency: Number(process.env.MAX_CONCURRENCY || 128),
  maxEditConcurrency: Number.isSafeInteger(editConcurrency) && editConcurrency > 0 ? editConcurrency : 4,
  maxQueueSize: Number.isSafeInteger(queueSize) && queueSize >= 0 ? queueSize : 128,
  queueTimeoutMs: Number(process.env.QUEUE_TIMEOUT_MS || 120_000),
  workersPerAccount: Number(process.env.WORKERS_PER_ACCOUNT || 4),
  agentMode: (process.env.AGENT_MODE || "false") === "true",
};
