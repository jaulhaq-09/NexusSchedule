export function readStoredUser() {
  try {
    return JSON.parse(localStorage.getItem("user") || "{}") || {};
  } catch {
    return {};
  }
}

export function clearAuthStorage() {
  localStorage.removeItem("token");
  localStorage.removeItem("role");
  localStorage.removeItem("userRole");
  localStorage.removeItem("user");
  localStorage.removeItem("isAuthenticated");
  localStorage.removeItem("userEmail");
}

export function formatApiError(err, fallback = "Something went wrong") {
  const detail = err?.response?.data?.detail;
  if (typeof detail === "string" && detail.trim()) return detail.trim();
  if (Array.isArray(detail) && detail.length > 0) {
    return detail
      .map((item) => {
        if (typeof item === "string") return item;
        const field = Array.isArray(item?.loc) ? item.loc[item.loc.length - 1] : null;
        return field && item?.msg ? `${field}: ${item.msg}` : item?.msg || JSON.stringify(item);
      })
      .join(" · ");
  }
  if (detail && typeof detail === "object") {
    const conflicts = Array.isArray(detail.conflicts) && detail.conflicts.length
      ? `: ${detail.conflicts[0]}`
      : "";
    if (detail.message) return `${detail.message}${conflicts}`;
    return JSON.stringify(detail);
  }
  if (err?.message) return err.message;
  return fallback;
}

export function initialsOf(name = "") {
  const cleaned = String(name || "")
    .replace(/^(Dr\.?|Prof\.?|Mr\.?|Ms\.?|Mrs\.?)\s+/i, "")
    .trim();
  if (!cleaned) return "";
  return cleaned
    .split(/\s+/)
    .map((part) => part[0])
    .filter(Boolean)
    .join("")
    .toUpperCase();
}
