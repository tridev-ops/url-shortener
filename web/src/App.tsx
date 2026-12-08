import { useCallback, useEffect, useState, type FormEvent } from "react";
import { api, ApiError, type LinkRow } from "./api";

function loadToken(): string | null {
  try {
    return localStorage.getItem("token");
  } catch {
    return null;
  }
}

function saveToken(token: string | null) {
  try {
    if (token) localStorage.setItem("token", token);
    else localStorage.removeItem("token");
  } catch {
    /* storage unavailable, ignore */
  }
}

export default function App() {
  const [token, setToken] = useState<string | null>(loadToken);
  const [links, setLinks] = useState<LinkRow[]>([]);

  const logout = useCallback(() => {
    saveToken(null);
    setToken(null);
    setLinks([]);
  }, []);

  const refresh = useCallback(async () => {
    if (!token) return;
    try {
      setLinks(await api.myLinks(token));
    } catch (err) {
      if (err instanceof ApiError && err.status === 401) logout(); // token expired
    }
  }, [token, logout]);

  useEffect(() => {
    void refresh();
  }, [refresh]);

  return (
    <main>
      <h1>Shortener</h1>
      <Shorten token={token} onCreated={refresh} onExpired={logout} />
      {token ? (
        <>
          <div className="row">
            <h2>Your links</h2>
            <div>
              <button onClick={refresh}>Refresh</button>{" "}
              <button onClick={logout}>Log out</button>
            </div>
          </div>
          <LinksTable links={links} />
        </>
      ) : (
        <AuthForm
          onLogin={(t) => {
            saveToken(t);
            setToken(t);
          }}
        />
      )}
    </main>
  );
}

function Shorten(props: {
  token: string | null;
  onCreated: () => void;
  onExpired: () => void;
}) {
  const [url, setUrl] = useState("");
  const [customCode, setCustomCode] = useState("");
  const [result, setResult] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  async function submit(e: FormEvent) {
    e.preventDefault();
    setBusy(true);
    setError(null);
    setResult(null);
    try {
      const res = await api.shorten(url.trim(), customCode.trim() || undefined, props.token);
      setResult(res.shortUrl);
      setUrl("");
      setCustomCode("");
      props.onCreated();
    } catch (err) {
      if (err instanceof ApiError && err.status === 401) {
        props.onExpired();
        setError("Your session expired. Please log in again.");
      } else {
        setError(err instanceof Error ? err.message : "Request failed");
      }
    } finally {
      setBusy(false);
    }
  }

  return (
    <form onSubmit={submit}>
      <input
        placeholder="https://example.com/a-very-long-link"
        value={url}
        onChange={(e) => setUrl(e.target.value)}
        required
      />
      <input
        placeholder="Custom code (optional, 3-20 letters, numbers, - or _)"
        value={customCode}
        onChange={(e) => setCustomCode(e.target.value)}
      />
      <button type="submit" disabled={busy}>
        {busy ? "Shortening..." : "Shorten"}
      </button>
      {!props.token && <p className="hint">Log in below to keep track of your links.</p>}
      {result && (
        <p>
          <a href={result} target="_blank" rel="noreferrer">
            {result}
          </a>{" "}
          <button type="button" onClick={() => navigator.clipboard.writeText(result)}>
            Copy
          </button>
        </p>
      )}
      {error && <p className="error">{error}</p>}
    </form>
  );
}

function AuthForm({ onLogin }: { onLogin: (token: string) => void }) {
  const [mode, setMode] = useState<"login" | "register">("login");
  const [email, setEmail] = useState("");
  const [password, setPassword] = useState("");
  const [error, setError] = useState<string | null>(null);

  async function submit(e: FormEvent) {
    e.preventDefault();
    setError(null);
    try {
      if (mode === "register") await api.register(email, password);
      const { token } = await api.login(email, password);
      onLogin(token);
    } catch (err) {
      setError(err instanceof Error ? err.message : "Request failed");
    }
  }

  return (
    <form onSubmit={submit}>
      <h2>{mode === "login" ? "Log in" : "Create account"}</h2>
      <input
        type="email"
        placeholder="Email"
        value={email}
        onChange={(e) => setEmail(e.target.value)}
        required
      />
      <input
        type="password"
        placeholder="Password (8+ characters)"
        value={password}
        onChange={(e) => setPassword(e.target.value)}
        minLength={8}
        maxLength={72}
        required
      />
      <button type="submit">{mode === "login" ? "Log in" : "Register"}</button>
      <button
        type="button"
        className="link"
        onClick={() => setMode(mode === "login" ? "register" : "login")}
      >
        {mode === "login" ? "Need an account? Register" : "Have an account? Log in"}
      </button>
      {error && <p className="error">{error}</p>}
    </form>
  );
}

function LinksTable({ links }: { links: LinkRow[] }) {
  if (links.length === 0) return <p>No links yet. Shorten one above.</p>;
  return (
    <table>
      <thead>
        <tr>
          <th>Short link</th>
          <th>Original</th>
          <th>Clicks</th>
          <th>Created</th>
        </tr>
      </thead>
      <tbody>
        {links.map((l) => (
          <tr key={l.code}>
            <td>
              <a href={l.shortUrl} target="_blank" rel="noreferrer">
                {l.code}
              </a>
            </td>
            <td className="truncate" title={l.originalUrl}>
              {l.originalUrl}
            </td>
            <td>{l.clicks}</td>
            <td>{new Date(l.createdAt).toLocaleDateString()}</td>
          </tr>
        ))}
      </tbody>
    </table>
  );
}