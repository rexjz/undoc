import type { ExtensionEnv } from "./extensions/scope.ts";

export interface Env extends ExtensionEnv {
  DB: D1Database;
  BUCKET: R2Bucket;
  SPACE_DO: DurableObjectNamespace;
  ASSETS: Fetcher;
  AI?: Ai;
  AI_BASE_URL?: string;
  AI_API_KEY?: string;
  AI_MODEL?: string;
  AI_REQUIRE_APPROVAL?: string;
  REGISTRATION_CODE?: string;
  REQUIRE_INVITATION?: string;
}
