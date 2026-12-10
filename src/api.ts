export class ApiError extends Error {
  constructor(
    message: string,
    readonly status: number,
  ) {
    super(message);
  }
}

export async function request<T>(
  path: string,
  method = "GET",
  body?: unknown,
  signal?: AbortSignal,
): Promise<T> {
  const options: RequestInit = {
    method,
    ...(signal ? { signal } : {}),
    ...(body === undefined
      ? {}
      : {
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify(body),
        }),
  };
  const result = await fetch(`/api/v1${path}`, options);
  const payload = await result.json().catch(() => null);
  if (!result.ok || !payload) {
    throw new ApiError(
      payload?.error ?? "Couldn’t reach Decognito. Try again in a moment.",
      result.status,
    );
  }
  return payload as T;
}

export function message(error: unknown) {
  return error instanceof ApiError
    ? error.message
    : "Couldn’t reach Decognito. Check your connection and try again.";
}

export function timeAgo(at: number) {
  const minutes = Math.floor((Date.now() - at) / 60_000);
  if (minutes < 1) return "just now";
  if (minutes < 60) return `${minutes}m ago`;
  if (minutes < 1440) return `${Math.floor(minutes / 60)}h ago`;
  if (minutes < 10080) return `${Math.floor(minutes / 1440)}d ago`;
  return new Intl.DateTimeFormat(undefined, {
    month: "short",
    day: "numeric",
    year: "numeric",
  }).format(at);
}
