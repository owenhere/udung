"use client";

import { useCallback, useEffect, useState } from "react";
import { useSearchParams } from "next/navigation";

interface ProfileGmailConnectProps {
  profileId: string;
  profileName: string;
}

interface GmailStatus {
  connected: boolean;
  email?: string;
  connectedAt?: string;
  oauthConfigured?: boolean;
  redirectUri?: string | null;
}

export function ProfileGmailConnect({ profileId, profileName }: ProfileGmailConnectProps) {
  const searchParams = useSearchParams();
  const [status, setStatus] = useState<GmailStatus | null>(null);
  const [loading, setLoading] = useState(true);
  const [disconnecting, setDisconnecting] = useState(false);
  const [banner, setBanner] = useState<{ type: "ok" | "err"; text: string } | null>(null);
  const [showSetup, setShowSetup] = useState(false);

  const loadStatus = useCallback(async () => {
    setLoading(true);
    try {
      const res = await fetch(`/api/profiles/${profileId}/gmail`);
      const data = (await res.json()) as GmailStatus & { error?: string };
      if (!res.ok) {
        setBanner({ type: "err", text: data.error ?? "Failed to load Gmail status" });
        setStatus({ connected: false });
        return;
      }
      setStatus(data);
      if (data.connected && data.email) {
        setBanner({ type: "ok", text: `Gmail connected: ${data.email}` });
      }
    } catch {
      setBanner({ type: "err", text: "Failed to load Gmail status" });
      setStatus({ connected: false });
    } finally {
      setLoading(false);
    }
  }, [profileId]);

  useEffect(() => {
    loadStatus().catch(() => {});
  }, [loadStatus]);

  useEffect(() => {
    const gmail = searchParams.get("gmail");
    if (gmail === "connected") {
      const email = searchParams.get("email");
      setBanner({
        type: "ok",
        text: email ? `Gmail connected: ${email}` : "Gmail connected successfully.",
      });
      loadStatus().catch(() => {});
    } else if (gmail === "error") {
      const message = searchParams.get("message");
      setBanner({
        type: "err",
        text: message ? decodeURIComponent(message) : "Gmail connect failed.",
      });
    }
  }, [searchParams, loadStatus]);

  const handleConnect = () => {
    window.location.href = `/api/profiles/${profileId}/gmail/connect`;
  };

  const handleDisconnect = async () => {
    setDisconnecting(true);
    try {
      const res = await fetch(`/api/profiles/${profileId}/gmail`, { method: "DELETE" });
      const data = (await res.json()) as { error?: string };
      if (!res.ok) {
        setBanner({ type: "err", text: data.error ?? "Disconnect failed" });
        return;
      }
      setBanner({ type: "ok", text: "Gmail disconnected." });
      await loadStatus();
    } catch {
      setBanner({ type: "err", text: "Disconnect failed" });
    } finally {
      setDisconnecting(false);
    }
  };

  const displayName = profileName.trim() || "this profile";
  const redirectUri =
    status?.redirectUri ?? "http://localhost:3000/api/auth/gmail/callback";

  return (
    <div className="mb-4 rounded-lg border border-zinc-200 bg-zinc-50 p-4 dark:border-zinc-700 dark:bg-zinc-900/50">
      <h2 className="mb-1 text-sm font-semibold text-zinc-900 dark:text-zinc-100">
        Greenhouse email verification
      </h2>
      <p className="mb-3 text-xs text-zinc-600 dark:text-zinc-400">
        Connect Gmail for <strong>{displayName}</strong> so auto-submit can read Greenhouse
        security codes sent to that profile&apos;s application email.
      </p>

      {banner && (
        <p
          className={`mb-3 text-sm ${
            banner.type === "ok"
              ? "text-green-700 dark:text-green-400"
              : "text-red-600 dark:text-red-400"
          }`}
        >
          {banner.text}
        </p>
      )}

      {loading ? (
        <p className="text-sm text-zinc-500">Checking Gmail connection…</p>
      ) : status?.oauthConfigured === false ? (
        <p className="text-sm text-amber-700 dark:text-amber-400">
          Server Gmail OAuth is not configured. Add GMAIL_OAUTH_CLIENT_ID and
          GMAIL_OAUTH_CLIENT_SECRET to <code className="text-xs">.env</code>, then restart the app.
        </p>
      ) : status?.connected ? (
        <div className="flex flex-wrap items-center gap-3">
          <span className="rounded bg-green-100 px-2 py-0.5 text-sm font-medium text-green-800 dark:bg-green-900/40 dark:text-green-300">
            Connected
          </span>
          <span className="text-sm text-zinc-800 dark:text-zinc-200">
            <strong>{status.email}</strong>
            {status.connectedAt ? (
              <span className="ml-2 text-xs text-zinc-500">
                ({new Date(status.connectedAt).toLocaleString()})
              </span>
            ) : null}
          </span>
          <button
            type="button"
            onClick={handleDisconnect}
            disabled={disconnecting}
            className="rounded border border-zinc-300 px-3 py-1.5 text-sm hover:bg-zinc-100 disabled:opacity-50 dark:border-zinc-600 dark:hover:bg-zinc-800"
          >
            {disconnecting ? "Disconnecting…" : "Disconnect Gmail"}
          </button>
          <button
            type="button"
            onClick={handleConnect}
            className="rounded border border-zinc-300 px-3 py-1.5 text-sm hover:bg-zinc-100 dark:border-zinc-600 dark:hover:bg-zinc-800"
          >
            Reconnect
          </button>
        </div>
      ) : (
        <div className="space-y-3">
          <div className="flex flex-wrap items-center gap-3">
            <span className="rounded bg-zinc-200 px-2 py-0.5 text-sm font-medium text-zinc-700 dark:bg-zinc-700 dark:text-zinc-300">
              Not connected
            </span>
            <button
              type="button"
              onClick={handleConnect}
              className="rounded bg-zinc-900 px-4 py-2 text-sm font-medium text-white hover:bg-zinc-800 dark:bg-zinc-100 dark:text-zinc-900 dark:hover:bg-zinc-200"
            >
              Connect {displayName}&apos;s Gmail
            </button>
            <button
              type="button"
              onClick={() => loadStatus().catch(() => {})}
              className="rounded border border-zinc-300 px-3 py-1.5 text-sm hover:bg-zinc-100 dark:border-zinc-600 dark:hover:bg-zinc-800"
            >
              Refresh status
            </button>
          </div>
          <p className="text-xs text-zinc-600 dark:text-zinc-400">
            After Google asks for permission, you should return to this profile page with a green
            &quot;Connected&quot; badge. If you land on support.google.com instead, Google blocked the
            OAuth flow before our app received the token.
          </p>
          <button
            type="button"
            onClick={() => setShowSetup((v) => !v)}
            className="text-xs font-medium text-zinc-700 underline hover:no-underline dark:text-zinc-300"
          >
            {showSetup ? "Hide Google Cloud setup" : "Google Cloud setup checklist"}
          </button>
          {showSetup ? (
            <ol className="list-decimal space-y-2 pl-5 text-xs text-zinc-600 dark:text-zinc-400">
              <li>
                In Google Cloud → <strong>APIs &amp; Services → Credentials</strong>, create a{" "}
                <strong>Web application</strong> OAuth client.
              </li>
              <li>
                Add this exact redirect URI (copy/paste):
                <code className="mt-1 block break-all rounded bg-zinc-200 px-2 py-1 text-[11px] text-zinc-800 dark:bg-zinc-800 dark:text-zinc-200">
                  {redirectUri}
                </code>
              </li>
              <li>
                Enable the <strong>Gmail API</strong> for the project (APIs &amp; Services →
                Library).
              </li>
              <li>
                On the OAuth consent screen → <strong>Data Access</strong>, add scope:{" "}
                <code className="text-[11px]">https://www.googleapis.com/auth/gmail.readonly</code>{" "}
                (shown as &quot;Read your email&quot;). Without this scope, Connect will always fail
                even after disconnect/reconnect.
              </li>
              <li>
                If you see &quot;Gmail read permission was not granted&quot;: revoke the app at
                Google Account → Security → Third-party access, confirm the scope above is on the
                consent screen, then Connect Gmail again and check &quot;Read your email&quot; on
                the Google permission screen.
              </li>
              <li>
                If the app is in <strong>Testing</strong> mode, add the Gmail address you are
                connecting under <strong>Audience → Test users</strong>.
              </li>
              <li>
                Restart <code className="text-[11px]">npm run dev</code> after changing{" "}
                <code className="text-[11px]">.env</code>, then try Connect again.
              </li>
            </ol>
          ) : null}
        </div>
      )}
    </div>
  );
}
