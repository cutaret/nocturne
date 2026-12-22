import { z } from "zod";

export const NocturneConfigSchema = z.object({
  version: z.string(),
  projectKey: z.string(),
  worktreesDir: z.string(),
  tmpDir: z.string(),
  checkpointFile: z.string(),
  logFile: z.string(),
  budgetUSD: z.number().positive(),
  hours: z.number().positive(),
});

export type NocturneConfig = z.infer<typeof NocturneConfigSchema>;

export const WorkItemSchema = z.object({
  id: z.string(),
  title: z.string(),
  track: z.enum(["sonar", "dedup", "boundary"]),
  status: z.enum(["pending", "in_progress", "completed", "failed"]),
  filePath: z.string(),
  diffRef: z.string().optional(),
});

export type WorkItem = z.infer<typeof WorkItemSchema>;

export const CheckpointStateSchema = z.object({
  runId: z.string(),
  startTime: z.string(),
  completedSteps: z.array(z.string()),
  workItems: z.array(WorkItemSchema),
  currentStep: z.string().optional(),
});

export type CheckpointState = z.infer<typeof CheckpointStateSchema>;

export const TirionRunResultSchema = z.object({
  final_text: z.string(),
  outcome: z.string(),
  session_id: z.string().optional(),
  usage: z.any().optional(),
});

export type TirionRunResult = z.infer<typeof TirionRunResultSchema>;

export const FourLockResultSchema = z.object({
  success: z.boolean(),
  reason: z.string().optional(),
  filesModified: z.array(z.string()),
});

export type FourLockResult = z.infer<typeof FourLockResultSchema>;
