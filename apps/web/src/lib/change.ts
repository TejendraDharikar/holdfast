/** Sends a change to the API. The header proves it comes from this dashboard. */
export async function change(
  method: "POST" | "DELETE",
  path: string,
  body?: unknown,
): Promise<{ ok: true; data: unknown } | { ok: false; status: number; error: string }> {
  try {
    const response = await fetch(`/api/${path}`, {
      method,
      headers: {
        "x-holdfast": "dashboard",
        ...(body === undefined ? {} : { "content-type": "application/json" }),
      },
      ...(body === undefined ? {} : { body: JSON.stringify(body) }),
    });
    const data: unknown = await response.json().catch(() => undefined);
    if (response.ok) return { ok: true, data };
    const error = (data as { error?: string } | undefined)?.error;
    return { ok: false, status: response.status, error: error ?? "Something went wrong" };
  } catch {
    return { ok: false, status: 0, error: "Could not reach Holdfast" };
  }
}
