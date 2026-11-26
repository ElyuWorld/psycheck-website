import { createUserClient } from "@/lib/supabase/user-client";
import type { User } from "@supabase/supabase-js";
import type { Database } from "@/lib/database.types";
import type { SupabaseClient } from "@supabase/supabase-js";

const UUID_RE =
  /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;

type Authed = {
  supabase: SupabaseClient<Database>;
  user: User;
};

function unauthorized() {
  return { error: Response.json({ error: "Unauthorized" }, { status: 401 }) };
}

function forbidden() {
  return { error: Response.json({ error: "Forbidden" }, { status: 403 }) };
}

export function isUuid(value: string): boolean {
  return UUID_RE.test(value);
}

export function publicErrorMessage(error: unknown): string {
  if (process.env.NODE_ENV !== "production" && error instanceof Error) {
    return error.message;
  }

  return "Something went wrong. Please try again.";
}

export async function requireUser(
  request: Request
): Promise<Authed | { error: Response }> {
  const authHeader = request.headers.get("authorization") || "";
  const accessToken = authHeader.startsWith("Bearer ")
    ? authHeader.slice("Bearer ".length).trim()
    : "";

  if (!accessToken) {
    return unauthorized();
  }

  const supabase = createUserClient(accessToken);
  const {
    data: { user },
    error,
  } = await supabase.auth.getUser();

  if (error || !user) {
    return unauthorized();
  }

  return { supabase, user };
}

export async function requireStaff(
  request: Request
): Promise<Authed | { error: Response }> {
  const result = await requireUser(request);

  if ("error" in result) {
    return result;
  }

  const { data: profile, error } = await result.supabase
    .from("profiles")
    .select("role")
    .eq("id", result.user.id)
    .single();

  if (
    error ||
    !profile ||
    (profile.role !== "counselor" && profile.role !== "admin")
  ) {
    return forbidden();
  }

  return result;
}
