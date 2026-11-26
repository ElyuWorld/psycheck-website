export function safeHttpUrl(value: string | null | undefined): string | null {
  const raw = (value || "").trim();

  if (!raw) {
    return null;
  }

  try {
    const url = new URL(raw);

    if (url.protocol !== "https:" && url.protocol !== "http:") {
      return null;
    }

    if (url.username || url.password) {
      return null;
    }

    if (url.protocol === "http:" && url.hostname !== "localhost") {
      return null;
    }

    return url.toString();
  } catch {
    return null;
  }
}
