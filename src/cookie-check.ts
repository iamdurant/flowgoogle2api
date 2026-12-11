import { request, ProxyAgent } from "undici";
import { cookieHeader, mergeSetCookieRecords, type CookieRecord } from "./accounts.js";
import { config } from "./config.js";

const UA = "Mozilla/5.0 (X11; Linux x86_64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/148.0.0.0 Safari/537.36";
let agent: ProxyAgent | undefined;
let agentFor = "";

function dispatcher() {
  if (!config.proxyUrl) return undefined;
  if (!agent || agentFor !== config.proxyUrl) {
    agent = new ProxyAgent(config.proxyUrl);
    agentFor = config.proxyUrl;
  }
  return agent;
}

export type CookieRefreshResult =
  | { ok: true; cookies: CookieRecord[]; changed: boolean }
  | { ok: false; authRequired: boolean; error: string };

function isGoogleHost(hostname: string): boolean {
  const host = hostname.toLowerCase();
  return host === "google.com" || host.endsWith(".google.com");
}

/** Validate and rotate a Google session through RotateCookiesPage without Chrome. */
export async function refreshFlowCookies(cookies: CookieRecord[]): Promise<CookieRefreshResult> {
  if (!cookies.length) {
    return { ok: false, authRequired: true, error: "cookie jar is empty" };
  }

  let url = new URL("https://accounts.google.com/RotateCookiesPage");
  let updated = cookies.map((cookie) => ({ ...cookie }));
  const controller = new AbortController();
  const timeout = setTimeout(() => controller.abort(), 45_000);
  timeout.unref?.();

  try {
    for (let hop = 0; hop < 6; hop++) {
      if (url.protocol !== "https:" || !isGoogleHost(url.hostname)) {
        return { ok: false, authRequired: true, error: "Google redirected outside trusted hosts" };
      }

      const response = await request(url, {
        dispatcher: dispatcher(),
        headersTimeout: 20_000,
        bodyTimeout: 20_000,
        signal: controller.signal,
        headers: {
          "user-agent": UA,
          "accept-language": "zh-CN,zh;q=0.9",
          accept: "text/html,application/xhtml+xml,application/xml;q=0.9,*/*;q=0.8",
          referer: "https://flow.google.com/",
          cookie: cookieHeader(updated, url.hostname, url.pathname),
        },
      });
      const setCookie = response.headers["set-cookie"];
      updated = mergeSetCookieRecords(updated, setCookie, url.href);
      await response.body.text();

      const locationHeader = response.headers.location;
      const location = Array.isArray(locationHeader) ? locationHeader[0] : locationHeader;
      if (response.statusCode >= 300 && response.statusCode < 400 && location) {
        const next = new URL(location, url);
        if (!isGoogleHost(next.hostname) || next.protocol !== "https:") {
          return { ok: false, authRequired: true, error: "Google redirected outside trusted hosts" };
        }
        if (isGoogleSignInUrl(next)) {
          return { ok: false, authRequired: true, error: "Google requires sign-in to rotate cookies" };
        }
        url = next;
        continue;
      }

      if (response.statusCode === 401) {
        return {
          ok: false,
          authRequired: true,
          error: "Google rejected the session cookies: HTTP 401",
        };
      }
      if (response.statusCode < 200 || response.statusCode >= 300) {
        return {
          ok: false,
          authRequired: false,
          error: `Google cookie rotation failed: HTTP ${response.statusCode}`,
        };
      }
      if (
        url.hostname !== "accounts.google.com" ||
        url.pathname.replace(/\/+$/, "").toLowerCase() !== "/rotatecookiespage" ||
        isGoogleSignInUrl(url)
      ) {
        return {
          ok: false,
          authRequired: true,
          error: "Google did not return the cookie rotation page",
        };
      }

      return {
        ok: true,
        cookies: updated,
        changed: JSON.stringify(updated) !== JSON.stringify(cookies),
      };
    }
    return { ok: false, authRequired: false, error: "Google cookie rotation redirect limit exceeded" };
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    return { ok: false, authRequired: false, error: message || "Flow cookie refresh failed" };
  } finally {
    clearTimeout(timeout);
  }
}

function isGoogleSignInUrl(url: URL): boolean {
  return url.hostname === "accounts.google.com" && /\/((v\d+\/)?signin|servicelogin)(\/|$)/i.test(url.pathname);
}
