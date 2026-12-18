export interface Env {
  DB: D1Database;
  BUCKET: R2Bucket;
  SPACE_DO: DurableObjectNamespace;
  ASSETS: Fetcher;
  AI?: Ai;
  AI_BASE_URL?: string;
  AI_API_KEY?: string;
  AI_MODEL?: string;
  REGISTRATION_CODE?: string;
}
