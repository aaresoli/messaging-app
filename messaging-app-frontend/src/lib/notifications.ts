import { readStored, writeStored } from "./storage";

const KEY = "notifications";

export const notificationsSupported = () => "Notification" in window;

export const notificationsOn = () =>
  notificationsSupported() &&
  Notification.permission === "granted" &&
  readStored(KEY) === "on";

export const turnNotificationsOff = () => writeStored(KEY, null);

export const showNotification = (
  title: string,
  body: string,
  options: { tag?: string; onClick?: () => void } = {},
) => {
  try {
    const notification = new Notification(title, { body, tag: options.tag });
    notification.onclick = () => {
      window.focus();
      options.onClick?.();
      notification.close();
    };
    return true;
  } catch {
    // Chrome on Android has the API but only lets a service worker use it.
    return false;
  }
};

/** Asks for permission and shows one, so it is clear they work. Returns why not, or null. */
export const turnNotificationsOn = async (): Promise<string | null> => {
  const permission = await Notification.requestPermission();
  if (permission !== "granted") {
    return "Your browser is blocking notifications. Allow them for this site in its settings.";
  }
  if (!showNotification("Notifications are on", "New messages will show up here.")) {
    return "This browser cannot show notifications from a web page.";
  }
  writeStored(KEY, "on");
  return null;
};
