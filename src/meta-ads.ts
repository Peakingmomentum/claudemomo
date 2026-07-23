// Meta (Facebook/Instagram) Marketing API client — creates and manages ad
// campaigns, ad sets, creatives, and ads.
//
// Auth: a long-lived System User access token, generated once in Meta
// Business Manager (Business Settings → System Users → Generate Token,
// scoped to the target ad account with ads_management permission) and set
// as META_ACCESS_TOKEN. The ad account is set as META_AD_ACCOUNT_ID
// ("act_..." or the bare numeric id). See CLAUDE.md for the full setup.
//
// API docs: https://developers.facebook.com/docs/marketing-apis

const META_API_VERSION = process.env.META_API_VERSION || "v21.0";
const GRAPH_BASE = `https://graph.facebook.com/${META_API_VERSION}`;

export interface MetaCreds {
  accessToken: string;
  adAccountId: string; // "act_123456789"
}

/**
 * Loads Meta credentials from the environment. Returns null if unset, so
 * callers can skip offering Meta Ads tools when the integration isn't
 * configured (mirrors the SMITHERY_API_KEY pattern in worker.ts).
 */
export function loadMetaCredsFromEnv(): MetaCreds | null {
  const accessToken = process.env.META_ACCESS_TOKEN;
  const rawAccountId = process.env.META_AD_ACCOUNT_ID;
  if (!accessToken || !rawAccountId) return null;
  return {
    accessToken,
    adAccountId: rawAccountId.startsWith("act_") ? rawAccountId : `act_${rawAccountId}`,
  };
}

export type MetaResult<T> = { ok: true; data: T } | { ok: false; error: string };

/**
 * Refuses to activate a campaign/ad set/ad unless the caller explicitly
 * confirms it — creating with status ACTIVE starts spending real ad budget
 * immediately, so this must be an intentional, explicit choice rather than
 * a default the model can reach accidentally.
 */
function guardLiveSpend(
  status: string | undefined,
  confirmLiveSpend: boolean | undefined
): { ok: false; error: string } | null {
  if (status === "ACTIVE" && confirmLiveSpend !== true) {
    return {
      ok: false,
      error:
        'Refusing to set status "ACTIVE" without confirm_live_spend: true — this would start spending real ad budget immediately. Create/update as "PAUSED" (the default) and activate explicitly once reviewed.',
    };
  }
  return null;
}

async function metaRequest<T = unknown>(
  path: string,
  creds: MetaCreds,
  params: Record<string, unknown> = {},
  method: "GET" | "POST" = "GET"
): Promise<MetaResult<T>> {
  const form = new URLSearchParams();
  for (const [key, value] of Object.entries(params)) {
    if (value === undefined || value === null) continue;
    form.set(key, typeof value === "object" ? JSON.stringify(value) : String(value));
  }
  form.set("access_token", creds.accessToken);

  try {
    const res =
      method === "GET"
        ? await fetch(`${GRAPH_BASE}${path}?${form.toString()}`)
        : await fetch(`${GRAPH_BASE}${path}`, { method: "POST", body: form });

    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    const json: any = await res.json().catch(() => null);
    if (!res.ok || json?.error) {
      const msg = json?.error?.message || `HTTP ${res.status}`;
      return { ok: false, error: `Meta API error: ${msg}` };
    }
    return { ok: true, data: json as T };
  } catch (e) {
    return { ok: false, error: `Meta API request failed: ${(e as Error).message}` };
  }
}

export async function createCampaign(
  creds: MetaCreds,
  input: {
    name: string;
    objective: string;
    status?: "ACTIVE" | "PAUSED";
    special_ad_categories?: string[];
    confirm_live_spend?: boolean;
  }
): Promise<MetaResult<{ id: string }>> {
  const guard = guardLiveSpend(input.status, input.confirm_live_spend);
  if (guard) return guard;
  return metaRequest(
    `/${creds.adAccountId}/campaigns`,
    creds,
    {
      name: input.name,
      objective: input.objective,
      status: input.status ?? "PAUSED",
      special_ad_categories: input.special_ad_categories ?? [],
    },
    "POST"
  );
}

