import { useCallback, useEffect, useState } from "react";
import {
  fetchExtensionMe,
  getBaseUrl,
  loginWithCredentials,
  logoutExtension,
  setBaseUrl,
  type ExtensionSessionUser,
} from "../api";
import { BidderPanel } from "../sidepanel/BidderPanel";

export default function App() {
  const [baseUrl, setBaseUrlState] = useState("");
  const [sessionUser, setSessionUser] = useState<ExtensionSessionUser | null>(null);
  const [checking, setChecking] = useState(true);
  const [loginEmail, setLoginEmail] = useState("");
  const [loginPassword, setLoginPassword] = useState("");
  const [loginLoading, setLoginLoading] = useState(false);
  const [loginError, setLoginError] = useState("");

  const canUseBidderPanel = (user: ExtensionSessionUser | null) =>
    !!user && (user.role === "bidder" || user.role === "admin" || user.isAdmin);

  const verifyAuth = useCallback(async () => {
    const me = await fetchExtensionMe();
    if (canUseBidderPanel(me)) {
      setSessionUser(me);
      return;
    }
    if (me) {
      setSessionUser(null);
      setLoginError("This extension is for bidder and admin accounts.");
      return;
    }
    setSessionUser(null);
  }, []);

  useEffect(() => {
    getBaseUrl()
      .then(async (url) => {
        setBaseUrlState(url);
        await verifyAuth();
      })
      .catch(() => setSessionUser(null))
      .finally(() => setChecking(false));
  }, [verifyAuth]);

  const saveUrl = async () => {
    const url = baseUrl.trim().replace(/\/$/, "") || "http://localhost:3000";
    await setBaseUrl(url);
    setBaseUrlState(url);
    setChecking(true);
    setLoginError("");
    try {
      await verifyAuth();
    } finally {
      setChecking(false);
    }
  };

  if (checking) {
    return (
      <div className="bidder-login">
        <p>Loading…</p>
      </div>
    );
  }

  if (canUseBidderPanel(sessionUser) && sessionUser) {
    return (
      <BidderPanel
        username={sessionUser.username}
        email={sessionUser.email}
        isAdmin={sessionUser.role === "admin" || sessionUser.isAdmin}
        onLoggedOut={() => {
          setSessionUser(null);
        }}
      />
    );
  }

  return (
    <div className="bidder-login">
      <h2>HereX Bidder</h2>
      <p>Sign in with your bidder or admin account.</p>
      <label>Server address</label>
      <input
        type="url"
        value={baseUrl}
        onChange={(e) => setBaseUrlState(e.target.value)}
        placeholder="http://localhost:3000"
      />
      <button type="button" className="btn-primary" onClick={() => void saveUrl()} style={{ marginBottom: "12px" }}>
        Save URL
      </button>
      <label>Email or username</label>
      <input
        type="text"
        value={loginEmail}
        onChange={(e) => setLoginEmail(e.target.value)}
        placeholder="Email or username"
      />
      <label>Password</label>
      <input
        type="password"
        value={loginPassword}
        onChange={(e) => setLoginPassword(e.target.value)}
        placeholder="Password"
      />
      {loginError ? <p className="error">{loginError}</p> : null}
      <button
        type="button"
        className="btn-primary"
        disabled={loginLoading || !loginEmail.trim() || !loginPassword}
        onClick={async () => {
          setLoginLoading(true);
          setLoginError("");
          try {
            const url = baseUrl.trim().replace(/\/$/, "") || "http://localhost:3000";
            await setBaseUrl(url);
            setBaseUrlState(url);
            const user = await loginWithCredentials(loginEmail, loginPassword);
            setLoginPassword("");
            if (!canUseBidderPanel(user)) {
              await logoutExtension();
              setSessionUser(null);
              setLoginError("This extension is for bidder and admin accounts.");
              return;
            }
            setSessionUser(user);
          } catch (e) {
            setLoginError(e instanceof Error ? e.message : "Login failed");
          } finally {
            setLoginLoading(false);
          }
        }}
      >
        {loginLoading ? "Logging in…" : "Log in"}
      </button>
    </div>
  );
}
