/// <reference types="vite/client" />
import type { ZenBridge } from '@zennotes/bridge-contract/bridge'

interface ImportMetaEnv {
  readonly VITE_ZENNOTES_CLOUD_DEV_URL?: string
  /** Google Drive sync's "iOS" OAuth client id (testflight.yml passes it in). */
  readonly VITE_ZOTLY_GOOGLE_IOS_CLIENT_ID?: string
}

interface ImportMeta {
  readonly env: ImportMetaEnv
}

declare global {
  interface Window {
    zen: ZenBridge
  }
}

export {}
