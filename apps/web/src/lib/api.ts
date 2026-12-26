import "server-only";
import { cookies } from "next/headers";
import { notFound, redirect } from "next/navigation";

const API_URL = process.env["API_URL"] ?? "http://127.0.0.1:4200";

/** Reads from the API as the signed-in visitor. */
export async function readApi<T>(path: string): Promise<T> {
  const response = await fetch(`${API_URL}/api/${path}`, {
    headers: { cookie: (await cookies()).toString() },
    cache: "no-store",
  });
  if (response.status === 401) redirect("/login");
  if (response.status === 404) notFound();
  if (!response.ok) throw new Error(`The API answered ${response.status}`);
  return (await response.json()) as T;
}
