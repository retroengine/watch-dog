/// <reference types="vite/client" />

// Public build-time settings (section M10). Everything in import.meta.env ends up in the browser bundle.
interface ImportMetaEnv {
  readonly VITE_SITE_URL?: string;
  readonly VITE_STATUS_SLUG?: string;
  readonly VITE_BOT_IPS?: string;
}
