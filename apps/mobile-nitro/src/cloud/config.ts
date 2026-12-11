import { DEFAULT_HOSTED_APP_URL } from "@t3tools/shared/connectAuth";

declare const __T3CODE_CLERK_CLI_OAUTH_CLIENT_ID__: string;
declare const __T3CODE_CLERK_PUBLISHABLE_KEY__: string;
declare const __T3CODE_RELAY_URL__: string;
declare const __T3CODE_HOSTED_APP_URL__: string;

const publishableKey =
  typeof __T3CODE_CLERK_PUBLISHABLE_KEY__ === "undefined" ? "" : __T3CODE_CLERK_PUBLISHABLE_KEY__;
const relayUrl = typeof __T3CODE_RELAY_URL__ === "undefined" ? "" : __T3CODE_RELAY_URL__;
const clientId =
  typeof __T3CODE_CLERK_CLI_OAUTH_CLIENT_ID__ === "undefined"
    ? ""
    : __T3CODE_CLERK_CLI_OAUTH_CLIENT_ID__;

export const CLERK_PUBLISHABLE_KEY =
  publishableKey && relayUrl ? publishableKey : "pk_live_Y2xlcmsudDMuY29kZXMk";
export const CLERK_CLI_OAUTH_CLIENT_ID = publishableKey && relayUrl ? clientId || null : null;
export const CLERK_RELAY_JWT_TEMPLATE = "t3-relay";
export const RELAY_URL = publishableKey && relayUrl ? relayUrl : "https://relay.t3.codes";

export const HOSTED_APP_URL =
  (typeof __T3CODE_HOSTED_APP_URL__ === "undefined" ? "" : __T3CODE_HOSTED_APP_URL__) ||
  DEFAULT_HOSTED_APP_URL;
