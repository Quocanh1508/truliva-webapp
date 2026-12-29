import axios from 'axios';
import defaultPrisma from '../../config/database';
import logger from '../../utils/logger';
import { DEFAULT_GEMINI_MODEL, DEFAULT_TURN_BUDGET_MS, generateAgentReply } from './geminiClient';
import { runInputGuardrail } from './inputGuardrail';
import { routeIntent } from './intentRouter';
import { defaultMemoryManager, MemoryManager } from './memoryManager';
import { buildFallbackReply, sanitizeAgentOutput, splitAgentReplyIntoMessages } from './outputFallback';
import { buildSystemInstruction, loadAgentConfig } from './promptBuilder';
import { ToolExecutor } from './toolExecutor';
import { lookupCatalog, normalizeModelKey } from './tools/catalogTool';
import { matchRelevantFaqs } from './tools/faqTool';
import { searchKnowledgeRag } from './tools/ragTool';
import { searchHybridRAG } from '../ragService';
import { AgentTurnInput, AgentTurnOutput, GeminiPart, TokenUsage, ToolResult } from './types';

export interface OrchestratorDeps {
  prisma?: typeof defaultPrisma;
  memoryManager?: MemoryManager;
  httpGet?: typeof axios.get;
  httpPost?: typeof axios.post;
  sleepFn?: (ms: number) => Promise<void>;
  searchRagFn?: typeof searchHybridRAG;
}

// "ảnh/hình/xem mẫu"; không bắt "anh" không dấu vì trùng cách xưng hô
const IMAGE_REQUEST_RE = /(?:^|[^\p{L}])(ảnh|hình|hinh|xem\s*mẫu|xem\s*mau|mẫu\s*máy|photo|pic)(?=$|[^\p{L}])/iu;
const IMAGE_INTENTS = new Set(['PRODUCT_PRICE_SPEC', 'GENERAL_INQUIRY']);
// Ảnh có sẵn chỉ là ảnh giới thiệu sản phẩm: khách xin ảnh lắp đặt/thực tế/công trình thì không gửi ảnh đó thay vào
const UNAVAILABLE_PHOTO_RE =
  /(lắp\s*đặt|lap\s*dat|lắp\s*rồi|thực\s*tế|thuc\s*te|công\s*trình|cong\s*trinh|nhà\s*khách|khách\s*(?:lắp|dùng|đã)|feedback|review|đánh\s*giá|danh\s*gia)/iu;

/** Khách xin loại ảnh mà hệ thống không có (ảnh lắp đặt, ảnh thực tế nhà khách…) */
export function isUnavailablePhotoRequest(text: string): boolean {
  return IMAGE_REQUEST_RE.test(text || '') && UNAVAILABLE_PHOTO_RE.test(text || '');
}
const MAX_PRODUCT_IMAGES = 2;

/**
 * Chỉ gửi ảnh máy khi khách hỏi về máy (không gửi khi báo lỗi/bảo hành/gửi ảnh máy nhà mình):
 * lần đầu nhắc tới mã đó trong phiên, hoặc khách hỏi thẳng xin ảnh.
 */
export function pickImagesForTurn(params: {
  intent: string;
  text: string;
  detectedModels: string[];
  previousActiveModels: string[];
  catalogImages: Array<{ model: string; name: string; url: string }>;
}): Array<{ model: string; name: string; url: string }> {
  if (!IMAGE_INTENTS.has(params.intent) || params.catalogImages.length === 0) return [];
  if (isUnavailablePhotoRequest(params.text)) return [];
  const asked = IMAGE_REQUEST_RE.test(params.text || '');
  // So theo phần số để "5840" (khách gõ) và "UR5840" (bot nhắc lại) là cùng một máy
  const core = (m: string) => normalizeModelKey(m).match(/\d{3,6}/)?.[0] || normalizeModelKey(m);
  const seen = new Set(params.previousActiveModels.map(core));
  const wanted = new Set(
    (asked
      ? params.detectedModels.length > 0 ? params.detectedModels : params.previousActiveModels
      : params.detectedModels.filter((m) => !seen.has(core(m)))
    ).map(normalizeModelKey)
  );
  return params.catalogImages.filter((img) => wanted.has(normalizeModelKey(img.model))).slice(0, MAX_PRODUCT_IMAGES);
}