export async function createAdSet(
  creds: MetaCreds,
  input: {
    campaign_id: string;
    name: string;
    daily_budget_cents: number;
    billing_event?: string;
    optimization_goal?: string;
    targeting: Record<string, unknown>;
    status?: "ACTIVE" | "PAUSED";
    start_time?: string;
    confirm_live_spend?: boolean;
  }
): Promise<MetaResult<{ id: string }>> {
  const guard = guardLiveSpend(input.status, input.confirm_live_spend);
  if (guard) return guard;
  return metaRequest(
    `/${creds.adAccountId}/adsets`,
    creds,
    {
      campaign_id: input.campaign_id,
      name: input.name,
      daily_budget: input.daily_budget_cents,
      billing_event: input.billing_event ?? "IMPRESSIONS",
      optimization_goal: input.optimization_goal ?? "LINK_CLICKS",
      targeting: input.targeting,
      status: input.status ?? "PAUSED",
      start_time: input.start_time,
    },
    "POST"
  );
}

export async function createAdCreative(
  creds: MetaCreds,
  input: {
    name: string;
    page_id: string;
    message: string;
    link: string;
    image_url?: string;
    call_to_action_type?: string;
  }
): Promise<MetaResult<{ id: string }>> {
  const linkData: Record<string, unknown> = {
    message: input.message,
    link: input.link,
    ...(input.image_url && { picture: input.image_url }),
    ...(input.call_to_action_type && {
      call_to_action: { type: input.call_to_action_type, value: { link: input.link } },
    }),
  };
  return metaRequest(
    `/${creds.adAccountId}/adcreatives`,
    creds,
    {
      name: input.name,
      object_story_spec: { page_id: input.page_id, link_data: linkData },
    },
    "POST"
  );
}

export async function createAd(
  creds: MetaCreds,
  input: {
    name: string;
    adset_id: string;
    creative_id: string;
    status?: "ACTIVE" | "PAUSED";
    confirm_live_spend?: boolean;
  }
): Promise<MetaResult<{ id: string }>> {
  const guard = guardLiveSpend(input.status, input.confirm_live_spend);
  if (guard) return guard;
  return metaRequest(
    `/${creds.adAccountId}/ads`,
    creds,
    {
      name: input.name,
      adset_id: input.adset_id,
      creative: { creative_id: input.creative_id },
      status: input.status ?? "PAUSED",
    },
    "POST"
  );
}

export async function updateStatus(
  creds: MetaCreds,
  input: {
    object_id: string;
    status: "ACTIVE" | "PAUSED" | "ARCHIVED" | "DELETED";
    confirm_live_spend?: boolean;
  }
): Promise<MetaResult<{ success: boolean }>> {
  const guard = guardLiveSpend(input.status, input.confirm_live_spend);
  if (guard) return guard;
  return metaRequest(`/${input.object_id}`, creds, { status: input.status }, "POST");
}

export async function listCampaigns(
  creds: MetaCreds,
  input: { limit?: number } = {}
): Promise<MetaResult<{ data: Array<Record<string, unknown>> }>> {
  return metaRequest(
    `/${creds.adAccountId}/campaigns`,
    creds,
    { fields: "id,name,status,objective,effective_status", limit: input.limit ?? 25 },
    "GET"
  );
}

export async function getInsights(
  creds: MetaCreds,
  input: { object_id: string; date_preset?: string }
): Promise<MetaResult<{ data: Array<Record<string, unknown>> }>> {
  return metaRequest(
    `/${input.object_id}/insights`,
    creds,
    { fields: "impressions,clicks,spend,ctr,cpc,reach", date_preset: input.date_preset ?? "last_7d" },
    "GET"
  );
}
