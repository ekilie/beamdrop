import { useEffect } from "react";
import { notify } from "@/lib/notify";

const OFFLINE_TOAST_ID = "network-offline";

/** One persistent "offline" toast while the browser has no network, cleared when it returns. */
export function useNetworkStatusToasts() {
  useEffect(() => {
    const offline = () =>
      notify.warning("You're offline", {
        id: OFFLINE_TOAST_ID,
        description: "Changes can't be saved until your connection comes back.",
        duration: Infinity,
      });
    const online = () => {
      notify.dismiss(OFFLINE_TOAST_ID);
      notify.success("Back online", { id: "network-online" });
    };
    if (!navigator.onLine) offline();
    window.addEventListener("offline", offline);
    window.addEventListener("online", online);
    return () => {
      window.removeEventListener("offline", offline);
      window.removeEventListener("online", online);
    };
  }, []);
}