const ZERO_TOKENS: TokenUsage = {
  promptTokens: 0,
  completionTokens: 0,
  totalTokens: 0,
};

function buildSessionTitle(channel: AgentTurnInput['channel'], message: string): string {
  const cleanPreview = (message || '').trim() || 'Tin nhắn mới';
  if (channel === 'PLAYGROUND') {
    return cleanPreview.substring(0, 80);
  }
  const channelLabelMap: Record<string, string> = {
    FACEBOOK: 'Khách Facebook',
    TIKTOK: 'Khách TikTok',
    ZALO: 'Khách Zalo',
    WEB: 'Khách Web',
  };
  const prefix = channelLabelMap[channel] || `Khách ${channel}`;
  return `${prefix}: ${cleanPreview.slice(0, 50)}`;
}

async function persistChatTurnSafely(params: {
  prismaClient: typeof defaultPrisma;
  input: AgentTurnInput;
  reply: string;
  tokens: TokenUsage;
  latencyMs: number;
  model: string;
  retrievedChunks: any[];
}): Promise<string | null> {
  const { prismaClient, input, reply, tokens, latencyMs, model, retrievedChunks } = params;
  const isPlayground = input.channel === 'PLAYGROUND';

  try {
    let chatSession: any = null;
    if (input.sessionId) {
      chatSession = await prismaClient.aiChatSession.findUnique({
        where: { id: input.sessionId },
      });
    } else {
      chatSession = await prismaClient.aiChatSession.findFirst({
        where: { sessionCode: input.sessionKey, isActive: true },
      });
    }

    if (!chatSession) {
      chatSession = await prismaClient.aiChatSession.create({
        data: {
          sessionCode: isPlayground ? undefined : input.sessionKey,
          title: buildSessionTitle(input.channel, input.message),
          channel: input.channel,
          userId: input.userId || null,
          userName: input.userName || (isPlayground ? 'Admin / Dev' : `Khách (${input.sessionKey.slice(-4)})`),
          totalMessages: 0,
          totalTokens: 0,
          isActive: true,
        },
      });
    }

    const userContent =
      (input.message || '').trim() ||
      (Array.isArray(input.imageUrls) && input.imageUrls.length > 0 ? '[Hình ảnh]' : 'Xin chào Truliva!');

    await prismaClient.aiChatMessage.create({
      data: {
        sessionId: chatSession.id,
        role: 'user',
        content: userContent,
        promptTokens: 0,
        completionTokens: 0,
        totalTokens: 0,
      },
    });

    await prismaClient.aiChatMessage.create({
      data: {
        sessionId: chatSession.id,
        role: 'assistant',
        content: reply,
        promptTokens: tokens.promptTokens,
        completionTokens: tokens.completionTokens,
        totalTokens: tokens.totalTokens,
        latencyMs,
        model,
        retrievedChunks: retrievedChunks.length > 0 ? retrievedChunks : undefined,
      },
    });

    await prismaClient.aiChatSession.update({
      where: { id: chatSession.id },
      data: {
        totalMessages: { increment: 2 },
        totalTokens: { increment: tokens.totalTokens },
        updatedAt: new Date(),
      },
    });

    return chatSession.id || null;
  } catch (dbErr: any) {
    logger.warn('Failed to persist AI chat session/tokens in DB', {
      channel: input.channel,
      sessionKey: input.sessionKey,
      error: dbErr?.message,
    });
    return input.sessionId || null;
  }
}

