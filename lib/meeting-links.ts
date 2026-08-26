const ANY_URL_RE = /https?:\/\/[^\s<>"'\)\]]+/gi;

const MEETING_HOSTS = [
  "teams.microsoft.com",
  "teams.live.com",
  "meet.google.com",
  "zoom.us",
  "zoom.com",
  "webex.com",
];

export function cleanUrl(raw: string): string {
  return raw.replace(/[.,;:!?)]+$/, "");
}

export function allUrls(text: string): string[] {
  if (!text) return [];
  const found = text.match(ANY_URL_RE) ?? [];
  return [...new Set(found.map(cleanUrl))];
}

function hostnameOf(href: string): string | null {
  try {
    return new URL(href).hostname.toLowerCase();
  } catch {
    return null;
  }
}

export function isMeetingUrl(href: string): boolean {
  const host = hostnameOf(href);
  if (!host) return false;
  return MEETING_HOSTS.some(
    (h) => host === h || host.endsWith(`.${h}`) || host.includes(h)
  );
}

export function joinMeetingLinks(text: string): string[] {
  return allUrls(text).filter(isMeetingUrl);
}

export function meetingLinkLabel(href: string): string {
  const host = hostnameOf(href) || href.toLowerCase();
  if (host.includes("teams.microsoft.com") || host.includes("teams.live.com")) {
    return "Join Teams meeting";
  }
  if (host.includes("zoom.")) return "Join Zoom meeting";
  if (host.includes("meet.google.com")) return "Join Google Meet";
  if (host.includes("webex.com")) return "Join Webex meeting";
  return href;
}

export const URL_RE = ANY_URL_RE;
