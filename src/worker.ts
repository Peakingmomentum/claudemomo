import Anthropic from "@anthropic-ai/sdk";
import type { SubTask, WorkerResult } from "./types.js";
import * as metaAds from "./meta-ads.js";

const client = new Anthropic();

/**
 * Tools that our application layer handles (not MCP tools).
 * MCP tools are declared separately and handled server-side by Anthropic's API.
 */
const WORKER_TOOLS: Anthropic.Tool[] = [
  {
    name: "report_result",
    description:
      "Call this tool when you have completed your assigned task and are ready to return the result.",
    input_schema: {
      type: "object" as const,
      properties: {
        result: {
          type: "string",
          description: "The final result or output of the task.",
        },
      },
      required: ["result"],
    },
  },
];

/**
 * Meta (Facebook/Instagram) Marketing API tools — only offered to the worker
 * when META_ACCESS_TOKEN + META_AD_ACCOUNT_ID are set (see meta-ads.ts).
 * Creating/activating anything requires confirm_live_spend: true, since
 * status ACTIVE starts spending real ad budget immediately.
 */
const META_ADS_TOOLS: Anthropic.Tool[] = [
  {
    name: "meta_ads_create_campaign",
    description:
      "Create a Meta ad campaign. Defaults to status PAUSED — pass confirm_live_spend: true along with status ACTIVE to launch it immediately.",
    input_schema: {
      type: "object" as const,
      properties: {
        name: { type: "string", description: "Campaign name." },
        objective: {
          type: "string",
          description: "Campaign objective.",
          enum: [
            "OUTCOME_AWARENESS",
            "OUTCOME_TRAFFIC",
            "OUTCOME_ENGAGEMENT",
            "OUTCOME_LEADS",
            "OUTCOME_APP_PROMOTION",
            "OUTCOME_SALES",
          ],
        },
        status: { type: "string", enum: ["PAUSED", "ACTIVE"], description: "Defaults to PAUSED." },
        special_ad_categories: {
          type: "array",
          items: { type: "string" },
          description: "e.g. ['HOUSING'], ['EMPLOYMENT'], ['CREDIT']. Leave empty for a standard campaign.",
        },
        confirm_live_spend: {
          type: "boolean",
          description: "Must be true if status is ACTIVE.",
        },
      },
      required: ["name", "objective"],
    },
  },
  {
    name: "meta_ads_create_ad_set",
    description:
      "Create an ad set under a campaign, with budget and targeting. Defaults to status PAUSED.",
    input_schema: {
      type: "object" as const,
      properties: {
        campaign_id: { type: "string", description: "Parent campaign id." },
        name: { type: "string" },
        daily_budget_cents: {
          type: "integer",
          description: "Daily budget in the ad account currency's smallest unit (e.g. cents for USD).",
        },
        billing_event: { type: "string", description: "Defaults to IMPRESSIONS." },
        optimization_goal: { type: "string", description: "Defaults to LINK_CLICKS." },
        targeting: {
          type: "object",
          description:
            "Meta targeting spec, e.g. {\"geo_locations\":{\"countries\":[\"US\"]},\"age_min\":25,\"age_max\":55}.",
        },
        status: { type: "string", enum: ["PAUSED", "ACTIVE"], description: "Defaults to PAUSED." },
        start_time: { type: "string", description: "Optional ISO 8601 start time." },
        confirm_live_spend: { type: "boolean", description: "Must be true if status is ACTIVE." },
      },
      required: ["campaign_id", "name", "daily_budget_cents", "targeting"],
    },
  },
  {
    name: "meta_ads_create_creative",
    description: "Create an ad creative (the actual image/copy) from a Facebook Page.",
    input_schema: {
      type: "object" as const,
      properties: {
        name: { type: "string" },
        page_id: { type: "string", description: "Facebook Page id the ad is posted from." },
        message: { type: "string", description: "Ad body copy." },
        link: { type: "string", description: "Destination URL." },
        image_url: { type: "string", description: "Publicly reachable image URL." },
        call_to_action_type: { type: "string", description: "e.g. LEARN_MORE, SHOP_NOW, SIGN_UP." },
      },
      required: ["name", "page_id", "message", "link"],
    },
  },
  {
    name: "meta_ads_create_ad",
    description: "Create an ad linking an ad set to a creative. Defaults to status PAUSED.",
    input_schema: {
      type: "object" as const,
      properties: {
        name: { type: "string" },
        adset_id: { type: "string" },
        creative_id: { type: "string" },
        status: { type: "string", enum: ["PAUSED", "ACTIVE"], description: "Defaults to PAUSED." },
        confirm_live_spend: { type: "boolean", description: "Must be true if status is ACTIVE." },
      },
      required: ["name", "adset_id", "creative_id"],
    },
  },
  {
    name: "meta_ads_update_status",
    description:
      "Pause, activate, archive, or delete an existing campaign, ad set, or ad. confirm_live_spend: true is required to set status ACTIVE.",
    input_schema: {
      type: "object" as const,
      properties: {
        object_id: { type: "string", description: "Campaign, ad set, or ad id." },
        status: { type: "string", enum: ["ACTIVE", "PAUSED", "ARCHIVED", "DELETED"] },
        confirm_live_spend: { type: "boolean", description: "Must be true if status is ACTIVE." },
      },
      required: ["object_id", "status"],
    },
  },
  {
    name: "meta_ads_list_campaigns",
    description: "List campaigns in the connected ad account.",
    input_schema: {
      type: "object" as const,
      properties: {
        limit: { type: "integer", description: "Defaults to 25." },
      },
    },
  },
  {
    name: "meta_ads_get_insights",
    description: "Fetch performance stats (impressions, clicks, spend, CTR, CPC, reach) for a campaign, ad set, or ad.",
    input_schema: {
      type: "object" as const,
      properties: {
        object_id: { type: "string", description: "Campaign, ad set, or ad id." },
        date_preset: {
          type: "string",
          description: "e.g. today, yesterday, last_7d, last_30d, lifetime. Defaults to last_7d.",
        },
      },
      required: ["object_id"],
    },
  },
];

