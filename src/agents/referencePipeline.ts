import type { WorkflowDefinition } from "../core/types.js";

export interface ResearchPipelineInput {
  accountName: string;
  domain: string;
}

export function createReferenceMultiAgentPipeline(): WorkflowDefinition<ResearchPipelineInput> {
  return {
    name: "enterprise-account-briefing",
    maxConcurrency: 3,
    budgetPolicy: {
      maxCostUsd: 0.25,
      maxTotalTokens: 40_000,
      maxStepAttempts: 12,
    },
    steps: [
      {
        id: "intake",
        name: "Normalize Request",
        providerKey: "local-validator",
        handler: async (ctx) => ({
          output: {
            account: ctx.input.accountName.trim(),
            domain: ctx.input.domain.toLowerCase(),
          },
          usage: { inputTokens: 80, outputTokens: 30, costUsd: 0.0001 },
        }),
      },
      {
        id: "research_agent",
        name: "Market & Hiring Signal Agent",
        providerKey: "anthropic-claude",
        dependsOn: ["intake"],
        handler: async (ctx) => ({
          output: {
            signals: ["Hiring 3 Staff Backend Engineers", "Migrating workloads to Kubernetes"],
            target: (ctx.upstream.intake as { account: string }).account,
          },
          usage: { inputTokens: 650, outputTokens: 210, costUsd: 0.0051 },
        }),
      },
      {
        id: "compliance_agent",
        name: "Security & Risk Screening Agent",
        providerKey: "openai-gpt5",
        dependsOn: ["intake"],
        handler: async () => ({
          output: {
            soc2: true,
            riskLevel: "low",
            approvedForOutreach: true,
          },
          usage: { inputTokens: 420, outputTokens: 90, costUsd: 0.0014 },
        }),
      },
      {
        id: "synthesis_agent",
        name: "Executive Brief Synthesizer",
        providerKey: "anthropic-claude",
        dependsOn: ["research_agent", "compliance_agent"],
        handler: async (ctx) => ({
          output: {
            brief: `Account ${(ctx.upstream.research_agent as { target: string }).target} cleared compliance and shows active engineering expansion.`,
          },
          usage: { inputTokens: 900, outputTokens: 300, costUsd: 0.0072 },
        }),
      },
      {
        id: "publish_agent",
        name: "Dispatch Brief Artifact",
        providerKey: "crm-sink",
        dependsOn: ["synthesis_agent"],
        handler: async (ctx) => ({
          output: {
            delivered: true,
            summary: (ctx.upstream.synthesis_agent as { brief: string }).brief,
          },
          usage: { inputTokens: 120, outputTokens: 40, costUsd: 0.0002 },
        }),
      },
    ],
  };
}
