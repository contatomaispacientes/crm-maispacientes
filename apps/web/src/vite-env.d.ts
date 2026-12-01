/// <reference types="vite/client" />

interface ImportMetaEnv {
  /** DSN do Sentry; vazio desliga o envio (FND-13.4). */
  readonly VITE_SENTRY_DSN?: string;
}

interface ImportMeta {
  readonly env: ImportMetaEnv;
}