/**
 * Builds the Smithery Google Super MCP server entry if SMITHERY_API_KEY is set.
 * Google Super provides Gmail, Drive, Calendar, Sheets, and more in one server.
 * Returns an empty array when the key is absent so the worker still runs
 * without Google access.
 *
 * Server: https://smithery.ai/server/googlesuper
 */
function buildGoogleSuperMcpServer(): Array<{
  type: "url";
  url: string;
  name: string;
}> {
  const key = process.env.SMITHERY_API_KEY;
  if (!key) return [];
  return [
    {
      type: "url",
      url: `https://server.smithery.ai/googlesuper/mcp?api_key=${encodeURIComponent(key)}`,
      name: "googlesuper",
    },
  ];
}

/**
 * Runs a single worker agent that processes one sub-task.
 * The agent loops until it calls `report_result` or exhausts max turns.
 *
 * When SMITHERY_API_KEY is set the worker also has access to Google Super MCP
 * tools (Gmail, Drive, Calendar, Sheets, Analytics, Ads, and more).
 * MCP tool calls are handled transparently server-side by Anthropic's API —
 * our loop only needs to intercept the custom `report_result` tool.
 */
export async function runWorker(
  task: SubTask,
  maxTurns = 10
): Promise<WorkerResult> {
  const systemPrompt = `You are a focused worker agent. You will receive a single task and must complete it thoroughly.
When you are done, call the report_result tool with your final output.
Do not ask clarifying questions — use your best judgment and complete the task.`;

  const userMessage = task.context
    ? `Task: ${task.description}\n\nAdditional context:\n${task.context}`
    : `Task: ${task.description}`;

  const messages: Anthropic.MessageParam[] = [
    { role: "user", content: userMessage },
  ];

  const googleSuperMcpServers = buildGoogleSuperMcpServer();
  const hasGoogleSuper = googleSuperMcpServers.length > 0;

  const metaCreds = metaAds.loadMetaCredsFromEnv();
  const hasMetaAds = metaCreds !== null;

  // Handlers for the application-layer tools declared above (excluding
  // report_result, which short-circuits the loop before this is consulted).
  const toolHandlers: Record<string, (input: any) => Promise<unknown>> = {
    ...(hasMetaAds && {
      meta_ads_create_campaign: (input) => metaAds.createCampaign(metaCreds, input),
      meta_ads_create_ad_set: (input) => metaAds.createAdSet(metaCreds, input),
      meta_ads_create_creative: (input) => metaAds.createAdCreative(metaCreds, input),
      meta_ads_create_ad: (input) => metaAds.createAd(metaCreds, input),
      meta_ads_update_status: (input) => metaAds.updateStatus(metaCreds, input),
      meta_ads_list_campaigns: (input) => metaAds.listCampaigns(metaCreds, input),
      meta_ads_get_insights: (input) => metaAds.getInsights(metaCreds, input),
    }),
  };

  // Build the tools array: always include report_result; add the Google Super
  // MCP toolset when the key is present, and the Meta Ads tools when Meta
  // credentials are configured.
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  const tools: any[] = [
    ...WORKER_TOOLS,
    ...(hasMetaAds ? META_ADS_TOOLS : []),
    ...(hasGoogleSuper
      ? [{ type: "mcp_toolset", mcp_server_name: "googlesuper" }]
      : []),
  ];

  for (let turn = 0; turn < maxTurns; turn++) {
    // Use client.beta.messages for MCP support; the beta API is backwards
    // compatible with the regular messages API so this is safe when
    // mcp_servers is an empty array (no Smithery key set).
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    const response: Anthropic.Message = await (client as any).beta.messages.create(
      {
        model: "claude-sonnet-4-6",
        max_tokens: 4096,
        system: systemPrompt,
        tools,
        ...(hasGoogleSuper && { mcp_servers: googleSuperMcpServers }),
        messages,
      },
      {
        headers: { "anthropic-beta": "mcp-client-2025-11-20" },
      }
    );

    // Collect tool uses our application must handle (only report_result).
    // Google Super MCP tool calls are resolved server-side and never appear here.
    const toolUses = response.content.filter(
      (block): block is Anthropic.ToolUseBlock => block.type === "tool_use"
    );

    const reportBlock = toolUses.find((t) => t.name === "report_result");
    if (reportBlock) {
      const input = reportBlock.input as { result: string };
      return { taskId: task.id, output: input.result };
    }

    // If the model stopped without tool use, treat the text as the result
    if (response.stop_reason === "end_turn") {
      const textBlock = response.content.find(
        (block): block is Anthropic.TextBlock => block.type === "text"
      );
      return {
        taskId: task.id,
        output: textBlock?.text ?? "(no output)",
      };
    }

    // Continue the agentic loop: append assistant response and tool results
    messages.push({ role: "assistant", content: response.content });

    const toolResults: Anthropic.ToolResultBlockParam[] = await Promise.all(
      toolUses.map(async (t) => {
        const handler = toolHandlers[t.name];
        if (!handler) {
          return {
            type: "tool_result" as const,
            tool_use_id: t.id,
            content: `Tool "${t.name}" acknowledged.`,
          };
        }
        const result = await handler(t.input);
        const isError =
          typeof result === "object" && result !== null && (result as { ok?: boolean }).ok === false;
        return {
          type: "tool_result" as const,
          tool_use_id: t.id,
          content: JSON.stringify(result),
          ...(isError && { is_error: true }),
        };
      })
    );

    messages.push({ role: "user", content: toolResults });
  }

  return {
    taskId: task.id,
    output: "",
    error: `Worker exceeded max turns (${maxTurns}) without completing the task.`,
  };
}
