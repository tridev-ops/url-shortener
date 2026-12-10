export type LinkRow = {
  code: string;
  shortUrl: string;
  originalUrl: string;
  createdAt: string;
  clicks: number;
};

const API_URL = import.meta.env.VITE_API_URL ?? "";

export class ApiError extends Error {
  constructor(public status: number, message: string) {
    super(message);
  }
}

async function request<T>(
  path: string,
  options: { method?: string; body?: unknown; token?: string | null } = {},
): Promise<T> {
  const res = await fetch(API_URL + path, {
    method: options.method ?? "GET",
    headers: {
      ...(options.body ? { "Content-Type": "application/json" } : {}),
      ...(options.token ? { Authorization: `Bearer ${options.token}` } : {}),
    },
    body: options.body ? JSON.stringify(options.body) : undefined,
  });
  const data = await res.json().catch(() => null);
  if (!res.ok) {
    throw new ApiError(res.status, data?.message ?? data?.error ?? "Something went wrong");
  }
  return data as T;
}

export const api = {
  register: (email: string, password: string) =>
    request("/auth/register", { method: "POST", body: { email, password } }),
  login: (email: string, password: string) =>
    request<{ token: string }>("/auth/login", { method: "POST", body: { email, password } }),
  shorten: (url: string, customCode: string | undefined, token: string | null) =>
    request<{ code: string; shortUrl: string }>("/shorten", {
      method: "POST",
      body: { url, ...(customCode ? { customCode } : {}) },
      token,
    }),
  myLinks: (token: string) => request<LinkRow[]>("/me/links", { token }),
};