/**
 * Bộ điều phối trung tâm 5 tầng cho toàn bộ chatbot Truliva (Facebook Messenger, Playground, Zalo...).
 */
export async function runAgentTurn(
  input: AgentTurnInput,
  deps?: OrchestratorDeps
): Promise<AgentTurnOutput> {
  const turnStart = Date.now();
  const turnBudgetMs = input.turnBudgetMs ?? DEFAULT_TURN_BUDGET_MS;
  const deadlineMs = turnStart + turnBudgetMs;
  const prismaClient = deps?.prisma || defaultPrisma;
  const memoryManager = deps?.memoryManager || defaultMemoryManager;
  const currentPrimaryModel = (process.env.GEMINI_MODEL || DEFAULT_GEMINI_MODEL).trim() || DEFAULT_GEMINI_MODEL;

  // 1. Config check
  const config = await loadAgentConfig({ prisma: prismaClient });
  if ((input.channel === 'FACEBOOK' || input.channel === 'TIKTOK') && !config.isEnabled) {
    logger.info('AI Bot is disabled in admin settings, skipping reply', {
      sessionKey: input.sessionKey,
    });
    return {
      reply: '',
      replies: [],
      imageUrls: [],
      sessionId: input.sessionId || null,
      retrievedChunks: [],
      tokens: { ...ZERO_TOKENS },
      latencyMs: Date.now() - turnStart,
      model: currentPrimaryModel,
      skippedDisabled: true,
      trace: {
        intent: 'GENERAL_INQUIRY',
        detectedModels: [],
        activeModels: [],
        toolResults: [],
        modelUsed: currentPrimaryModel,
        usedFallbackReply: false,
        totalLatencyMs: Date.now() - turnStart,
      },
    };
  }

  // 2. Input & Guardrail
  const guardrail = await runInputGuardrail(
    { text: input.message, imageUrls: input.imageUrls },
    { httpGet: deps?.httpGet }
  );

  if (guardrail.blocked) {
    const blockedReply = buildFallbackReply({
      intent: 'INJECTION_BLOCKED',
      reason: guardrail.blockReason,
      hotline: config.hotline,
    });
    const latencyMs = Date.now() - turnStart;
    const sessionId = await persistChatTurnSafely({
      prismaClient,
      input,
      reply: blockedReply,
      tokens: ZERO_TOKENS,
      latencyMs,
      model: 'guardrail',
      retrievedChunks: [],
    });

    return {
      reply: blockedReply,
      replies: splitAgentReplyIntoMessages(blockedReply),
      imageUrls: [],
      sessionId,
      retrievedChunks: [],
      tokens: { ...ZERO_TOKENS },
      latencyMs,
      model: 'guardrail',
      trace: {
        intent: 'INJECTION_BLOCKED',
        detectedModels: [],
        activeModels: [],
        toolResults: [],
        modelUsed: 'guardrail',
        usedFallbackReply: true,
        fallbackReason: guardrail.blockReason,
        totalLatencyMs: latencyMs,
      },
    };
  }

  // 3. State / Memory
  const state = await memoryManager.getOrHydrateState(
    {
      sessionKey: input.sessionKey,
      channel: input.channel,
      sessionId: input.sessionId,
      clientHistory: input.clientHistory,
    },
    { prisma: prismaClient }
  );

  // 4. Intent Router
  const route = routeIntent({
    text: guardrail.sanitizedText,
    imageCount: guardrail.imageParts.length,
    activeModels: state.activeModels,
  });

  // 5. Bounded Tool Executor
  const toolExecutor = new ToolExecutor();
  const toolTimeoutMs = Math.min(8000, Math.max(1000, deadlineMs - Date.now() - 3000));
  const toolCalls = route.toolsToRun.map((toolName) => {
    if (toolName === 'lookup_catalog') {
      const modelsForCatalog =
        route.detectedModels.length > 0 ? route.detectedModels : state.activeModels;
      return {
        tool: 'lookup_catalog' as const,
        args: {
          models: modelsForCatalog,
          syncCatalog: config.syncCatalog,
          includeAlternatives: Boolean(route.includeAlternatives),
        },
        timeoutMs: toolTimeoutMs,
        run: () =>
          lookupCatalog(
            {
              models: modelsForCatalog,
              syncCatalog: config.syncCatalog,
              includeAlternatives: Boolean(route.includeAlternatives),
            },
            { prisma: prismaClient }
          ),
      };
    }

    if (toolName === 'search_rag') {
      return {
        tool: 'search_rag' as const,
        args: {
          query: route.ragQuery,
          primaryModel: route.primaryModel,
          limit: input.channel === 'PLAYGROUND' ? 4 : 3,
        },
        timeoutMs: toolTimeoutMs,
        run: () =>
          searchKnowledgeRag(
            {
              query: route.ragQuery,
              primaryModel: route.primaryModel,
              limit: input.channel === 'PLAYGROUND' ? 4 : 3,
              vectorThreshold: 0.35,
            },
            { searchFn: deps?.searchRagFn }
          ),
      };
    }

    return {
      tool: 'match_faq' as const,
      args: { query: guardrail.sanitizedText, primaryModel: route.primaryModel },
      timeoutMs: toolTimeoutMs,
      run: async () =>
        matchRelevantFaqs({
          query: guardrail.sanitizedText,
          primaryModel: route.primaryModel,
          faqs: config.faqs,
        }),
    };
  });

  const toolResults: ToolResult[] =
    toolCalls.length > 0 ? await toolExecutor.executeBatch(toolCalls) : [];

  let catalogText = '';
  let ragText = '';
  let retrievedChunks: any[] = [];
  let faqText = '';
  let catalogImages: Array<{ model: string; name: string; url: string }> = [];

  for (const res of toolResults) {
    if (!res.ok || !res.data) continue;
    if (res.tool === 'lookup_catalog') {
      catalogText = res.data.catalogText || '';
      catalogImages = Array.isArray(res.data.productImages) ? res.data.productImages : [];
    } else if (res.tool === 'search_rag') {
      ragText = res.data.ragText || '';
      retrievedChunks = Array.isArray(res.data.chunks) ? res.data.chunks : [];
    } else if (res.tool === 'match_faq') {
      faqText = res.data.faqText || '';
    }
  }

  const turnImages = pickImagesForTurn({
    intent: route.intent,
    text: guardrail.sanitizedText,
    detectedModels: route.detectedModels,
    previousActiveModels: state.activeModels,
    catalogImages,
  });
  if (turnImages.length > 0) {
    catalogText += `\n[GHI CHÚ NỘI BỘ, không nhắc lại với khách: ảnh giới thiệu sản phẩm (ảnh catalog) của ${turnImages.map((i) => i.name).join('; ')} sẽ được gửi ngay sau câu trả lời này. Đây KHÔNG phải ảnh lắp đặt hay ảnh thực tế tại nhà khách, không mô tả nó như vậy. Nếu nhắc tới ảnh thì nói tự nhiên như Sales ("em gửi anh/chị hình sản phẩm ạ"), không nhắc "hệ thống", không chèn link ảnh, không viết dòng chú thích kiểu "(gửi hình ...)".]`;
  } else if (isUnavailablePhotoRequest(guardrail.sanitizedText)) {
    catalogText += `\n[GHI CHÚ NỘI BỘ, không nhắc lại với khách: khách xin ảnh lắp đặt/ảnh thực tế nhưng hiện chưa có sẵn ảnh loại đó để gửi ở đây nên lượt này KHÔNG gửi ảnh nào. Không nói là đã gửi ảnh, không mô tả ảnh, KHÔNG viện lý do khung chat/hệ thống không gửi được ảnh (điều đó sai). Trả lời theo ý: "Dạ ảnh lắp đặt thực tế em nhờ bạn kỹ thuật gửi qua Zalo để anh/chị xem được nhiều góc hơn ạ, anh/chị cho em xin SĐT/Zalo nhé".]`;
  }

  // 6. Prompt & Contents Assembly (KHÔNG commit state trước khi gọi LLM)
  const systemInstruction = buildSystemInstruction({
    config,
    turnCount: state.turnCount,
    intent: route.intent,
    primaryModel: route.primaryModel,
    catalogText,
    ragText,
    faqText,
    isHesitationAfterQuote: route.isHesitationAfterQuote,
  });

  const currentUserParts: GeminiPart[] = [];
  if (guardrail.sanitizedText) {
    currentUserParts.push({ text: guardrail.sanitizedText });
  }
  currentUserParts.push(...guardrail.imageParts);
  if (currentUserParts.length === 0) {
    currentUserParts.push({ text: 'Xin chào Truliva!' });
  }

  const contents = memoryManager.buildContentsForTurn(state.turns, currentUserParts);

  // 7. LLM Call + Output Fallback
  const llmRes = await generateAgentReply(
    {
      systemInstruction,
      contents,
      turnBudgetMs,
      deadlineMs,
    },
    {
      httpPost: deps?.httpPost,
      sleepFn: deps?.sleepFn,
    }
  );

  let finalReply = '';
  let finalReplies: string[] = [];
  let usedFallbackReply = false;
  let fallbackReason: string | undefined;

  if (llmRes.ok && llmRes.replyText) {
    const sanitized = sanitizeAgentOutput(llmRes.replyText, state.turnCount);
    const splitBubbles = splitAgentReplyIntoMessages(sanitized);
    if (splitBubbles.length > 0) {
      finalReplies = splitBubbles;
      finalReply = splitBubbles.join('\n\n');
      memoryManager.commitCompletedTurn(
        input.sessionKey,
        input.channel,
        currentUserParts,
        finalReply,
        route.detectedModels,
        route.intent
      );
    } else {
      usedFallbackReply = true;
      fallbackReason = 'EMPTY_AFTER_SANITIZE';
      finalReply = buildFallbackReply({
        intent: route.intent,
        reason: fallbackReason,
        hotline: config.hotline,
      });
      finalReplies = splitAgentReplyIntoMessages(finalReply);
    }
  } else {
    usedFallbackReply = true;
    fallbackReason = llmRes.errorCode || 'LLM_FAILED';
    finalReply = buildFallbackReply({
      intent: route.intent,
      reason: fallbackReason,
      hotline: config.hotline,
    });
    finalReplies = splitAgentReplyIntoMessages(finalReply);
  }

  const totalLatencyMs = Date.now() - turnStart;

  // 8. Safe Session & Token Persistence
  const sessionId = await persistChatTurnSafely({
    prismaClient,
    input,
    reply: finalReply,
    tokens: llmRes.usage,
    latencyMs: llmRes.latencyMs || totalLatencyMs,
    model: llmRes.modelUsed,
    retrievedChunks,
  });

  const traceToolResults = toolResults.map(({ data: _data, ...meta }) => meta);

  return {
    reply: finalReply,
    replies: finalReplies,
    imageUrls: usedFallbackReply ? [] : turnImages.map((i) => i.url),
    sessionId,
    retrievedChunks,
    tokens: llmRes.usage,
    latencyMs: llmRes.latencyMs || totalLatencyMs,
    model: llmRes.modelUsed,
    trace: {
      intent: route.intent,
      detectedModels: route.detectedModels,
      activeModels: memoryManager.getSnapshot(input.sessionKey)?.activeModels || state.activeModels,
      toolResults: traceToolResults,
      modelUsed: llmRes.modelUsed,
      usedFallbackReply,
      fallbackReason,
      totalLatencyMs,
    },
  };
}
