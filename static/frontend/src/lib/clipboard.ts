/**
 * Copy text to the clipboard. Falls back to execCommand when the async
 * Clipboard API is unavailable (plain-http LAN access is not a secure context).
 */
export async function copyText(text: string): Promise<void> {
  if (typeof navigator !== "undefined" && navigator.clipboard && window.isSecureContext) {
    await navigator.clipboard.writeText(text);
    return;
  }
  const host =
    (document.activeElement?.closest('[role="dialog"], [role="alertdialog"]') as HTMLElement | null) ??
    document.body;
  const ta = document.createElement("textarea");
  ta.value = text;
  ta.setAttribute("readonly", "");
  ta.style.position = "fixed";
  ta.style.top = "0";
  ta.style.left = "0";
  ta.style.opacity = "0";
  host.appendChild(ta);
  ta.focus();
  ta.select();
  const ok = document.execCommand("copy");
  host.removeChild(ta);
  if (!ok) throw new Error("The browser blocked clipboard access.");
}
